import { createHmac, randomInt } from 'node:crypto'
import twilio from 'twilio'
import type { ZodTypeProvider } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { actor, db, fail, tx, type App } from './shared.ts'
import { approvalById } from './transactions.ts'

export type VoiceReviewConfig = {
  buyerId: string
  origin: string
  account: string
  authToken: string
  to: string
  from: string
  dial: (startUrl: string, statusUrl: string) => Promise<string>
}

export function voiceReviewConfig(env: NodeJS.ProcessEnv): VoiceReviewConfig | undefined {
  if (!env.VOICE_REVIEW_ORIGIN && !env.VOICE_REVIEW_BUYER_ID) return
  const config = z.object({
    VOICE_REVIEW_ORIGIN: z.url(), VOICE_REVIEW_BUYER_ID: z.uuid(),
    TWILIO_ACCOUNT_SID: z.string().regex(/^AC[0-9a-f]{32}$/i),
    TWILIO_AUTH_TOKEN: z.string().min(16), TWILIO_API_KEY_SID: z.string().regex(/^SK[0-9a-f]{32}$/i),
    TWILIO_API_KEY_SECRET: z.string().min(16),
    TWILIO_FROM_NUMBER: z.string().regex(/^\+[1-9]\d{1,14}$/),
    TWILIO_TO_NUMBER: z.string().regex(/^\+[1-9]\d{1,14}$/),
  }).safeParse(env)
  if (!config.success) throw new Error('Incomplete voice review configuration. See platform/VOICE-REVIEW.md.')
  const v = config.data
  const url = new URL(v.VOICE_REVIEW_ORIGIN)
  if (url.protocol !== 'https:' || url.origin !== v.VOICE_REVIEW_ORIGIN.replace(/\/$/, '')) {
    throw new Error('VOICE_REVIEW_ORIGIN must be a public HTTPS origin')
  }
  const client = twilio(v.TWILIO_API_KEY_SID, v.TWILIO_API_KEY_SECRET, {
    accountSid: v.TWILIO_ACCOUNT_SID, autoRetry: false, timeout: 15_000, logLevel: 'silent',
  })
  return {
    buyerId: v.VOICE_REVIEW_BUYER_ID.toLowerCase(), account: v.TWILIO_ACCOUNT_SID,
    origin: url.origin, authToken: v.TWILIO_AUTH_TOKEN, to: v.TWILIO_TO_NUMBER, from: v.TWILIO_FROM_NUMBER,
    dial: async (url, statusCallback) => (await client.calls.create({
      from: v.TWILIO_FROM_NUMBER, to: v.TWILIO_TO_NUMBER, url, statusCallback,
      method: 'POST', statusCallbackMethod: 'POST', timeout: 25, timeLimit: 300,
    })).sid,
  }
}

const params = z.object({ id: z.uuid() })
const resource = '/v1/approvals/:id/voice-review'
const webhook = '/voice/reviews/:id'
const terminal = 'Return to the signed-in approval page to review and decide.'
function say(text: string) {
  const response = new twilio.twiml.VoiceResponse()
  response.say(text)
  response.hangup()
  return response.toString()
}

