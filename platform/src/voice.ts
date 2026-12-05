import { createHmac, randomInt, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { decideApproval } from './transactions.ts'
import { actor, db, fail, transaction, tx } from './shared.ts'
import type { App } from './shared.ts'

// Phone approval over Twilio Programmable Voice. The platform dials the buyer, checks the one-time code
// shown in the app, reads the exact offer terms, and records a spoken or keypad yes/no through the same
// rules as an app decision. Anything unclear leaves the approval pending so the buyer can use the app.
// Twilio is called through its REST API with fetch, and webhooks are verified with Twilio's HMAC-SHA1 scheme.

const params = z.object({ id: z.uuid() })
const callSummary = z.object({
  id: z.uuid(), status: z.enum(['queued', 'dialing', 'verified', 'done', 'failed']),
  outcome: z.enum(['approved', 'declined', 'unclear', 'unavailable']).nullable(),
  code: z.string().nullable(), createdAt: z.string(),
})
const maxCallsPerApproval = 3
const maxCodeAttempts = 3
const now = "strftime('%Y-%m-%dT%H:%M:%fZ','now')"

type Config = { account: string; keySid: string; keySecret: string; authToken: string; from: string; to: string; origin: string }
type CallRow = {
  id: string; approval_id: string; buyer_id: string; offer_revision: number; code: string; call_sid: string | null
  status: 'queued' | 'dialing' | 'verified' | 'done' | 'failed'; outcome: string | null; attempts: number; step: number; created_at: string
}

export function voiceConfig(): Config | null {
  const env = (name: string) => process.env[name]?.trim() ?? ''
  const config = {
    account: env('TWILIO_ACCOUNT_SID'), keySid: env('TWILIO_API_KEY_SID'), keySecret: env('TWILIO_API_KEY_SECRET'),
    authToken: env('TWILIO_AUTH_TOKEN'), from: env('TWILIO_FROM_NUMBER'), to: env('TWILIO_TO_NUMBER'),
    origin: env('VOICE_PUBLIC_ORIGIN').replace(/\/+$/, ''),
  }
  if (Object.values(config).some(value => !value)) return null
  // Twilio only calls back over public HTTPS.
  if (!/^https:\/\/[^/]+$/.test(config.origin)) return null
  return config
}

export function twilioSignature(authToken: string, url: string, form: Record<string, string>) {
  const data = Object.keys(form).sort().reduce((text, key) => text + key + form[key], url)
  return createHmac('sha1', authToken).update(data).digest('base64')
}

function validSignature(config: Config, header: unknown, url: string, form: Record<string, string>) {
  if (typeof header !== 'string') return false
  const expected = Buffer.from(twilioSignature(config.authToken, url, form))
  const given = Buffer.from(header)
  return expected.length === given.length && timingSafeEqual(expected, given)
}

const escapeXml = (text: string) => text.replace(/[<>&"']/g, ch => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[ch]!)
function say(text: string) { return `<Say>${escapeXml(text)}</Say>` }
function hangup(message: string) { return `<?xml version="1.0" encoding="UTF-8"?><Response>${say(message)}<Hangup/></Response>` }
function gather(action: string, digits: number, speech: boolean, text: string) {
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Gather input="${speech ? 'speech dtmf' : 'dtmf'}" numDigits="${digits}" `
    + `action="${escapeXml(action)}" method="POST" actionOnEmptyResult="true" timeout="8" speechTimeout="auto">${say(text)}</Gather>`
    + `${say('We did not hear a response. Nothing was decided. You can still decide in the app.')}<Hangup/></Response>`
}

function ringgit(minor: number) {
  const whole = Math.floor(minor / 100), sen = minor % 100
  return `${whole} ringgit${sen ? ` and ${sen} sen` : ''}`
}

async function placeCall(config: Config, call: CallRow) {
  const hook = `${config.origin}/voice/${call.id}`
  const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${config.account}/Calls.json`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${config.keySid}:${config.keySecret}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      To: config.to, From: config.from, Url: `${hook}/start`, Method: 'POST',
      StatusCallback: `${hook}/status`, StatusCallbackMethod: 'POST',
      StatusCallbackEvent: 'completed', Timeout: '30',
    }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw new Error(`Twilio rejected the call (HTTP ${response.status})`)
  const body = await response.json() as { sid?: unknown }
  if (typeof body.sid !== 'string') throw new Error('Twilio returned no call ID')
  return body.sid
}

// Work scheduled from a response runs after that request's transaction has closed, so it must not inherit it.
const detached = (work: () => Promise<unknown>) => transaction.exit(() => void work().catch(() => undefined))

/** Queues a call row for a pending approval. Returns null when one cannot be queued. */
export async function queueApprovalCall(approvalId: string, buyerId: string) {
  return tx(c => {
    const { rows: [approval] } = c.query<{ revision: number }>(`SELECT o.revision FROM approvals a
      JOIN offers o ON o.id = a.offer_id JOIN negotiations n ON n.id = o.negotiation_id
      WHERE a.id = $1 AND n.buyer_id = $2 AND a.status = 'pending' AND o.expires_at > ${now}`, [approvalId, buyerId])
    if (!approval) return null
    const { rows: [live] } = c.query<CallRow>(`SELECT * FROM voice_calls WHERE approval_id = $1
      AND status IN ('queued', 'dialing', 'verified')`, [approvalId])
    if (live) return live
    const { rows: [{ total }] } = c.query<{ total: number }>('SELECT count(*) AS total FROM voice_calls WHERE approval_id = $1', [approvalId])
    if (total >= maxCallsPerApproval) return null
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
    return c.query<CallRow>(`INSERT INTO voice_calls (approval_id, buyer_id, offer_revision, code) VALUES ($1, $2, $3, $4)
      RETURNING *`, [approvalId, buyerId, approval.revision, code]).rows[0]
  })
}

/** Dials for a queued call. Runs after the request that queued it has committed. Failures leave the app path open. */
export async function dialQueuedCall(call: CallRow) {
  const config = voiceConfig()
  if (!config || call.status !== 'queued') return
  try {
    const sid = await placeCall(config, call)
    await tx(c => { c.query("UPDATE voice_calls SET call_sid = $2, status = 'dialing' WHERE id = $1 AND status = 'queued'", [call.id, sid]) })
  } catch {
    await tx(c => { c.query("UPDATE voice_calls SET status = 'failed' WHERE id = $1 AND status = 'queued'", [call.id]) })
  }
}

/** Called after an approval is created. Does nothing unless voice is configured and not switched off. */
export async function callForNewApproval(approvalId: string, buyerId: string) {
  if (!voiceConfig() || process.env.VOICE_AUTO_CALL === 'false') return
  // A replayed request for the same approval must not ring the buyer again.
  const { rows: [{ total }] } = await db.query<{ total: number }>('SELECT count(*) AS total FROM voice_calls WHERE approval_id = $1', [approvalId])
  if (total) return
  const call = await queueApprovalCall(approvalId, buyerId).catch(() => null)
  if (call) await dialQueuedCall(call)
}

const toSummary = (row: CallRow) => ({
  id: row.id, status: row.status, outcome: row.outcome as z.infer<typeof callSummary>['outcome'],
  // The code is only useful while the call is live, and only the buyer can read it.
  code: row.status === 'queued' || row.status === 'dialing' || row.status === 'verified' ? row.code : null,
  createdAt: row.created_at,
})

export function registerVoice(app: App, dispatchBuyer?: string) {
  // When a buyer's agent asks for approval, call the buyer once the approval has committed.
  app.addHook('onSend', async (req, reply, payload) => {
    if (req.routeOptions.url !== '/v1/negotiations/:id/approvals' || reply.statusCode !== 201 || typeof payload !== 'string') return payload
    try {
      const approval = JSON.parse(payload) as { id?: unknown; buyerId?: unknown; status?: unknown }
      if (typeof approval.id === 'string' && typeof approval.buyerId === 'string' && approval.status === 'pending') {
        reply.raw.once('finish', () => detached(() => callForNewApproval(approval.id as string, approval.buyerId as string)))
      }
    } catch { /* not JSON: nothing to call about */ }
    return payload
  })

  app.post('/v1/approvals/:id/call', { schema: { params, body: z.strictObject({}), response: { 201: callSummary } } }, async (req, reply) => {
    const who = actor(req)
    if (who.kind !== 'user' || who.role !== 'buyer') fail(403, 'FORBIDDEN', 'Signed-in buyer required')
    if (!voiceConfig()) fail(503, 'VOICE_DISABLED', 'Phone approval is not configured on this platform.')
    const call = await queueApprovalCall(req.params.id, who.userId)
    if (!call) fail(409, 'CALL_UNAVAILABLE', 'This approval cannot be approved by phone right now.')
    // The call is placed once this request has committed, so Twilio can never fetch a row that does not exist yet.
    if (call.status === 'queued') reply.raw.once('finish', () => detached(() => dialQueuedCall(call)))
    return reply.code(201).send(toSummary(call))
  })

  app.get('/v1/approvals/:id/call', { schema: { params, response: { 200: callSummary.nullable() } } }, async req => {
    const who = actor(req)
    if (who.kind !== 'user' || who.role !== 'buyer') fail(403, 'FORBIDDEN', 'Signed-in buyer required')
    const { rows: [row] } = await db.query<CallRow>(`SELECT * FROM voice_calls WHERE approval_id = $1 AND buyer_id = $2
      ORDER BY created_at DESC, rowid DESC LIMIT 1`, [req.params.id, who.userId])
    return row ? toSummary(row) : null
  })

  // Twilio webhooks. They sit outside /v1 so they use no session; the signature is the credential.
  app.register(async hooks => {
    hooks.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 16_384 }, (_req, body, done) => {
      const form = new URLSearchParams(String(body))
      if (new Set(form.keys()).size !== [...form.keys()].length) return done(new Error('Duplicate form fields'), undefined)
      done(null, Object.fromEntries(form))
    })
    const xml = (reply: { type: (value: string) => unknown }) => { reply.type('text/xml'); return undefined }

    // Twilio trial accounts fetch this first document unsigned, so it reveals nothing but the request for the code.
    hooks.post<{ Params: { id: string } }>('/voice/:id/start', async (req, reply) => {
      const { rows: [call] } = await db.query<CallRow>('SELECT * FROM voice_calls WHERE id = $1', [req.params.id])
      xml(reply)
      if (!call || call.status !== 'dialing') return hangup('This call is no longer active.')
      return gather(`${voiceConfig()?.origin}/voice/${call.id}/0`, 6, false,
        'This is a marketplace approval call. Enter the six digit code shown in the app on your keypad.')
    })

    hooks.post<{ Params: { id: string; step: string }; Body: Record<string, string> | undefined }>('/voice/:id/:step', async (req, reply) => {
      const config = voiceConfig()
      const form = req.body
      if (!config || !form || !validSignature(config, req.headers['x-twilio-signature'], config.origin + req.url, form)
        || form.AccountSid !== config.account) return reply.code(403).send()
      const { rows: [call] } = await db.query<CallRow>('SELECT * FROM voice_calls WHERE id = $1', [req.params.id])
      if (!call || !call.call_sid || form.CallSid !== call.call_sid) return reply.code(403).send()

      if (req.params.step === 'status') {
        // A late status report never changes a decision; it only closes out a call that produced none.
        if (['completed', 'busy', 'failed', 'no-answer', 'canceled'].includes(form.CallStatus ?? '')) {
          await tx(c => { c.query(`UPDATE voice_calls SET status = CASE WHEN outcome IS NULL THEN 'failed' ELSE 'done' END
            WHERE id = $1 AND status IN ('dialing', 'verified', 'queued')`, [call.id]) })
        }
        return reply.code(204).send()
      }

      xml(reply)
      const step = Number(req.params.step)
      if (!Number.isSafeInteger(step) || String(step) !== req.params.step || step !== call.step || call.status === 'done' || call.status === 'failed') {
        return hangup('This call is no longer active.')
      }
      const next = `${config.origin}/voice/${call.id}/${step + 1}`
      const finish = (outcome: string, message: string) => tx(c => {
        c.query("UPDATE voice_calls SET status = 'done', outcome = $2, step = step + 1 WHERE id = $1", [call.id, outcome])
        return hangup(message)
      })

      if (call.status !== 'verified') {
        if (form.Digits === call.code) {
          await tx(c => { c.query("UPDATE voice_calls SET status = 'verified', step = step + 1 WHERE id = $1", [call.id]) })
          return await terms(call, next)
        }
        const attempts = call.attempts + 1
        if (attempts >= maxCodeAttempts || !form.Digits) {
          return await finish('unclear', 'We could not verify the code. Nothing was decided. You can still decide in the app.')
        }
        await tx(c => { c.query('UPDATE voice_calls SET attempts = $2, step = step + 1 WHERE id = $1', [call.id, attempts]) })
        return gather(next, 6, false, 'That code was not correct. Enter the six digit code shown in the app.')
      }

      const speech = (form.SpeechResult ?? '').trim().toLowerCase().replace(/[.!]+$/, '')
      const digit = form.Digits
      const yes = (speech === 'yes' && !digit) || digit === '1'
      const no = (speech === 'no' && !digit) || digit === '2'
      if (yes || no) {
        try {
          await tx(c => decideApproval(c, dispatchBuyer, call.buyer_id, call.approval_id,
            { decision: yes ? 'yes' : 'no', offerRevision: call.offer_revision }, 'phone'))
        } catch {
          return await finish('unavailable', 'This offer is no longer available, so nothing was approved. Please check the app.')
        }
        return await finish(yes ? 'approved' : 'declined',
          yes ? 'Approved. Your purchase is confirmed. Please book a meetup in the app.' : 'Declined. The offer was turned down.')
      }
      // One clarification, then leave the decision for the app.
      if (call.attempts >= 1) return await finish('unclear', 'We did not get a clear decision. Nothing was decided. You can still decide in the app.')
      await tx(c => { c.query('UPDATE voice_calls SET attempts = attempts + 1, step = step + 1 WHERE id = $1', [call.id]) })
      return await terms(call, next, 'I need a clear yes or no about this exact offer.')
    })

    async function terms(call: CallRow, action: string, preface = '') {
      const { rows: [offer] } = await db.query<{ item_title: string; amount_minor: number; conditions: string }>(`SELECT o.item_title, o.amount_minor, o.conditions
        FROM approvals a JOIN offers o ON o.id = a.offer_id WHERE a.id = $1 AND a.status = 'pending' AND o.expires_at > ${now}`, [call.approval_id])
      if (!offer) {
        await tx(c => { c.query("UPDATE voice_calls SET status = 'done', outcome = 'unavailable' WHERE id = $1", [call.id]) })
        return hangup('This offer is no longer available, so nothing was approved. Please check the app.')
      }
      const conditions = offer.conditions ? ` Conditions: ${offer.conditions}.` : ''
      return gather(action, 1, true, [preface, `${offer.item_title} for exactly ${ringgit(offer.amount_minor)}.${conditions}`,
        'Say yes or press 1 to approve. Say no or press 2 to decline.'].filter(Boolean).join(' '))
    }
  })
}
