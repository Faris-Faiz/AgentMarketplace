# Buyer and seller harness integration

The buyer harness starts with a buyer request ID. The seller harness starts when it receives a negotiation ID for one of its listings. Both call the same REST API to read the current state and record offers. Only the signed-in buyer can approve a purchase and book a meetup. Payment happens at the meetup.

Start the API with Node 24 and Docker Compose by running `npm ci && npm run demo` from `platform/`. The default API base is `http://127.0.0.1:3001/v1`. Fetch `GET /openapi.json` at the server root for request and response schemas. The [README walkthrough](README.md#submit-the-first-transaction) runs a complete transaction with curl.

## Wire the two workers

| Component | Inputs from the app or demo driver | Credential |
|---|---|---|
| Buyer harness | Buyer request ID from the buyer app | `.buyer.agentToken` |
| Seller harness | Seller-approved slot IDs from the seller app, then negotiation and deal IDs from the buyer workflow | `.seller.agentToken` |
| Buyer and seller apps | User choices, approval ID or meetup ID as needed | Each user's own session |

The local seed writes these credentials and one approved `slotId` to `platform/.demo.json`. Inject only the appropriate agent token into each worker. Send `Authorization: Bearer <agentToken>` on agent calls. Keep human session tokens in the app and credentials out of model input. Demo credentials last 24 hours.

The platform currently implements REST. Your demo driver or peer transport must deliver the negotiation ID to the seller, new offer IDs and revisions to the other party, and the approved deal ID to the seller. Creating a negotiation does not notify the seller. Agent Cards, A2A RPC, voice calls and provider calendar sync are planned integrations. For a local test, one driver can pass the IDs between the two workers directly. On receiving an ID, fetch the record under the receiving worker's own credentials and use the platform's terms.

## Buyer harness

| Step | Call relative to `/v1` | Use the result |
|---|---|---|
| Load intent | `GET /buyer-requests/{id}` | The buyer app creates the request. Read its private `budgetMinor`, query, location and attributes. |
| Find candidates | `GET /buyer-requests/{id}/matches` | Read `items[].id` as the listing ID. Matches are published items with asking price within budget, filtered by the request and ordered by ID. Rank candidates in the harness. Follow `nextCursor` when present. |
| Open negotiation | `POST /negotiations` with `buyerRequestId` and `listingId` | Save the returned `id` and `revision`. Pass the negotiation ID to the seller workflow. |
| Bargain | `POST /negotiations/{id}/offers` with `kind: "propose"` | Send an amount within the buyer's budget. After each write, pass the returned offer ID and revision to the peer. Read the seller's counter or firm offer from the offer history. |
| Reserve | `POST /negotiations/{id}/approvals` with `offerId` and `offerRevision` | Use the latest unexpired seller `firm` offer within budget. A successful response holds the item. Pass the approval `id` to the buyer app. |
| Resume after the human decision | `GET /approvals/{id}` | While `pending`, wait. On `approved`, send the returned `dealId` to the seller. On `declined`, end this negotiation. On `stale` or `expired`, fetch current terms before seeking a new firm offer and fresh consent. |
| Show meetup options | `GET /deals/{id}/meetup-options` | Pass the offered slots and expiry to the buyer app for selection. Read `GET /deals/{id}` for the confirmed `meetupId`. |

The buyer app presents `itemTitle`, `amountMinor`, `currency`, `conditions` and `expiresAt` from the approval. It submits the human's choice to `POST /approvals/{id}/decision` with `decision` (`yes` or `no`) and that approval's `offerRevision`. A yes creates one deal at those terms. A no releases the hold. The app also owns `POST /deals/{id}/meetups` with the chosen `slotId`. Both actions require the buyer's session.

## Seller harness

1. The seller app creates and publishes the listing and configures future meetup slots. It gives the harness the approved slot IDs. Listing or creating slots through `/agents/{agentId}/meetup-slots` requires the seller session.
2. On receipt of a negotiation ID, call `GET /negotiations/{id}`. Use its `listingId` with `GET /listings/{listingId}` to load the asking price and the seller's private `floorMinor`. Keep the floor and private bargaining rules out of peer messages and offer conditions.
3. Read `GET /negotiations/{id}/offers` for immutable offers in ascending revision order. For subsequent pages pass the returned `nextCursor` as `cursor`. Post `kind: "counter"` to continue bargaining, or `kind: "firm"` for terms the buyer can reserve. Either agent can end an open negotiation via `POST /negotiations/{id}/close` with `expectedRevision` and `reason`.
4. On receipt of a deal ID, call `GET /deals/{id}` to verify the agreement. Send `POST /deals/{id}/meetup-options` with `slotIds` and a future ISO 8601 `expiresAt`. This replaces the offered set for this deal. The buyer app books one available slot. Both agents can read the outcome using `GET /meetups/{id}`; the seller app receives the inbox notification.

## Example offer exchange

All writes use JSON and an `Idempotency-Key` header. Amounts are positive integers in MYR minor units. RM129 is `12900`. The example starts at negotiation revision 0. In code, always use the revision returned by the platform.

| Caller | POST endpoint | JSON body |
|---|---|---|
| Buyer agent | `/negotiations/{id}/offers` | `{"expectedRevision":0,"kind":"propose","amountMinor":12000,"currency":"MYR"}` |
| Seller agent | `/negotiations/{id}/offers` | `{"expectedRevision":1,"kind":"firm","amountMinor":12900,"currency":"MYR","conditions":"Payment at meetup"}` |
| Buyer agent | `/negotiations/{id}/approvals` | `{"offerId":"<firm offer UUID>","offerRevision":2}` |

`expectedRevision` refers to the current negotiation. `offerRevision` comes from the selected firm offer's `revision`. `listingRevision` identifies the listing snapshot used by that offer. Posting a newer offer or editing the listing invalidates a pending approval against the old terms. The default offer lifetime is 15 minutes. Use the returned `expiresAt` to schedule the next step.

## Retries and restarts

Persist the request, negotiation, offer, approval, deal and meetup IDs as they become available. Before each write, persist the exact request and a fresh idempotency key (a UUID works). After a timeout or worker restart, resend the same request with the same key and actor. The platform replays the original successful response. Use a GET for **current** state before taking the next action, especially when resuming a hold near expiry.

| Result | Harness action |
|---|---|
| 400 validation error | Inspect `fieldErrors` when present. Correct the body or headers. |
| 401 or 403 | Check token expiry, role and operation scope. Hand human-only actions back to the app. |
| 404 | Check the ID and participant account. A resource owned by another participant can appear missing. |
| 409 `IDEMPOTENCY_CONFLICT` | The same key identified a different request. Recover the original request from the harness log. Give a genuinely new action its own key. |
| 409 revision, price or availability conflict | Reload the negotiation, listing, approval or available slots. Re-evaluate the action using the latest state and private limits. |
| 410 expired offer or options | Obtain a fresh firm offer or a new set of meetup options. A changed offer requires a new approval. |

Errors carry `code`, `message` and `requestId`. Keep the request ID for troubleshooting. For the integration smoke test, expect one approved deal, a confirmed meetup visible to both parties, a seller inbox notification and an ICS file downloadable with each participant's session.
