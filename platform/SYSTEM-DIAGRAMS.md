# Marketplace system diagrams

The implementation diagrams describe the combined application at `a99ff04`, the starting commit for `data-collection`. Record the exact commit and test setup with each collection run. [Platform handoff](HANDOFF.md) · [Harness setup](HARNESS.md)

## Product idea

A buyer sets the criteria and spending limit. Sellers publish products and set private price floors. Agents handle sourcing and bargaining. The marketplace controls access to the authoritative records, and the human buyer decides whether to accept the exact terms. The original proposal also covers business verification, signed mandates, settlement and disputes. Those are product goals. [Product proposal](../IDEA.md) · [Engineering spec](../Marketplace%20Agent%20Platform%20Spec.md)

```mermaid
flowchart LR
    Buyer[Human buyer] -->|Requirements and budget| Search[Buyer agent sources and compares]
    Seller[Human seller] -->|Inventory and private pricing limits| Supply[Seller agents answer and bargain]
    Search <-->|Candidates and terms| Market[Marketplace records offers and enforces rules]
    Supply <-->|Catalogue and offers| Market
    Market -->|Exact held offer| Consent{Buyer decision}
    Consent -->|Yes| Deal[Approved deal and meetup arrangement]
    Consent -->|No| Release[Offer declined and hold released]
    Deal -->|If configured and chosen| Payment[Hosted checkout]
```

## Runtime architecture

Fastify owns marketplace state in SQLite. The buyer harness keeps jobs and checkpoints in PostgreSQL. Each platform-backed seller can keep its own A2A tasks and pending write plans in a separate SQLite database. Agent-to-agent communication goes directly to configured peers over A2A. Both harnesses use scoped platform REST calls for authoritative marketplace reads and writes. [Web API routes](../web/app/api) · [Platform API](src/app.ts) · [Buyer worker](../buyer-harness/src/index.ts) · [Seller adapter](../seller-agent/platform.ts)

```mermaid
flowchart LR
    Buyer[Buyer browser] -->|Session cookie| Web[Next.js buyer and seller workspaces]
    Seller[Seller browser] -->|Session cookie| Web
    Web -->|Session-authenticated REST| API[Fastify marketplace API]
    API --> PlatformDB[(Marketplace SQLite)]
    API -->|Authenticated outbox delivery| BW[Buyer harness]
    BW -->|Scoped REST| API
    BW --> BuyerDB[(PostgreSQL jobs and checkpoints)]
    BW <-->|Authenticated A2A tasks| SW[One or more seller harnesses]
    SW -->|Scoped REST| API
    SW --> SellerDB[(Seller SQLite task store)]
    Web -->|Buyer chat and brief| Model[OpenAI]
    BW -->|Intent and strategy| Model
    SW -->|Intent and strategy| Model
    API <-->|Optional calls and callbacks| Twilio[Twilio]
    API <-->|Optional session create and verify| Stripe[Stripe]
    Buyer -->|Hosted checkout| Stripe
```

The platform queues `buyer.requested` and `deal.approved` for the configured buyer in the same transaction as the source change. The dispatcher retries until the worker accepts the job. The worker deduplicates deliveries and resumes from saved steps. Meeting confirmation records an inbox notification and calendar work. The app serves downloadable ICS files. [Dispatch](src/dispatch.ts) · [Buyer store](../buyer-harness/src/store.ts) · [Meetups](src/meetups.ts)

## Purchase and meetup sequence