export async function registerVoiceReview(app: App, config?: VoiceReviewConfig) {
  // A queued consent cannot travel to a newly configured phone number or provider account.
  const enrollment = config && createHmac('sha256', config.authToken)
    .update(JSON.stringify([config.buyerId, config.account, config.from, config.to])).digest('hex')
  app.get(resource, { schema: { params } }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    const who = actor(req)
    if (!config || who.kind !== 'user' || who.role !== 'buyer' || who.userId !== config.buyerId) return { enabled: false }
    const approval = approvalById(db, req.params.id, who.userId)
    if (approval.status !== 'pending') return { enabled: false }
    const { rows: [review] } = db.query(`SELECT *, unixepoch() - created_at AS age FROM voice_reviews
      WHERE approval_id = $1`, [approval.id])
    if (!review) return { enabled: true, state: 'available' }
    if (review.enrollment !== enrollment || review.offer_revision !== approval.offerRevision) return { enabled: false }
    const state = review.age >= 300 && review.state !== 'reviewed' ? 'ended' : review.state
    return { enabled: true, state, code: ['queued', 'dispatching', 'calling'].includes(state) ? review.keypad_code : undefined }
  })
  app.post(resource, { schema: { params, body: z.strictObject({ consent: z.literal(true), offerRevision: z.int().positive() }) } }, async (req, reply) => {
    const who = actor(req)
    if (!config || who.kind !== 'user' || who.role !== 'buyer' || who.userId !== config.buyerId) {
      fail(403, 'FORBIDDEN', 'Voice review requires the enrolled buyer.')
    }
    await tx(c => {
      const a = approvalById(c, req.params.id, who.userId)
      if (a.status !== 'pending' || a.offerRevision !== req.body.offerRevision) fail(409, 'CONFLICT', 'Review the current offer in the app.')
      if (c.query('SELECT 1 FROM voice_reviews WHERE approval_id = $1', [a.id]).rowCount) return
      const recent = c.query(`SELECT 1 FROM voice_reviews WHERE buyer_id = $1 AND created_at > unixepoch() - 86400
        GROUP BY buyer_id HAVING count(*) >= 3 OR max(created_at) > unixepoch() - 60`, [who.userId])
      if (recent.rowCount) {
        fail(429, 'VOICE_LIMIT', 'Call limit reached. You can decide on this page.')
      }
      c.query(`INSERT INTO voice_reviews (approval_id, offer_revision, buyer_id, enrollment, keypad_code)
        VALUES ($1, $2, $3, $4, $5)`, [a.id, a.offerRevision, who.userId, enrollment, String(randomInt(100000, 1000000))])
    })
    return reply.code(202).send({ requested: true })
  })
  if (!config) return
  const voice = config
  async function dispatch() {
    if (!db.query("SELECT 1 FROM voice_reviews WHERE state = 'queued' AND enrollment = $1 LIMIT 1", [enrollment]).rowCount) return
    const id = await tx(c => {
      const { rows: [r] } = c.query(`SELECT *, unixepoch() - created_at AS age FROM voice_reviews
        WHERE state = 'queued' AND enrollment = $1 ORDER BY created_at LIMIT 1`, [enrollment])
      if (!r) return
      const a = approvalById(c, r.approval_id, voice.buyerId)
      const active = r.age < 60 && a.status === 'pending' && a.offerRevision === r.offer_revision
      // Claim before network I/O. A crash or ambiguous provider response must never dial twice.
      c.query('UPDATE voice_reviews SET state = $2 WHERE approval_id = $1', [a.id, active ? 'dispatching' : 'ended'])
      if (active) return a.id as string
    })
    if (!id) return
    const base = voice.origin + '/voice/reviews/' + id
    let sid: string | null = null
    try { sid = await voice.dial(base + '/start', base + '/status') } catch { /* An ambiguous dispatch ends here. */ }
    await tx(c => c.query('UPDATE voice_reviews SET call_sid = $2, state = $3 WHERE approval_id = $1',
      [id, sid, sid ? 'calling' : 'ended']))
  }
  let timer: NodeJS.Timeout
  let active: Promise<void> | undefined
  app.addHook('onListen', async () => {
    timer = setInterval(() => {
      active ??= dispatch().catch(() => app.log.warn('Voice dispatch unavailable')).finally(() => { active = undefined })
    }, 500)
    timer.unref()
  })
  app.addHook('onClose', async () => { clearInterval(timer); await active })

  await app.register(async instance => {
    const callbacks = instance.withTypeProvider<ZodTypeProvider>()
    callbacks.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 16384 }, (_req, input, done) => {
      const form = new URLSearchParams(String(input))
      if (form.size !== new Set(form.keys()).size) return done(Object.assign(new Error('Invalid form'), { statusCode: 400 }))
      done(null, Object.fromEntries(form))
    })
    // The trial can fetch an unsigned start document. Its only content is the keypad challenge.
    callbacks.post(webhook + '/start', { schema: { params, hide: true } }, async (req, reply) => {
      const response = new twilio.twiml.VoiceResponse()
      response.gather({ input: ['dtmf'], numDigits: 6, timeout: 12, actionOnEmptyResult: true, method: 'POST',
        action: voice.origin + '/voice/reviews/' + req.params.id + '/verify',
      }).say('Marketplace review. Enter the six digit code shown on your signed-in approval page.')
      return reply.type('text/xml').send(response.toString())
    })
    callbacks.post(webhook + '/:step', { schema: { hide: true, params: params.extend({ step: z.enum(['verify', 'status']) }),
      body: z.record(z.string(), z.string()),
    } }, async (req, reply) => {
      const body = req.body
      const signature = req.headers['x-twilio-signature']
      if (req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded' ||
        typeof signature !== 'string' || body.AccountSid !== voice.account || body.To !== voice.to ||
        !twilio.validateRequest(voice.authToken, signature, voice.origin + req.url, body)) return reply.code(403).send()
      const result = await tx(c => {
        const { rows: [r] } = c.query(`SELECT *, unixepoch() - created_at AS age FROM voice_reviews
          WHERE approval_id = $1 AND call_sid = $2 AND enrollment = $3`, [req.params.id, body.CallSid, enrollment])
        if (!r) fail(403, 'FORBIDDEN', 'Unrecognized call.')
        const end = () => c.query("UPDATE voice_reviews SET state = 'ended' WHERE approval_id = $1 AND state = 'calling'", [r.approval_id])
        if (req.params.step === 'status') {
          if (['completed', 'busy', 'failed', 'no-answer', 'canceled'].includes(body.CallStatus)) end()
          return
        }
        const a = approvalById(c, r.approval_id, voice.buyerId)
        if (!['calling', 'reviewed'].includes(r.state) || r.age >= 300 || body.Digits !== r.keypad_code ||
          a.status !== 'pending' || a.offerRevision !== r.offer_revision) {
          end()
          return say('Review unavailable. ' + terminal)
        }
        c.query("UPDATE voice_reviews SET state = 'reviewed' WHERE approval_id = $1", [a.id])
        return say(`Item: ${a.itemTitle}. Price: ${(a.amountMinor / 100).toFixed(2)} Malaysian ringgit, MYR. Seller conditions: ${a.conditions || 'None'}. Offer revision ${a.offerRevision}. On the approval page where you found this code, use Approve purchase or Decline offer.`)
      })
      return result ? reply.type('text/xml').send(result) : reply.code(204).send()
    })
  })
}
