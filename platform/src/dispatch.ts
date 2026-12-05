import { z } from 'zod'
import { db, tx } from './shared.ts'
import type { App, DbClient } from './shared.ts'

export type BuyerDispatch = { buyerId: string; endpoint: URL; token: string }
type BuyerJob = { type: 'buyer.requested'; requestId: string; revision: number } | { type: 'deal.approved'; dealId: string }

export function dispatchConfig(env: NodeJS.ProcessEnv): BuyerDispatch | undefined {
  const { BUYER_WORKER_ORIGIN: origin, DISPATCHER_TOKEN: token, BUYER_USER_ID: buyerId } = env
  if (!origin && !token && !buyerId) return
  if (!origin || !token || token.length < 24 || !buyerId || !z.uuid().safeParse(buyerId).success) {
    throw new Error('Set BUYER_WORKER_ORIGIN, BUYER_USER_ID and DISPATCHER_TOKEN together on the platform')
  }
  const url = new URL(origin)
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))) {
    throw new Error('Buyer worker requires an HTTPS origin or a loopback HTTP origin')
  }
  return { buyerId: buyerId.toLowerCase(), endpoint: new URL('/internal/jobs', url), token }
}

export function queueBuyerJob(client: DbClient, configuredBuyer: string | undefined, buyerId: string, event: BuyerJob) {
  if (configuredBuyer === buyerId) {
    client.query('INSERT INTO buyer_dispatch (buyer_id, event) VALUES ($1, $2)', [buyerId, JSON.stringify(event)])
  }
}

export async function deliverBuyerJobs(config: BuyerDispatch, log: App['log']) {
  const { rows } = db.query<{ id: number; event: string; attempts: number }>(
    'SELECT id, event, attempts FROM buyer_dispatch WHERE buyer_id = $1 AND ready_at <= unixepoch() ORDER BY ready_at, id LIMIT 8',
    [config.buyerId])
  for (const row of rows) {
    try {
      const response = await fetch(config.endpoint, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3000),
        headers: { Authorization: 'Bearer ' + config.token, 'Content-Type': 'application/json' }, body: row.event,
      })
      if (response.status !== 202) {
        await response.body?.cancel()
        throw new Error('Buyer worker returned HTTP ' + response.status)
      }
      const accepted = await response.json()
      if (!accepted || typeof accepted.jobId !== 'string' || !accepted.jobId) throw new Error('Missing buyer job ID')
    } catch (error) {
      log.warn({ dispatchId: row.id, reason: error instanceof Error ? error.message : 'delivery failed' }, 'Retrying buyer job')
      await tx(c => c.query('UPDATE buyer_dispatch SET attempts = attempts + 1, ready_at = unixepoch() + $2 WHERE id = $1',
        [row.id, 2 ** Math.min(row.attempts, 6)]))
      continue
    }
    // The buyer deduplicates the same request/revision or deal if delivery is replayed after a crash.
    await tx(c => c.query('DELETE FROM buyer_dispatch WHERE id = $1 AND event = $2', [row.id, row.event]))
  }
}

export function startBuyerDispatch(app: App, config: BuyerDispatch) {
  let active: Promise<void> | undefined
  let timer: NodeJS.Timeout
  app.addHook('onListen', async () => {
    timer = setInterval(() => {
      active ??= deliverBuyerJobs(config, app.log)
        .catch(error => app.log.error({ err: error }, 'Buyer dispatch failed'))
        .finally(() => { active = undefined })
    }, 500)
    timer.unref()
  })
  app.addHook('onClose', async () => { clearInterval(timer); await active })
}