```mermaid
sequenceDiagram
    actor H as Buyer in web app
    participant P as Marketplace
    participant B as Buyer harness
    participant S as Seller harnesses
    participant T as Twilio
    participant C as Stripe

    H->>P: Submit purchase request and budget
    P->>B: Dispatch buyer.requested
    B->>P: Read request and shortlist published listings
    loop Each shortlisted candidate
        B->>P: Open negotiation
        opt Required listing facts are missing
            B->>S: Ask for missing attributes over A2A
            S-->>B: Verified catalogue facts or unknown fields
        end
        opt Product and seller pass checks
            B->>P: Write bounded proposal
            B->>S: Send proposal reference over A2A
            S->>P: Write counteroffer or firm offer
            S-->>B: Return offer reference
            B->>P: Verify offer and revision
        end
    end
    B->>P: Save comparison for this request revision
    opt Eligible firm offer and item available
        B->>P: Request approval and hold exact offer
        P-->>H: Show terms and expiry
        alt Configured phone approval
            P->>T: Place approval call
            T->>H: Verify app code, read terms, collect decision
            T->>P: Signed callback bound to call and offer revision
        else App decision
            opt Configured review-only call
                H->>P: Request voice readback
                P->>T: Place review call
                T->>H: Verify app code and read terms
                T->>P: Send signed review callbacks
            end
            H->>P: Submit yes or no for this offer revision
        end
        alt Valid yes
            P->>B: Dispatch deal.approved
            B->>S: Acknowledge deal and request meetup options
            S->>P: Publish available slots for the deal
            H->>P: Book an offered slot
            P-->>H: Confirm booking and provide calendar download
            Note over P,S: Seller receives an inbox notification
            opt Buyer chooses configured online payment
                H->>P: Start checkout for approved deal
                P->>C: Create session using saved offer amount
                H->>C: Complete hosted checkout
                H->>P: Request payment verification on return
                P->>C: Read saved session and verify amount and currency
            end
        else No or offer no longer valid
            Note over H,P: No deal is created. Changed terms require fresh approval.
        end
    end
```

Checkout and booking are both available after approval. Their order in the diagram is illustrative. With online checkout disabled, the app directs buyers to arrange payment at the meetup. There is an app decision path while an offer is pending. The review-only call leaves the decision in the app. The separate phone approval path can record a decision after the buyer enters the app code. [Buyer workflow](../buyer-harness/src/workflow.ts) · [Offer and approval rules](src/transactions.ts) · [Voice review](VOICE-REVIEW.md) · [Phone approval](src/voice.ts) · [Payments](src/payments.ts)

## Guardrails and trust boundaries

```mermaid
flowchart TD
    Input[Listing, peer reply or model output] --> Evidence{Expected identity, schema and transaction references?}
    Evidence -->|Invalid| Stop[Reject or exclude the candidate]
    Evidence -->|Valid| Screen{Threat screening and product-fit checks pass?}
    Screen -->|Blocked, unverified or incompatible| Stop
    Screen -->|Pass| Terms[Agents propose structured terms]
    Terms --> API{Platform accepts role, ownership, revision and price?}
    API -->|Invalid| Reject[Reject write and reload current state if appropriate]
    API -->|Valid firm quote within budget| Hold[One pending hold per listing]
    Hold --> Auth{Buyer decision bound to current, unexpired offer?}
    Auth -->|Declined, stale or expired| NoDeal[No deal and no checkout]
    Auth -->|Yes| Deal[Create one deal at the approved terms]
    Deal --> Book[Buyer session books a still-available offered slot]
    Deal --> Pay[Buyer session starts checkout for the saved amount]
```

| Boundary | Enforcement |
| --- | --- |
| Browser and agents → platform | Expiring human sessions or scoped agent bearer tokens. The API checks role, ownership and negotiation participation. Buyer budgets and seller floors stay private to their respective accounts. Platform writes use idempotency keys and transaction checks. [Authentication](src/auth.ts) · [API middleware](src/app.ts) · [Catalogue](src/catalog.ts) |
| Buyer agent ↔ seller peer | Configured peer tokens and transaction bindings. Model-assisted threat screening and product-fit checks supplement schema checks, required attribute matching and platform offer reads. An injection verdict excludes the seller from that buyer request. The seller checks its own negotiation, listing and price bounds. [Buyer checks](../buyer-harness/src/workflow.ts) · [Seller checks](../seller-agent/platform.ts) |
| Approval and phone → deal | The platform rechecks the current offer revision, budget, expiry and pending state. The phone decision path requires a signed callback with the expected account and call SID plus the buyer's app code. Any changed terms need fresh consent. [Decision logic](src/transactions.ts) · [Phone callbacks](src/voice.ts) |
| Deal → booking or payment | The platform checks booking ownership, current options and slot availability. Stripe Checkout takes its price from the approved offer. The platform reads the saved Stripe session to verify paid status, amount and currency. [Booking](src/meetups.ts) · [Payment](src/payments.ts) |

