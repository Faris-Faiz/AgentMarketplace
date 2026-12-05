# Marketplace platform, buyer agent and seller agent

Hackathon MVP engineering spec · 5 December 2026

Project source: [shared conversation](https://chatgpt.com/share/6b1372f9-0abc-83ec-b162-54730cd98e7c). The current project is a first-party marketplace. Sellers register agents, upload media, publish listings and configure bargaining rules. Buyer agents search and negotiate with seller agents through A2A. The buyer agent calls the human for approval. An approved deal proceeds to a meetup, calendar entries and seller notification.

## 1. Stack and ownership

| Layer | MVP choice |
|---|---|
| Web | Next.js and TypeScript for seller dashboard, buyer requests, approvals, deals and notifications |
| Platform | Fastify, TypeScript, Zod and generated OpenAPI. SQLite on a persistent local volume owns listings, offers, approvals and meetups |
| Background work | SQLite transactional outbox and worker with retry leases for calls, media processing, calendars and notifications |
| Agent harness | Two TypeScript workers with explicit workflow steps and typed tools, using OpenAI SDK for inference and A2A JSON-RPC for communication. Pi is suitable for local prompt experiments. Use the typed workflows as the production harness so restarts recover from committed state |
| Seller intelligence | OpenAI Responses API with `gpt-4o-mini` as the proposed image/text model, JSON Schema output and FFmpeg frame sampling |
| Voice | Twilio Programmable Voice with bidirectional Media Streams. OpenAI Realtime API with `gpt-realtime-2.1-mini` for live speech-to-speech |
| Media | Mux Direct Upload for video and signed playback. S3-compatible object storage for photos and temporary frames |
| Calendars | Google Calendar OAuth and a separate event for each connected participant. ICS download and platform inbox available to both parties |

Deploy the voice gateway on a long-lived HTTPS/WSS service. Agents use REST with scoped service credentials for platform reads and writes. Use MYR and Asia/Kuala_Lumpur as demo defaults. Represent money as integer minor units and store timestamps in UTC with the selected IANA zone. This MVP assumes payment at the meetup.

## 2. Seller agent and media upload

1. Seller registers an agent, sets an asking price and a private minimum price, chooses permissible discounts, and supplies meetup venues and time slots. Seller can opt into a free on-platform boost with a duration, cooldown and cap. Without opt-in, low engagement creates a recommendation.
2. Seller creates a draft and selects photos and a walkthrough video. Proposed demo limits are six JPEG/PNG/WebP photos at 10 MB each and one MP4/MOV video at 200 MB and 90 seconds. Client validates early. Backend checks actual type, size and duration before admitting media.
3. Browser requests an upload session tied to the seller and listing. Platform creates a Mux Direct Upload with short expiry, the frontend CORS origin and signed playback settings, then returns its upload URL. Mux Uploader sends bytes directly and exposes progress, pause and retry. For photos, platform grants a scoped presigned object upload and checks the stored object on completion.
4. Verify Mux webhook signatures. Store the upload, asset and playback IDs, and handle `video.upload.asset_created`, `video.asset.ready` and `video.asset.errored`. Deduplicate provider event IDs and reconcile out-of-order callbacks by fetching asset state. The UI polls status and presents upload, processing, ready or failed. Replacements get a fresh media record.
5. The worker uses a private signed static rendition when ready, samples a bounded set of frames with FFmpeg, and sends frames, photos and seller notes to Responses. Generate title, description, category, attributes, visible condition observations and questions requiring seller confirmation. Seller reviews the draft and publishes. Use revision checks so late drafts cannot overwrite newer edits.
6. Buyers get a short-lived playback token when authorized to see the listing. Seller analytics counts deduplicated views, inquiries and offers. An engagement worker evaluates the seller's boost policy and records any boost.

## 3. Buyer agent and negotiation

1. Buyer enters requirements, hard budget, location and preferences, verifies their phone and opts into calls. Buyer agent queries published listings, ranks candidates and sends A2A questions for missing facts.
2. Platform creates a negotiation and records each offer before the agent sends it over A2A. Seller agent answers from seller-confirmed fields and uses its private policy to counter or issue a firm offer. Platform validates price bounds, currency, actor, listing availability, revision and expiry. Suggested demo defaults are a shortlist of three items, three bargaining rounds and a 15-minute firm offer. Keep seller floor and buyer max budget private.
3. Buyer agent selects a matching firm offer and requests a reservation and approval. Platform atomically binds a single item hold to buyer, offer ID, revision, exact price, currency and expiry. It queues the call only after commit. Changes to price or material terms require a fresh approval.
4. Buyer clearly says yes or no after an exact read-back. Yes converts the hold into one deal. No releases it. Ambiguous, unanswered or failed calls leave a pending in-app decision until expiry. Require a short one-time code shown in the signed-in buyer app before accepting a phone decision in the demo. Preserve decision, amount, revision, timestamp and source. Leave raw call recording disabled.
5. Buyer agent asks seller agent for meetup options using the deal ID. Seller agent proposes seller-approved venues and available slots. Buyer selects a slot in the app or explicitly preauthorizes a matching scheduling window. Platform locks the slot and creates one meetup. Seller receives an inbox notification. Create calendar entries for both connected users using a deterministic event ID per party and an ICS fallback for each user. Calendar retries preserve the confirmed booking. Cancellations update both calendars and notify both parties.

## 4. A2A communication

Pin A2A v0.3.0 JSON-RPC for the MVP. Each service publishes an Agent Card at `/.well-known/agent-card.json` on its own origin. Advertise protocol version, endpoint URL, bearer auth, and skills. Each agent accepts `POST /a2a` using `message/send`, `tasks/get` and `tasks/cancel`. Store task and context IDs per peer and negotiation. Long actions return a task for polling. Validate sender delegation, tenant and negotiation membership.

| Data-part type | Direction | Data |
|---|---|---|
| listing.question | Buyer → seller | negotiationId, listingId, questions[] |
| listing.answer | Seller → buyer | negotiationId, verifiedAnswers[], unknownFields[] |
| offer.propose | Buyer → seller | negotiationId, offerId, expectedRevision |
| offer.counter / offer.firm / offer.decline | Seller → buyer | negotiationId, offerId where applicable, revision or reason |
| deal.approved | Buyer → seller | negotiationId, dealId |
| meetup.options.request | Buyer → seller | dealId, date window, timeZone |
| meetup.options.reply | Seller → buyer | dealId, slotIds[], expiresAt |
| meetup.confirmed / meetup.canceled | Platform dispatcher → both | dealId, meetupId, bookingVersion |

```json
{
  "jsonrpc": "2.0",
  "id": "rpc-42",
  "method": "message/send",
  "params": {
    "message": {
      "kind": "message",
      "messageId": "msg-42",
      "role": "user",
      "parts": [{
        "kind": "data",
        "data": {
          "type": "offer.propose",
          "negotiationId": "neg_123",
          "offerId": "off_456",
          "expectedRevision": 2
        }
      }]
    }
  }
}
```

Dedupe by authenticated sender and message ID. Load authoritative offer terms from platform REST. Treat agent text, listing content and media as untrusted input. Platform REST checks scopes and revisions before any state change. [A2A v0.3.0 specification](https://a2a-protocol.org/v0.3.0/specification/)

## 5. Twilio and OpenAI voice

1. Queue a call against an active approval. Worker calls Twilio Calls API with the verified E.164 destination, Twilio caller ID, TwiML URL and status callback. Store CallSid. Reconcile ambiguous dispatches before retrying.
2. Signed Twilio webhook returns TwiML with `<Connect><Stream>` to the platform's WSS voice gateway. Pass a short-lived opaque nonce in a Stream custom parameter. Validate HTTP and WebSocket signatures and bind the `start` event to the expected CallSid and StreamSid.
3. Open `wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini` using a server-held key. Send `session.update` with tools, voice, instructions and `audio/pcmu` at 8 kHz in both directions. Twilio `media.payload` goes to `input_audio_buffer.append.audio`. OpenAI `response.output_audio.delta` becomes Twilio `media.payload`. Use raw base64 G.711 μ-law. Track actual playback with Twilio `mark` and bound the audio buffer.
4. For interruption, issue Twilio `clear`, cancel active generation if needed, and send `conversation.item.truncate` at the point the caller actually heard. Distinguish marks returned by a clear from playback acknowledgments. Restate terms if interrupted before the price read-back.
5. The voice agent identifies itself, uses `get_offer_summary()`, verifies buyer via `verify_buyer_code(code)`, reads the item, exact amount and conditions, and requests a clear decision. Tool `record_buyer_decision(decision, offerRevision)` checks the bound call session and writes through the platform approval route. Return results via `conversation.item.create` with `function_call_output`, then `response.create`. Ambiguity triggers one clarification and then the app fallback. Avoid disclosing deal terms to voicemail.
6. Twilio status callbacks update call state with idempotent, monotonic transitions. End streams on call completion and clean up sessions on failure. Call outcome and approval outcome are separate fields.

[Twilio Calls](https://www.twilio.com/docs/voice/api/call-resource) · [Twilio Media Streams events](https://www.twilio.com/docs/voice/media-streams/websocket-messages) · [OpenAI Realtime conversations](https://developers.openai.com/api/docs/guides/realtime-conversations) · [Voice model](https://developers.openai.com/api/docs/models/gpt-realtime-2.1-mini)

## 6. Platform API inventory

Paths below use the `/v1` prefix except A2A discovery/RPC, webhooks, and the media socket. Browser requests use a user session and agents use scoped bearer auth. The API derives owner and tenant from authentication. Generate OpenAPI from route schemas. Use cursor pagination on lists, `Idempotency-Key` for create/retry operations, and revision checks on edits. Typical results are 200 for reads/updates, 201 for created resources, 202 for queued work, 409 for version or availability conflicts and 410 for expired offers. Error envelope fields are `code`, `message`, `requestId` and optional `fieldErrors`.

| Method and path | Caller | Contract |
|---|---|---|
| POST /auth/register | Browser | Email, password, display name → account and session |
| POST /auth/session | Browser | Credentials → session |
| DELETE /auth/session | User | Revoke current session |
| GET /me | User | Identity, roles and integration summaries |
| PATCH /me | User | Preferences, display name, locale, time zone |
| POST /me/phone/verifications | Buyer | E.164 number → verification reference |
| POST /me/phone/verifications/{id}/check | Buyer | Enrollment code → verified destination |
| GET /agents | User | Owned agent instances |
| POST /agents | User | Role, name → instance |
| GET /agents/{agentId} | Owner | Configuration and status |
| PATCH /agents/{agentId} | Owner | Editable settings and enabled status |
| GET /agents/{agentId}/policy | Owner or delegated agent | Role-scoped policy, with no peer policy access |
| PUT /agents/{agentId}/policy | Owner | Expected version, bargaining rules or buyer limits and call preferences |
| GET /listings | Shopper or buyer agent | Query, price, category, attributes, location, cursor |
| POST /listings | Seller | Agent ID, asking price and fields → draft ID and revision |
| GET /listings/{listingId} | Shopper or owner | Published record or authorized draft projection |
| PATCH /listings/{listingId} | Seller | Edited fields and expected revision |
| POST /listings/{listingId}/publish | Seller | Approved draft revision → published listing |
| POST /listings/{listingId}/archive | Seller | Archive after active commitments are resolved |
| POST /listings/{listingId}/media/uploads | Seller | Kind, filename, bytes, MIME → media ID, URL, method and expiry |
| POST /listings/{listingId}/media/{mediaId}/complete | Seller | Verify direct object upload for a photo |
| GET /listings/{listingId}/media/{mediaId} | Seller | Processing status or actionable error |
| DELETE /listings/{listingId}/media/{mediaId} | Seller | Detach media and queue provider cleanup |
| POST /listings/{listingId}/media/{mediaId}/playback-token | Authorized viewer | Signed video URL and expiry |
| POST /listings/{listingId}/draft-jobs | Seller or seller agent | Ready media IDs and draft revision → queued analysis job |
| GET /listings/{listingId}/draft-jobs/{jobId} | Owner | Job state, proposed listing fields and uncertainties |
| POST /listings/{listingId}/views | Shopper | Deduplicated engagement event |
| GET /listings/{listingId}/analytics | Seller or seller agent | Views, inquiries, offers and window |
| GET /listings/{listingId}/promotions | Seller | Boost history |
| POST /listings/{listingId}/promotions | Seller or seller agent | Reason and duration → boost within seller's policy |
| DELETE /listings/{listingId}/promotions/{promotionId} | Seller | End boost |
| POST /buyer-requests | Buyer | Query, budget, currency, location and attributes → buyer request |
| GET /buyer-requests | Buyer | Owned requests and statuses |
| GET /buyer-requests/{id} | Buyer or buyer agent | Normalized filters and progress |
| PATCH /buyer-requests/{id} | Buyer | Change criteria or cancel search |
| GET /buyer-requests/{id}/matches | Buyer or buyer agent | Ranked results with match evidence |
| POST /negotiations | Buyer agent | Buyer request and listing IDs → negotiation context |
| GET /negotiations/{id} | Participant | Status and latest revision, with private policies redacted |
| GET /negotiations/{id}/offers | Participant | Immutable offer history |
| POST /negotiations/{id}/offers | Participant agent | AmountMinor, currency, kind and expectedRevision → new offer |
| POST /negotiations/{id}/close | Participant agent | Reason and current revision → close |
| POST /negotiations/{id}/approvals | Buyer agent | Firm offer ID and revision → reservation and approval |
| GET /approvals/{id} | Buyer or buyer agent | State, expiry, price and eligible decision channels |
| POST /approvals/{id}/phone-challenge | Buyer | Short-lived attempt-limited code for signed-in buyer |
| POST /approvals/{id}/calls | Buyer or buyer agent | Start one queued outbound call attempt |
| GET /approvals/{id}/calls/{callId} | Buyer or buyer agent | Attempt state and fallback availability |
| POST /approvals/{id}/decision | Buyer or voice service | Yes/no, offer revision, and verified call binding for voice |
| GET /deals/{id} | Participant | Terms, meetup and personal sync status |
| GET /agents/{agentId}/meetup-slots | Seller | Owned venue/time slots |
| POST /agents/{agentId}/meetup-slots | Seller | Venue, start, end and time zone |
| PATCH /agents/{agentId}/meetup-slots/{slotId} | Seller | Edit or retire an unbooked slot |
| GET /deals/{id}/meetup-options | Participant | Offered slot IDs, times and expiry |
| POST /deals/{id}/meetup-options | Seller agent | Pre-approved available slot IDs and expiry |
| POST /deals/{id}/meetups | Buyer or delegated buyer agent | Selected slot ID → committed meetup |
| GET /meetups/{id} | Participant | Venue, schedule, status and personal calendar state |
| POST /meetups/{id}/cancel | Participant | Reason and version → cancellation and notifications |
| GET /meetups/{id}/calendar.ics | Participant | Personal calendar file |
| GET /integrations/google-calendar | User | Connection and sync state |
| GET /integrations/google-calendar/connect | User | OAuth redirect using state and PKCE |
| GET /integrations/google-calendar/callback | OAuth redirect | Validate state, exchange code, store encrypted credentials |
| DELETE /integrations/google-calendar | User | Revoke connection and stored credentials |
| GET /notifications | User | Inbox with unread flag and cursor |
| PATCH /notifications/{id} | User | Mark read |
| POST /webhooks/twilio/voice | Twilio | Verify request → TwiML |
| POST /webhooks/twilio/status | Twilio | Verify and reconcile call state |
| WS /ws/twilio/media | Twilio | Signed upgrade and nonce-bound media transport |
| POST /webhooks/mux | Mux | Verify raw request body, dedupe and enqueue lifecycle event |

## 7. Third-party API inventory

| Provider | Calls used by v1 |
|---|---|
| OpenAI | `POST https://api.openai.com/v1/responses` for listing extraction, drafts and structured reasoning. `WS wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini` for audio and function calling |
| Twilio Voice | `POST /2010-04-01/Accounts/{AccountSid}/Calls.json` to dial. `GET /2010-04-01/Accounts/{AccountSid}/Calls/{CallSid}.json` to reconcile known attempts. List Calls for ambiguous creates. POST to the call resource with `Status=completed` for controlled hangup. TwiML Stream plus status callbacks |
| Twilio Verify | `POST /v2/Services/{ServiceSid}/Verifications` and `POST /v2/Services/{ServiceSid}/VerificationCheck` on `verify.twilio.com` for phone-number enrollment |
| Mux | `POST /video/v1/uploads`, `GET /video/v1/uploads/{uploadId}`, `GET /video/v1/assets/{assetId}`, and `DELETE /video/v1/assets/{assetId}` for cleanup. Signed HLS at `stream.mux.com/{playbackId}.m3u8` and a signed static rendition for frame sampling |
| Object storage | Presigned `PutObject`, `HeadObject` and read/decode for verification, `GetObject` for authorized viewing/analysis, `DeleteObject` for cleanup |
| Google Calendar | Google OAuth authorize, token exchange/refresh and revoke. Calendar v3 `POST /calendars/{calendarId}/events` and `GET/PATCH/DELETE /calendars/{calendarId}/events/{eventId}` under `https://www.googleapis.com/calendar/v3`. Use authorized owned-calendar event scopes and a stable provider event ID per participant |

[OpenAI image inputs](https://developers.openai.com/api/docs/guides/images-vision) · [Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs) · [Twilio Verify](https://www.twilio.com/docs/verify/api) · [Mux direct uploads](https://www.mux.com/docs/guides/upload-files-directly) · [Mux webhooks](https://www.mux.com/docs/core/listen-for-webhooks) · [Mux static renditions](https://www.mux.com/docs/guides/enable-static-mp4-renditions) · [Google Calendar events](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert) · [OAuth scopes](https://developers.google.com/workspace/calendar/api/auth)

## 8. State and acceptance criteria

Persist users, agent policy versions, listings, media, draft jobs, buyer requests, negotiations, offers, reservations, approvals, call attempts, deals, slots, meetups, calendar syncs, engagement, promotions, notifications, webhook receipts and outbox jobs. Use one live reservation per item, one deal per approval and one booking per slot. Reconcile provider callbacks and background work by persisted IDs. Keep provider secrets, playback tokens, raw audio, codes and private bargaining bounds out of logs.

| Check | Expected result |
|---|---|
| Seller uploads video and photos | Upload progress, playable preview, generated draft and publish after seller review |
| Upload fails or webhook replays | Actionable retry or one valid media record |
| Buyer requests an item below RM150 | Agent checks required attributes and negotiates within both agents' bounds |
| Buyer says yes after verification | One deal at the exact stated price and revision |
| Buyer says no, is unclear or misses call | No deal. In-app approval works only while the offer remains pending |
| Price changes or approval expires | Stale acceptance is rejected and changed terms require fresh consent |
| Concurrent requests target one item or slot | One winner and a conflict with refreshed state for the other |
| Meetup is confirmed | Both users see the same details, seller is notified, and connected calendars each get one event |
| Calendar call times out | Booking remains visible, retry reconciles by event ID, and an ICS download is available |
| Engagement is low | System suggests a boost or applies the seller's preauthorized policy |
