# Standalone marketplace seller agent

This demo runs on localhost with one mock seller, one mock buyer and one listing. Pi calls OpenCode Go GLM‑5.3‑Flash for listing copy. Verified listing facts and commercial decisions use deterministic code. The A2A v0.3 JSON-RPC endpoint implements synchronous `message/send`; this is a subset, without task or streaming support. The in-memory demo resets on restart.

## Run

Use Node 22.19 or newer. Tests and live calls were run on Node 22.23.5.

```powershell
npm ci
npm test
npm run demo
```

Set `OPENCODE_GO_API_KEY` in the process environment or the repository root `.env`. For live smoke testing use `npm run test:model`. For the complete HTTP test with live listing generation export both `OPENCODE_GO_API_KEY` and `SELLER_TEST_LIVE=1` before `npm test`; tests do not load `.env`. The service goes through the documented OpenCode Go endpoint and sends a per-draft routing session header.

Set distinct `DEMO_SELLER_TOKEN` and `DEMO_BUYER_TOKEN` values of at least 24 characters and run `npm start`. The server binds to `127.0.0.1:4310` by default.

## Local interfaces

| Endpoint | Behavior |
|---|---|
| GET /health | Liveness |
| GET /.well-known/agent-card.json | Discover the seller agent |
| POST /seller/draft | Seller token and `{"notes":"Seller verified observations"}` → draft ID and copy |
| POST /seller/publish | Seller token and `{"draftId":"..."}` → publish exactly the reviewed draft |
| GET /listing | Published listing and boost state |
| POST /listing/view | Count a view once for the demo buyer |
| GET /seller/analytics | Seller-only views and boost suggestion |
| POST /seller/boost | Seller-only one-hour boost with 24-hour cooldown |
| GET /seller/meetup | Seller-only view of an approved buyer's proposed meetup location |
| POST /buyer/meetup-suggestion | Buyer submits venue, address and time for an approved deal |
| POST /buyer/meetup-booking | Buyer books a seller-listed public time slot after approval |
| POST /a2a | Buyer token and standard JSON-RPC `message/send` |
| GET /offers/{offerId} | Buyer token → canonical signed offer |

A2A `message/send` takes one user-role DataPart. Set its `data.listingId` to `headphones`. Supported types are `listing.question` with `field`, `offer.propose` with `amountMinor` and `currency`, and `meetup.options.request` with `dealId`. The test file shows complete envelopes. A simulated human approval is committed through the platform test fixture before the meetup query. The HTTP service never approves a deal on an agent's behalf.

The standalone demo offers a fixed one-sixth concession when it fits the seller's floor. The platform-backed seller starts at the asking price and checks the negotiation history. It applies that concession when a later bid reaches at least seven-ninths of asking and improves by at least RM5.00 over the preceding bid.

The buyer's location is held until the buyer submits it with an approved deal ID. The seller can read it through `GET /seller/meetup`. A buyer can book one of the seller's public time slots after approval. Production must add seller acceptance for a buyer-suggested location and persist suggestions/bookings in the platform database.

### Intent screening for both agent roles

GLM‑5.3‑Flash writes listing copy. The service makes a separate tool-free GLM‑5.3 call to check inbound A2A intent after authentication and request validation. Offer and meetup requests can include an optional `note`. Unknown fields are rejected before the model call. The classifier sees an action label and message text, with no platform policy, price floor, approval state or credentials.

Requests with a blocked verdict return `intent_blocked`. A model error or malformed verdict returns `intent_check_unavailable` for retry, before invoking any marketplace action. The strict schema and deterministic platform rules still control what an allowed request can do. The classifier can miss hostile messages or flag benign ones. Use authenticated quotas around the guard when deploying it to limit inference cost.

For the buyer service, reuse `createIntentGuard` with `recipient: 'buyer'` on inbound seller messages after validation. Keep the buyer budget, approval checks and booking tools inside the platform. Unit tests exercise the buyer guard interface. The standalone package runs the seller endpoint.

## Marketplace integration

Replace the mock identities, confirmed listing facts, publishing, analytics and inventory with authenticated platform adapters. Persist production state in PostgreSQL. The integration test uses SQLite and the console demo exercises signed offers and receipts. The seal is HMAC with a server-held signing key and provides platform verification.

Media upload and frame extraction, a persistent marketplace, real buyer approval through Twilio/OpenAI Realtime, booking, and calendar synchronization are separate integration work. The current text draft accepts the seller's confirmed observations, the same boundary where a future media pipeline can supply reviewed observations.

[OpenCode Go provider docs](https://opencode.ai/docs/console/go)

## Run a platform-backed seller

Run `npm ci` then `npm run start:platform` with the environment below. For local development use the [shared root `.env`](../platform/HARNESS.md#wire-the-two-workers). Set up one instance per delegated buyer and seller pair.

| Variable | Local value or purpose |
| --- | --- |
| `PLATFORM_ORIGIN` | Platform origin, typically `http://127.0.0.1:3001` |
| `SELLER_PLATFORM_TOKEN` | Seller's platform agent credential, `.seller.agentToken` from the demo seed |
| `SELLER_AGENT_ID` | `.seller.agentId` |
| `BUYER_USER_ID` | `.buyer.userId` associated with the caller's peer token |
| `BUYER_PEER_TOKEN` | Dedicated bearer token of at least 24 characters, shared with the buyer harness's seller peer configuration |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | OpenAI Responses credentials and optional intent model, default `gpt-4o-mini` |
| `SELLER_ORIGIN`, `SELLER_PORT` | Advertised service origin and loopback port. Default origin is `http://127.0.0.1:4310` |
| `SELLER_DB_PATH` | Durable SQLite file for message replies and pending write requests. Defaults to `seller-messages.sqlite` |

Point the buyer's `SELLER_PEERS` entry for the seeded seller agent to the seller's `/a2a` endpoint. Each message is bound to the authenticated buyer. The seller reads the platform negotiation, public attributes and seller-private price bounds, then records each counter or firm offer under its own credential. Platform offer IDs and revisions are returned over A2A. After human approval, the seller verifies the deal and proposes its available slots within the requested time window. The buyer selects or books through the platform.

The seller accepts `message/send`, `tasks/get` and `tasks/cancel`. Slow model calls return a pollable task. Restart with the same database to recover receipts and replay any pending write with its original idempotency key. Tasks with a platform write already in progress must finish to preserve its outcome.
