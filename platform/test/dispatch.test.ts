import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { test } from 'node:test'
import { buildApp } from '../src/app.ts'
import { deliverBuyerJobs, dispatchConfig, queueBuyerJob } from '../src/dispatch.ts'
import { db, tx } from '../src/shared.ts'

test('committed jobs retry with the same payload and only reach the configured buyer', async t => {
  const events: unknown[] = []
  const token = randomUUID()
  const worker = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer ' + token)
    assert.equal(req.url, '/internal/jobs')
    const body = []
    for await (const chunk of req) body.push(chunk)
    events.push(JSON.parse(Buffer.concat(body).toString()))
    res.writeHead(events.length === 1 ? 503 : 202).end(JSON.stringify({ jobId: 'accepted' }))
  })
  worker.listen(0, '127.0.0.1')
  await once(worker, 'listening')
  t.after(() => new Promise<void>(resolve => worker.close(() => resolve())))
  const address = worker.address()
  assert.ok(address && typeof address === 'object')
  const buyer = randomUUID(), other = randomUUID()
  const config = dispatchConfig({ BUYER_USER_ID: buyer, BUYER_WORKER_ORIGIN: 'http://127.0.0.1:' + address.port, DISPATCHER_TOKEN: token })!
  db.query("INSERT INTO accounts(id, role, display_name) VALUES ($1,'buyer','first'), ($2,'buyer','second')", [buyer, other])
  const event = { type: 'buyer.requested' as const, requestId: randomUUID(), revision: 1 }
  await assert.rejects(tx(c => { queueBuyerJob(c, buyer, buyer, event); throw new Error('rollback') }))
  await tx(c => {
    queueBuyerJob(c, buyer, other, event)
    queueBuyerJob(c, buyer, buyer, event)
  })
  const app = await buildApp()
  t.after(() => app.close())
  await deliverBuyerJobs(config, app.log)
  assert.equal(db.query('SELECT attempts FROM buyer_dispatch').rows[0].attempts, 1)
  await deliverBuyerJobs(config, app.log)
  assert.deepEqual(events, [event])
  db.query('UPDATE buyer_dispatch SET ready_at = 0')
  await deliverBuyerJobs(config, app.log)
  assert.deepEqual(events, [event, event])
  assert.equal(db.query('SELECT id FROM buyer_dispatch').rows.length, 0)
})
