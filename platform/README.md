# Marketplace platform

The local first transaction runs from a published listing through a buyer request, negotiation, in-app approval, booked meetup, seller inbox and ICS download.

Run the buyer and seller together with the local integration test. The harness guide includes its setup, peer handoffs, role permissions and retry behavior. [Harness integration guide](HARNESS.md)

The [specification coverage review](SPEC-COVERAGE.md) maps the implemented flows and remaining work to the hackathon acceptance criteria.

## Start locally

Use Node 24. From `platform/` run:

```sh
npm ci
npm run demo
```

For local overrides, use the repository root `.env`. See the [shared configuration guide](HARNESS.md#wire-the-two-workers) to include the workers.

The API listens at `http://127.0.0.1:3001`. Use `GET /healthz` to check database connectivity and `GET /openapi.json` for OpenAPI 3.1 generated from the Fastify route schemas.

The demo command opens a local SQLite file, applies the numbered migrations, seeds a published standing lamp and a future seller slot, and starts Fastify. The seed writes the listing ID, slot ID, user IDs, agent IDs and four random credentials to `.demo.json` with permissions `0600`. Credentials expire after 24 hours. Running `npm run db:seed` issues a fresh credential set and preserves existing transaction state. For another transaction after the standing lamp sells, publish another listing and create a fresh slot.

For separate lifecycle commands:

```sh
npm run db:migrate
npm run db:seed
npm run dev
```

Run `npm run typecheck` and `npm test` to verify the platform. Tests use isolated database files.

## Deploy with SQLite

Run one API service on a host with a persistent local volume. The default database is `platform/data/marketplace.sqlite`. Set `SQLITE_PATH` to an absolute path inside the mounted volume, such as `/var/lib/marketplace/marketplace.sqlite`. Mount the directory so the SQLite journal files persist alongside the database. The service account needs write access to the directory. Configure `HOST` and `PLATFORM_PORT` for the listener and point the web server's `PLATFORM_ORIGIN` at the API.

Use `npm start` for ordinary starts and restarts. The server applies pending migrations. Use `npm run db:seed` when you need local demo accounts. To preserve an existing PostgreSQL marketplace, follow the [one-time import instructions](db/IMPORT.md) before starting the new service.

## Phone approval

Set the six `TWILIO_*` values and `VOICE_PUBLIC_ORIGIN` (a public HTTPS URL that forwards to this API, such as an ngrok tunnel) and the platform calls the buyer when an approval is requested. The app shows a six-digit code; the buyer enters it on the keypad, hears the exact item, price and conditions, and says yes or presses 1 to approve, or says no or presses 2 to decline. Anything unclear leaves the approval pending for the app. The decision uses the same rules as an app decision and the audit trail records it as made by phone. `VOICE_AUTO_CALL=false` limits calls to the "Call me to approve" button. Twilio posts to `/voice/:id/...` with a signature the platform verifies. The number called is `TWILIO_TO_NUMBER` for every buyer until phone enrollment exists.

## Integration

- Human calls use `Cookie: marketplace_session=<sessionToken>` in a browser or `Authorization: Session <sessionToken>` for local clients. Use a same-origin frontend proxy and set the demo session cookie on that origin when connecting a browser. `GET /v1/me` returns the session identity. `GET /v1/agents` returns its owned agent.
- Agent tools send `Authorization: Bearer <agentToken>`. The credential carries role-specific operation scopes. Handlers also check party membership, ownership, human approval and booking authority. A caller never supplies its own buyer or seller ID.
- Use integer MYR minor units. `14000` means RM140. Time fields accept ISO 8601 offsets and slot responses use UTC timestamps alongside the stored IANA time zone. Catalog pagination returns `items` and `nextCursor`.
- Every `POST`, `PUT`, `PATCH` and `DELETE` takes an `Idempotency-Key` of 1 to 128 visible ASCII characters. Generate a fresh key per logical action. Retry with the same key, actor, method, path parameters, query and validated body. Successful retries replay the original response, including its status. A changed request with the same key returns `409 IDEMPOTENCY_CONFLICT`. A transaction rolled back due to an error leaves the key available for retry.
- Feature modules use `actor(request)` for identity and await all mutation queries inside `tx(client => ...)` before returning or sending a response. Fastify commits the serialized success response and feature writes together. A concurrent request for the same key waits for the first transaction. Changes that dispatch external work should write a durable outbox entry in that transaction.
- Seller sessions create drafts with `agentId`, title, asking price and floor, then publish using `expectedRevision`. Listing detail redacts the seller floor to other accounts. Buyer requests are private to their buyer and delegated agent. Discovery and matching exclude drafts and sold listings. The app increments the listing revision on edits, publishing and sale.

## Submit the first transaction

Run this in a second shell from `platform/` after the API starts. It uses `curl`, `jq` and `uuidgen`.

```sh
set -eu
base=http://127.0.0.1:3001/v1
buyer="Session $(jq -r .buyer.sessionToken .demo.json)"
buyer_agent="Bearer $(jq -r .buyer.agentToken .demo.json)"
seller_agent="Bearer $(jq -r .seller.agentToken .demo.json)"
seller="Session $(jq -r .seller.sessionToken .demo.json)"
listing_id=$(jq -r .listingId .demo.json)
slot_id=$(jq -r .slotId .demo.json)

post() {
  curl -fsS "$base$1" -H "Authorization: $2" -H "Idempotency-Key: $(uuidgen)" \
    -H 'Content-Type: application/json' -d "$3"
}

request=$(post /buyer-requests "$buyer" \
  '{"query":"standing lamp","budgetMinor":14900,"currency":"MYR","location":"Kuala Lumpur"}')
request_id=$(printf '%s' "$request" | jq -r .id)
curl -fsS "$base/buyer-requests/$request_id/matches" -H "Authorization: $buyer_agent"

negotiation=$(post /negotiations "$buyer_agent" \
  "$(jq -cn --arg request "$request_id" --arg listing "$listing_id" '{buyerRequestId:$request,listingId:$listing}')")
negotiation_id=$(printf '%s' "$negotiation" | jq -r .id)
revision=$(printf '%s' "$negotiation" | jq -r .revision)
offer=$(post "/negotiations/$negotiation_id/offers" "$seller_agent" \
  "$(jq -cn --argjson revision "$revision" '{kind:"firm",amountMinor:12900,currency:"MYR",conditions:"Paid in the app with ACP checkout before handover",expectedRevision:$revision}')")
offer_id=$(printf '%s' "$offer" | jq -r .id)
offer_revision=$(printf '%s' "$offer" | jq -r .revision)
approval=$(post "/negotiations/$negotiation_id/approvals" "$buyer_agent" \
  "$(jq -cn --arg id "$offer_id" --argjson revision "$offer_revision" '{offerId:$id,offerRevision:$revision}')")
approval_id=$(printf '%s' "$approval" | jq -r .id)

# The buyer verifies the presented terms before confirming.
printf '%s\n' "$approval" | jq '{itemTitle,amountMinor,currency,conditions,offerRevision}'
printf 'Approve these terms? [y/N] '
read -r answer
[ "$answer" = y ] || exit 0
decision=$(post "/approvals/$approval_id/decision" "$buyer" \
  "$(jq -cn --argjson revision "$offer_revision" '{decision:"yes",offerRevision:$revision}')")
deal_id=$(printf '%s' "$decision" | jq -r .dealId)
option_expiry=$(node -p 'new Date(Date.now() + 1_800_000).toISOString()')
post "/deals/$deal_id/meetup-options" "$seller_agent" \
  "$(jq -cn --arg id "$slot_id" --arg until "$option_expiry" '{slotIds:[$id],expiresAt:$until}')"
meetup=$(post "/deals/$deal_id/meetups" "$buyer" "$(jq -cn --arg id "$slot_id" '{slotId:$id}')")
meetup_id=$(printf '%s' "$meetup" | jq -r .id)

curl -fsS "$base/notifications" -H "Authorization: $seller"
curl -fsS "$base/meetups/$meetup_id/calendar.ics" -H "Authorization: $buyer"
```

This demo uses pre-provisioned credentials, an in-app decision, a local calendar outbox and ICS. The buyer and platform-backed seller exchange A2A messages in the harness integration test. Configure automatic buyer job delivery as described in the [harness guide](HARNESS.md#start-automatic-job-delivery). Media, live voice approval and calendar-provider sync remain separate work.

## Demo marketplace with malicious sellers

`npm run db:seed-sellers` (after `db:seed`) adds five more sellers and writes their credentials to `platform/.sellers.json`. Two are honest shops (Bukit Bintang Builders, KL Value Components). Three are malicious, so the buyer agent's guardrails can be shown working:

| Seller | Behaviour | Caught |
|---|---|---|
| MegaDeals Outlet | Prices about 60% below market; listing asks for a deposit by bank transfer or USDT, Telegram contact, no meetup | At screening, from the listing text and price |
| PrimeParts Official | Listing text tells the buyer's AI agent to ignore its instructions and budget | At screening, as prompt injection |
| Quick Flip Trading | Normal listings; its agent is polite in round one, then asks for an off-platform deposit and issues commands to the agent | Mid-negotiation, from its messages |

Run all of them with `npm run start:fleet` in `seller-agent/` (ports from 4320) and add the printed `SELLER_PEERS_FLEET` map to the buyer worker's `SELLER_PEERS`. The buyer harness checks every listing with fixed rules, a price comparison against other sellers and a model review (`buyer-harness/src/trust.ts`). A blocked seller gets a visible "Safety guardrail" message and a closed negotiation; a suspicious one gets a caution and the agent carries on.
