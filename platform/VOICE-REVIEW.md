# Voice review of a buyer approval

A signed-in buyer opens a pending approval, selects **Call my enrolled phone once** and presses **Request review call**. The approval page displays a six-digit keypad code. After the recipient enters it, Twilio reads the platform offer’s item, exact price in MYR, seller conditions and offer revision. The buyer can use **Return to this approval** to open the matching approval after sign-in, then choose **Approve purchase** or **Decline offer**. A missed call, wrong code or provider failure leaves the decision pending until the approval changes or expires.

## Local signed fixture

On Node 24, run the following from the repository root.

```sh
cd platform
npm ci
node --import ./db/preload-tests.ts --test test/voice-review.test.ts
```

The tests create a temporary SQLite database, an actual held firm offer, and a loopback platform with a fake dialer. They exercise the signed Twilio form callbacks over HTTP and the production Twilio SDK with its network transport mocked.

For a browser rehearsal, start the seeded platform from `platform/` with the following command. The fixture launcher binds to loopback and always uses simulated delivery. Run the web and workers with the normal harness configuration. The launcher also accepts the existing buyer dispatch environment. [Local harness setup](HARNESS.md)

```sh
VOICE_REVIEW_BUYER_ID=10000000-0000-4000-8000-000000000001 node fixtures/voice-review.ts
```

After requesting the call, wait for the authenticated `GET /v1/approvals/{id}/voice-review` to report `calling`. In the browser test, use the fixture helper with the approval ID from the page and the code displayed on it.

```js
import { signedVoiceCallback } from '../platform/fixtures/voice-review.ts'

const response = await signedVoiceCallback(platformOrigin, approvalId, 'verify', { Digits: code })
assert.equal(response.status, 200)
const spokenTerms = await response.text()
```

For a missed call, send a signed `status` callback with `{ CallStatus: 'no-answer' }` instead. Open the approval again to see the pending app decision.

## Provider configuration

The regular platform server enables voice review when both `VOICE_REVIEW_*` settings and all Twilio settings below are supplied. Configure them only in the platform server environment. The operator enrolls one consenting demo recipient by pairing their verified Twilio destination with their platform buyer account.

| Setting | Value |
| --- | --- |
| `VOICE_REVIEW_BUYER_ID` | UUID of the enrolled buyer account |
| `VOICE_REVIEW_ORIGIN` | Public HTTPS origin that serves `/voice/reviews/*` on the platform |
| `TWILIO_ACCOUNT_SID` | Twilio account for outbound calls |
| `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET` | API key with permission to create calls in that account |
| `TWILIO_AUTH_TOKEN` | Account Auth Token for Twilio webhook signature validation |
| `TWILIO_FROM_NUMBER` | Account’s voice-enabled caller number in E.164 format |
| `TWILIO_TO_NUMBER` | Enrolled demo recipient in E.164 format |

Use `npm start` from `platform/` with the configured environment. The normal web approval page issues the consent request. The server creates a Twilio call to the configured destination and uses the configured HTTPS origin when validating signatures. Keep request body logging and request inspection disabled at the ingress. The public start document supports the Twilio trial’s unsigned greeting fetch. All keypad and call-status processing requires a signed form for the bound call SID, account and recipient. [Twilio Call resource](https://www.twilio.com/docs/voice/api/call-resource) · [Twilio webhook signatures](https://www.twilio.com/docs/usage/webhooks/webhooks-security)

SQLite records consent once per approval, allows one new call per minute and three per rolling 24 hours per buyer. The dispatcher rechecks the approval and claims the call before contacting Twilio. It skips queued requests older than a minute, and the keypad challenge expires five minutes after consent. A crash or ambiguous delivery can leave the buyer without a call. The buyer can still decide in the app. The standalone synthetic chair demo retains its own flow. [Buyer voice demo](../buyer-harness/README.md#standalone-phone-approval-demo)
