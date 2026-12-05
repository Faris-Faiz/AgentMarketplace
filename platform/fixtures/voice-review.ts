// Local provider replacement for the browser rehearsal. Production never imports this module.
import { pathToFileURL } from 'node:url'
import twilio from 'twilio'
import type { VoiceReviewConfig } from '../src/voice-review.ts'

const account = 'AC' + '0'.repeat(32)
const authToken = 'local-voice-fixture-signing-key'
const to = '+12025550101'
const from = '+12025550100'
const callSid = (id: string) => 'CA' + id.replaceAll('-', '')
function loopback(origin: string) {
  const url = new URL(origin)
  if (url.origin !== origin || url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw new Error('Fixture requires loopback HTTP')
}

export function fixtureVoiceReview(origin: string, buyerId: string): VoiceReviewConfig {
  loopback(origin)
  return { buyerId, account, authToken, to, from, origin, dial: async startUrl => {
    const id = new URL(startUrl).pathname.split('/')[3]
    return callSid(id)
  } }
}

export async function signedVoiceCallback(origin: string, approvalId: string, step: 'verify' | 'status',
  fields: Record<string, string>, validSignature = true) {
  loopback(origin)
  const url = origin + '/voice/reviews/' + encodeURIComponent(approvalId) + '/' + step
  const body = { AccountSid: account, CallSid: callSid(approvalId), From: from, To: to, ...fields }
  return fetch(url, { method: 'POST', redirect: 'error', body: new URLSearchParams(body),
    headers: { 'x-twilio-signature': validSignature ? twilio.getExpectedTwilioSignature(authToken, url, body) : 'invalid' } })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 3001)
  const buyerId = process.env.VOICE_REVIEW_BUYER_ID || process.env.BUYER_USER_ID
  if (!buyerId) throw new Error('Set VOICE_REVIEW_BUYER_ID to the local buyer account ID')
  const { migrate } = await import('../db/migrate.ts')
  const { buildApp } = await import('../src/app.ts')
  const { dispatchConfig } = await import('../src/dispatch.ts')
  await migrate()
  const app = await buildApp({ voiceReview: fixtureVoiceReview('http://127.0.0.1:' + port, buyerId),
    buyerDispatch: dispatchConfig(process.env) })
  await app.listen({ host: '127.0.0.1', port })
}
