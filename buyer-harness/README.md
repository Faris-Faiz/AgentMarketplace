# Buyer harness

The buyer harness runs the buying workflow described in the [Marketplace Agent Platform Spec](../Marketplace%20Agent%20Platform%20Spec.md). It ranks platform matches, asks configured seller agents about missing required attributes, and makes up to three proposals per listing for up to three listings. It records each proposal through platform REST before sending the offer reference over A2A. It reads seller offers back from the platform and requests an approval for an eligible, unexpired firm offer. Only the platform can create a deal after the buyer approves.

After approval, the harness tells the seller agent about the deal and requests meetup options. It can book a slot from the platform's offered options when the buyer explicitly preauthorized a matching window. Otherwise, the buyer selects the slot in the app. The platform commits bookings and dispatches notifications, calendar syncs, and ICS downloads.

## Run locally

Use Node.js 22 or later and a PostgreSQL database. The harness creates its queue, step checkpoint, and peer context tables at startup. Use a database role that can create those tables. It also needs a running platform API and at least one configured seller peer to negotiate.

From `buyer-harness/`:

```sh
cp .env.example .env
npm ci
npm run check
npm run build
node --env-file=.env dist/index.js
```

Paste your OpenAI API key into `OPENAI_API_KEY` in `.env` and fill in the platform, database, and seller settings before starting. Git ignores `.env`. You can also inject these settings into the service environment and run `npm start`.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string for the buyer queue and checkpoints |
| `PLATFORM_ORIGIN` | Platform origin, for example `http://localhost:3001` |
| `PLATFORM_TOKEN` | Scoped bearer token for REST. The platform enforces buyer delegation, tenant and participant boundaries |
| `DISPATCHER_TOKEN` | Bearer token the platform dispatcher presents to the buyer's job and A2A routes |
| `BUYER_ORIGIN` | Buyer origin advertised in the Agent Card, for example `http://localhost:3000` |
| `SELLER_PEERS` | JSON map from platform seller agent ID to trusted A2A endpoint and delegated bearer token, shaped as `{"seller_1":{"endpoint":"http://localhost:3002/a2a","token":"<seller bearer token>"}}` |
| `OPENAI_API_KEY` | API key for intent verification and semantic ranking |
| `OPENAI_MODEL` | Responses API model for verification and ranking, defaults to `gpt-4o-mini` |
| `PORT` | Listener port, defaults to `3000` |

Bearer tokens must be at least 24 characters. Use HTTPS for deployed origins and peer endpoints. HTTP is supported for loopback development. Keep each deployment's platform credential and seller peer map aligned with the dispatcher's tenant scope.

## Platform integration

From a transactional outbox after the corresponding database write commits, submit one of these JSON event shapes to `POST /internal/jobs` with the dispatcher bearer token.

```json
{"type":"buyer.requested","requestId":"req_123","revision":1}
```

```json
{"type":"deal.approved","dealId":"deal_123"}
```

The route returns HTTP 202 with `jobId`. Replaying the same request and revision or the same approved deal returns the existing job ID. Use `GET /internal/jobs/{jobId}` with the same credential to read the job state and result.

REST paths are under `/v1`. Exact response projections are defined in [contracts.ts](src/contracts.ts) and [workflow.ts](src/workflow.ts). The matches and offer history routes return an `items` array. Each match uses the published listing’s `id`. Listing detail includes `askingMinor` and the registered `sellerAgentId` used to select its A2A peer. Offer history items contain the immutable offer actor, kind, revision, amount, currency, and expiry. Paginated offer history responses include `nextCursor`. When the deal supplies no scheduling window, the buyer asks for options in the next 30 days. An agent may book only within an explicit `preauthorizedWindow`. With the current platform the buyer chooses a slot in the app. Use UTC timestamps and integer minor units for money.

The platform must implement idempotency for create requests and revalidate listing availability, buyer request state, exact offer revision and expiry, and slot authorization before committing. The buyer sends `expectedBuyerRequestRevision` when creating negotiations, proposals, and approvals so the platform can reject writes after the buyer changes or cancels a request. Apply idempotency replay checks before validating new writes so a retry can recover an already committed response. The harness uses stable idempotency keys and persists checkpoints in PostgreSQL. The platform owns reservation, decision, and booking state.

