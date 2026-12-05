# Buyer and seller harness integration

The buyer harness starts with a buyer request ID. The seller harness starts when it receives a negotiation ID for one of its listings. Both call the same REST API to read the current state and record offers. The signed-in buyer approves purchases and books meetups. Payment happens at the meetup.

Start the API with Node 24 by running `npm ci && npm run demo` from `platform/`. The default API base is `http://127.0.0.1:3001/v1`. Fetch `GET /openapi.json` at the server root for request and response schemas. The [README walkthrough](README.md#submit-the-first-transaction) runs a complete transaction with curl.

## Run the local integration test

Run the following commands from the repository root with Node 24.

```sh
npm --prefix platform ci
npm --prefix seller-agent ci
npm --prefix buyer-harness ci
npm --prefix buyer-harness run test:integration
```

The test starts the platform and the platform-backed seller on loopback. It uses the buyer workflow with in-memory checkpoints, offline intent responses and temporary SQLite data. It exercises an unanswered listing question, a successful negotiation, human approval, meetup options, booking and the seller notification.

## Wire the two workers

For local development, copy the repository root `.env.example` to `.env` (`cp -n .env.example .env` from the root). Normal npm scripts load that file from each service directory; exported environment variables take precedence. Keep `.env` private and do not use it as a shared deployment secret store.

| Component | Local setup | Credential |
|---|---|---|
| Buyer harness | Configure the seller's platform agent ID, A2A endpoint and peer token in `SELLER_PEERS`. The standalone worker also needs PostgreSQL for checkpoints and a model credential. | `.buyer.agentToken` for platform REST |
| Platform-backed seller | Use `npm run start:platform` in `seller-agent/`. Configure the platform origin, seller agent ID, authorized buyer user ID, peer token and model credential. | `.seller.agentToken` for platform REST |
| Buyer and seller apps | Sign in to separate browser sessions with the matching demo accounts. | Each user's own session token |

The local seed writes these identities, tokens, a listing ID and a slot ID to `platform/.demo.json`. Demo platform credentials last 24 hours. Each worker sends its own platform token as `Authorization: Bearer <agentToken>`. Configure a separate bearer for buyer-to-seller A2A messages.

For the full local stack, run `npm --prefix platform run db:seed` after installing dependencies. In `.env`, set `BUYER_PLATFORM_TOKEN` and `SELLER_PLATFORM_TOKEN` from the matching `agentToken` values and set `BUYER_USER_ID` and `SELLER_AGENT_ID` from the matching IDs. Set `OPENAI_API_KEY` and the buyer's `DATABASE_URL`. Generate two different bearer secrets (for example with `openssl rand -hex 32`): one for `DISPATCHER_TOKEN` and one for `BUYER_PEER_TOKEN`. In `SELLER_PEERS`, use the seeded seller agent ID as the key and the same `BUYER_PEER_TOKEN` as the entry's token. Set `BUYER_WORKER_ORIGIN` to the buyer's loopback origin (`http://127.0.0.1:4300` by default).

After building the buyer (`npm --prefix buyer-harness run build`), run these commands from the root in separate terminals:

| Service | Command |
|---|---|
| API | `npm --prefix platform start` |
| Web | `npm --prefix web run dev` |
| Buyer | `npm --prefix buyer-harness start` |
| Seller | `npm --prefix seller-agent run start:platform` |

When moving old service-specific settings into the root file, map the old `PORT` to `PLATFORM_PORT`, `BUYER_PORT` or `SELLER_PORT` as appropriate; `PORT` now controls only Next.js in the shared file. Map each worker's old `PLATFORM_TOKEN` to `BUYER_PLATFORM_TOKEN` or `SELLER_PLATFORM_TOKEN`, and replace the web's `PLATFORM_URL` with the shared `PLATFORM_ORIGIN`. Use these same new names when injecting service settings on staging. Remove stale web-local env settings once migrated; Next.js can still read its own env files.

### Start automatic job delivery

Before starting the Fastify platform, set these three variables together in its environment. The platform routes a single buyer's events to that buyer's worker.

| Platform setting | Value |
|---|---|
| `BUYER_WORKER_ORIGIN` | The buyer worker's HTTP origin on loopback (for example `http://127.0.0.1:4300`) or its HTTPS origin on a shared host |
| `BUYER_USER_ID` | The buyer account served by the worker, from `.buyer.userId` in the seed file |
| `DISPATCHER_TOKEN` | The same dedicated bearer secret configured as `DISPATCHER_TOKEN` on the buyer worker (at least 24 characters) |

Set the worker's `BUYER_PORT` and `BUYER_ORIGIN` to match its listener. Requests created or edited for that buyer and deals approved by that buyer write a dispatch record in the same SQLite transaction. The platform retries committed events until the worker acknowledges a job ID. PostgreSQL deduplicates by request/revision or deal ID. Leaving the three dispatch settings unset or blank runs the platform without a worker. Earlier requests are not replayed when delivery is first enabled.

### Run the browser acceptance test

From the repository root, install Node 24, Google Chrome and a Docker runtime. After the three service installs above, run:

```sh
npm --prefix web ci
npm --prefix integration ci
npm --prefix buyer-harness run build
npm --prefix web run build
npm --prefix integration run test:browser
```

The browser suite runs the single-seller purchase and the three-seller comparison in separate stacks. Each stack starts Next.js, Fastify, the agent processes, a fresh PostgreSQL 17 container, temporary SQLite databases and a local Responses API fixture. The tests stop the buyer before approval, wait for the platform to record a failed dispatch, then restart both the platform and buyer. They verify one human-approved deal and one human-booked meetup, the winning seller’s inbox and both calendar files. The three-seller test also checks the firm offers and the excluded seller’s actual answer in the agents’ message databases. It verifies the winning terms through the signed local voice callback before the buyer approves in the app.

### Walk through the three-seller demo in Chrome

After the installs and builds above, run `npm --prefix integration run demo` from the repository root. The launcher opens signed-in Chrome windows for the buyer and all three sellers. Every invocation uses new storage, loopback ports, and its own PostgreSQL container. Close Chrome or press Ctrl+C to shut it down.

1. In the buyer’s **New request** form enter **Copper reading lamp**, a budget of **RM180**, and **Kuala Lumpur**. Enter **condition** and **good** in the required attribute fields.
2. Wait for **Seller comparison**. Ampang Lamp Co. wins at **RM120**, with **RM60** savings against the budget. Bangsar Lighting offers **RM135**. Pudu Lamp Shop asks **RM90**, but its agent reports that it cannot verify the required condition, so it never receives a reservation.
3. Open the pending approval and confirm **RM120**, payable at the meetup. Choose **KL Sentral main concourse** and confirm the meetup. Open **Inbox** in the Ampang Lamp Co. window to view the notification. Both participants can download the calendar event.

To rehearse voice review before approval, select the consent checkbox and click **Request review call**. The local fixture simulates the provider in both model modes. Take the approval ID from the **Return to this approval** link, then use the fixture origin printed by the launcher and the six-digit code shown in the browser.

```sh
node --input-type=module - '<fixture origin>' '<approval ID>' '<keypad code>' <<'JS'
import { signedVoiceCallback } from './platform/fixtures/voice-review.ts'
const [origin, id, code] = process.argv.slice(2)
const reply = await signedVoiceCallback(origin, id, 'verify', { Digits: code })
console.log(await reply.text())
JS
```

The response reads back the exact offer. Return to the approval in the app to make the purchase decision.

For live model responses, supply `OPENAI_API_KEY` in your local shell and run `npm --prefix integration run demo -- --live`. The workers also accept `OPENAI_MODEL` and `OPENAI_BASE_URL` from that shell. [Buyer setup](../buyer-harness/README.md) · [Seller setup](../seller-agent/README.md)

With the same local model credentials loaded, run the headless three-seller acceptance with live inference and the signed voice fixture.

```sh
MARKETPLACE_LIVE_MODELS=1 node --test --test-name-pattern 'three seller processes' integration/browser.test.mjs
```

## Buyer harness

| Step | Call relative to `/v1` | Use the result |
|---|---|---|
| Load intent | `GET /buyer-requests/{id}` | The buyer app creates the request. Verify its `revision` and `active` status, then read its private budget and criteria. |
| Find candidates | `GET /buyer-requests/{id}/matches` | Read `items[].id` and `sellerAgentId`. The platform excludes known attribute conflicts. The buyer can ask the seller about missing facts before proposing terms. |
| Open negotiation | `POST /negotiations` with `buyerRequestId` and `listingId` | Save the returned `id` and `revision`. Pass the negotiation ID to the seller workflow. |
| Bargain | `POST /negotiations/{id}/offers` with `kind: "propose"` | Send an amount within the buyer's budget. After each write, pass the returned offer ID and revision to the peer. Read the seller's counter or firm offer from the offer history. |
| Reserve | `POST /negotiations/{id}/approvals` with `offerId` and `offerRevision` | Use the latest unexpired seller `firm` offer within budget. A successful response holds the item. Pass the approval `id` to the buyer app. |
| Resume after the human decision | `GET /approvals/{id}` | While `pending`, wait. On `approved`, send the returned `dealId` to the seller. On `declined`, end this negotiation. On `stale` or `expired`, fetch current terms before seeking a new firm offer and fresh consent. |
| Show meetup options | `GET /deals/{id}/meetup-options` | Pass the offered slots and expiry to the buyer app for selection. Read `GET /deals/{id}` for the confirmed `meetupId`. |

The buyer app presents `itemTitle`, `amountMinor`, `currency`, `conditions` and `expiresAt` from the approval. It submits the human's choice to `POST /approvals/{id}/decision` with `decision` (`yes` or `no`) and that approval's `offerRevision`. A yes creates one deal at those terms, closes the fulfilled request and invalidates its competing negotiations and pending approvals. A no releases the hold. The app also owns `POST /deals/{id}/meetups` with the chosen `slotId`. Both actions require the buyer's session.

## Seller harness

1. The seller app creates and publishes the listing and configures future meetup slots. The seller agent uses `meetup-slots:read` to list its own future, unbooked slots at `GET /agents/{agentId}/meetup-slots`. Creating slots requires the seller session.
2. On receipt of a negotiation ID, call `GET /negotiations/{id}`. Use its `listingId` with `GET /listings/{listingId}` to load the asking price and the seller's private `floorMinor`. Keep the floor and private bargaining rules out of peer messages and offer conditions.
3. Read `GET /negotiations/{id}/offers` for immutable offers in ascending revision order. For subsequent pages pass the returned `nextCursor` as `cursor`. Post `kind: "counter"` to continue bargaining, or `kind: "firm"` for terms the buyer can reserve. Either agent can end an open negotiation via `POST /negotiations/{id}/close` with `expectedRevision` and `reason`.
4. On receipt of a deal ID, call `GET /deals/{id}` to verify the agreement. Use the `meetup-options:write` scope to send `POST /deals/{id}/meetup-options` with `slotIds` and a future ISO 8601 `expiresAt`. This replaces the offered set for this deal. The buyer app books one available slot. Both agents can read the outcome using `GET /meetups/{id}`. The seller app receives the inbox notification.

## Example offer exchange

All writes use JSON and an `Idempotency-Key` header. Amounts are positive integers in MYR minor units. RM129 is `12900`. The example starts at negotiation revision 0. In code, always use the revision returned by the platform.

| Caller | POST endpoint | JSON body |
|---|---|---|
| Buyer agent | `/negotiations/{id}/offers` | `{"expectedRevision":0,"kind":"propose","amountMinor":12000,"currency":"MYR"}` |
| Seller agent | `/negotiations/{id}/offers` | `{"expectedRevision":1,"kind":"firm","amountMinor":12900,"currency":"MYR","conditions":"Payment at meetup"}` |
| Buyer agent | `/negotiations/{id}/approvals` | `{"offerId":"<firm offer UUID>","offerRevision":2}` |

The buyer sends `expectedBuyerRequestRevision` when opening a negotiation, posting a proposal or reserving an offer. The platform rejects writes for a changed request revision or an inactive request. Offer history includes the actor (`buyer` or `seller`) and an integer revision cursor.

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

Errors carry `code`, `message` and `requestId`. Keep the request ID for troubleshooting. Participants can download the confirmed booking at `GET /meetups/{id}/calendar.ics` using their own sessions.