The demo uses seeded credentials and configured peers. Merchant verification, signed AP2 mandates, marketplace settlement, dispute handling and Google Calendar provider sync belong to the product or engineering plan. [Product proposal](../IDEA.md) · [Coverage baseline](SPEC-COVERAGE.md)

## Data lineage

This diagram shows the main SQLite joins for offer and meetup evidence. The experiment run ID is assigned by the collaborators outside the app. [Core migrations](migrations/)

```mermaid
erDiagram
    BUYER_REQUESTS ||--o{ NEGOTIATIONS : opens
    LISTINGS ||--o{ NEGOTIATIONS : attracts
    BUYER_REQUESTS ||--o{ BUYER_COMPARISON : compares
    LISTINGS ||--o{ BUYER_COMPARISON : appears_in
    OFFERS o|--o{ BUYER_COMPARISON : supports
    NEGOTIATIONS ||--o{ NEGOTIATION_EVENTS : records
    NEGOTIATIONS ||--o{ OFFERS : produces
    OFFERS ||--o| APPROVALS : held_by
    APPROVALS ||--o{ VOICE_CALLS : may_trigger
    APPROVALS ||--o| DEALS : authorizes
    DEALS ||--o| PAYMENTS : may_have
    DEALS ||--o{ MEETUP_OPTIONS : offers
    SLOTS ||--o{ MEETUP_OPTIONS : backs
    DEALS ||--o{ MEETUPS : books
    SLOTS ||--o{ MEETUPS : reserves
    MEETUPS ||--o{ NOTIFICATIONS : creates
```

## Collection plan

Start with a fresh seeded run for each scenario. Record a run ID, Git SHA, scenario, model mode (fixture or live and model name), provider mode, expected outcome and observed result. Keep IDs consistent within a run so the comparison, offer, approval and booking can be joined. Share derived measurements and synthetic fixture references. Store any raw traces privately since they may contain negotiation terms, credentials, call codes, phone numbers or free text. [Rehearsal setup](HARNESS.md#walk-through-the-three-seller-demo-in-chrome)

| Scenario | Evidence to collect |
| --- | --- |
| Three sellers, one missing a required attribute | Comparison outcome per listing, offers and revisions, chosen quote, buyer decision, and savings against the synthetic budget in MYR minor units. Check that the unverified listing never receives a hold. |
| Threat screening and mismatched product evidence | Record the expected and observed decision per fixture. Confirm the blocked candidate cannot reach a hold. `buyer_comparison.outcome = 'not_selected'` can have several causes, so label the fixture and use the buyer's private intent checkpoint to confirm the reason. |
| Changed or expired terms, plus buyer decline | Record the expected rejection or decline, the API error code and request ID when relevant, and the resulting approval status. Confirm no deal was created for that approval. |
| Worker restart and meetup booking | Record dispatch retry while the worker is offline, recovery with the same request or deal ID, deal and meetup counts, seller notification and ICS availability. Capture retries during the outage since `buyer_dispatch` deletes acknowledged rows. |
| Voice and checkout | Record review mode, channel, provider mode and outcome. For decision channel use `negotiation_events.body.via` on `decision` events. The approval row's `decision_source` stores `app` for both decision channels. For Stripe, compare verified payment status and amount with the saved offer. |

Use `negotiation_events.at` to measure time from negotiation open to hold or from hold to decision. Label that first measurement **negotiation-to-hold** since the request can predate negotiation. Agent message summaries are best-effort. Use platform offer, approval, deal and meetup records for transaction counts. The three-seller signed voice fixture tests the review-only path. Record a separate run for phone decisions or hosted checkout. [Negotiation event schema](migrations/008_negotiation_events.sql) · [Voice review fixture](VOICE-REVIEW.md#local-signed-fixture)