## Test the integrated transaction

On Node 24, install the lockfile dependencies with `npm ci` in `platform/`, `seller-agent/`, and `buyer-harness/`. Run `npm run test:integration` in `buyer-harness/`. This starts both HTTP services on loopback, exercises the buyer workflow with offline intent responses and in-memory checkpoints, and creates a temporary SQLite database. It covers missing listing facts, bargaining, exact-offer approval, seller-provided meetup options, human booking and the seller notification.

## Buyer intent verification

The harness uses the Responses API with a structured verdict to screen listing content and seller messages, confirm the requested product before proposing a price, and verify the exact platform offer before requesting approval. A prompt-injection verdict excludes that seller from the current buyer request, including firm offers collected earlier in the search. A mismatch, refusal, or uncertain verdict prevents that candidate from advancing. API errors use the worker retry policy.

The model receives shopping criteria and seller evidence. It has no transaction tools. The TypeScript workflow independently checks required attributes, price, currency, offer revision and expiry, and requests human approval for the exact firm offer. Include seller-facing listing `description` and any firm-offer `conditions` in the corresponding platform projections so the classifier can review them.

## Seller A2A integration

The buyer advertises A2A v0.3.0 JSON-RPC at `/.well-known/agent-card.json`. The dispatcher uses `POST /a2a` for `message/send`, `tasks/get`, and `tasks/cancel`. Incoming messages carry one `meetup.confirmed` or `meetup.canceled` data part. The buyer verifies these notifications against platform REST.

Each configured seller accepts buyer messages for `listing.question`, `offer.propose`, `deal.approved`, and `meetup.options.request`. Reply with an A2A agent message or a task. The harness polls pending tasks with `tasks/get`, reuses the negotiation context, and preserves the outbound message ID on retry. The seller deduplicates by authenticated sender and message ID. Reply to questions with `verifiedAnswers` objects containing `field` and `value`, plus `unknownFields`. Seller counter and firm replies carry the authoritative platform `offerId` and `revision`. Meetup option replies carry platform slot IDs and an expiry. The buyer sends its proposed price to the platform and shares the offer reference with the seller. The buyer's budget stays out of A2A messages.

## Twilio approval

The platform queues an eligible approval call after committing the reservation. The platform voice gateway uses Twilio Programmable Voice and bidirectional Media Streams to connect the human buyer to OpenAI Realtime. It verifies the one-time code shown in the signed-in app, reads back the exact offer terms, and submits the decision against the bound call, offer revision, and active hold. Unanswered, ambiguous, or failed calls fall back to the pending decision in the app until expiry. Phone enrollment uses Twilio Verify. Configure Twilio and the Realtime credentials in the platform voice service.

## Standalone phone approval demo

This demo runs one synthetic approval for a folding chair at RM130, payable in cash at pickup. It holds the call and decision in memory until the process exits. Use a Twilio-verified test recipient. The demo prints a six-digit keypad code in the local terminal and asks you to press Enter before it calls.

From this directory, build with `npm run build`. Forward a public HTTPS URL to `http://127.0.0.1:43179` (for example with `ngrok http http://127.0.0.1:43179 --inspect=false`). Set `VOICE_DEMO_ORIGIN` to that HTTPS origin. Supply `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`, `TWILIO_TO_NUMBER`, and `OPENAI_API_KEY` in the environment or local `.env`. Run `node --env-file=.env dist/run-voice-demo.js`. Stop the tunnel when finished.

Twilio sends signed form callbacks for the bound call. After code verification, the demo reads the exact offer and accepts spoken yes/no or keypad 1/2. A caller can ask about pickup, price, or condition. OpenAI classifies the question and the service reads a fixed answer from the sample terms. Ambiguous input prompts one clarification. The terminal reports the demo decision separately from the call delivery status. Running `npm test` exercises the webhook with synthetic signed requests.
