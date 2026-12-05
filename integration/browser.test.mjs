import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const root = fileURLToPath(new URL('../', import.meta.url))
const origin = port => 'http://127.0.0.1:' + port
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim()

async function ready(url, process) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (process.exitCode !== null || process.signalCode) throw new Error('Service exited while starting ' + url)
    try { if ((await fetch(url, { signal: AbortSignal.timeout(500) })).ok) return } catch {}
    await delay(200)
  }
  throw new Error('Service did not start at ' + url)
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode) return
  const closed = once(child, 'exit')
  child.kill('SIGTERM')
  const timeout = setTimeout(() => child.kill('SIGKILL'), 6000)
  try { await closed } finally { clearTimeout(timeout) }
}

test('two browser sessions trade across both workers and recover while the buyer is offline', { timeout: 150_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'market-browser-'))
  const children = []
  const freePorts = []
  let postgres, browser
  const model = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const request = JSON.parse(Buffer.concat(chunks).toString())
    const name = request.text?.format?.name
    const verdict = name === 'buyer_intent_verdict' ? { result: 'safe' } : name === 'seller_intent' ? { verdict: 'allow' } : null
    if (req.url !== '/v1/responses' || !verdict) { res.writeHead(400).end(); return }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ id: 'resp_fixture', object: 'response', status: 'completed', output: [{
      type: 'message', role: 'assistant', status: 'completed', id: 'msg_fixture',
      content: [{ type: 'output_text', text: JSON.stringify(verdict), annotations: [] }],
    }] }))
  })
  function start(pkg, args, env) {
    const child = spawn(process.execPath, args, { cwd: join(root, pkg), env: { ...process.env, ...env }, stdio: 'ignore' })
    children.push(child)
    return child
  }
  try {
    for (let n = 0; n < 4; n++) {
      const server = createServer().listen(0, '127.0.0.1')
      await once(server, 'listening')
      freePorts.push(server)
    }
    const [apiPort, sellerPort, buyerPort, webPort] = freePorts.map(s => s.address().port)
    model.listen(0, '127.0.0.1')
    await once(model, 'listening')
    await Promise.all(freePorts.map(s => new Promise(resolve => s.close(resolve))))
    const modelEnv = { OPENAI_BASE_URL: origin(model.address().port) + '/v1', OPENAI_API_KEY: 'offline-test' }
    const filename = join(dir, 'platform.sqlite')
    // The regular seed writes credentials relative to its script. Keep this run out of the developer's demo.
    await mkdir(join(dir, 'db'))
    for (const name of ['src', 'migrations', 'node_modules']) await symlink(join(root, 'platform', name), join(dir, name))
    for (const file of ['db/seed.ts', 'db/migrate.ts', 'package.json']) await copyFile(join(root, 'platform', file), join(dir, file))
    execFileSync(process.execPath, ['db/seed.ts'], { cwd: dir, env: { ...process.env, SQLITE_PATH: filename } })
    const demo = JSON.parse(await readFile(join(dir, '.demo.json')))
    const password = randomUUID(), dispatchToken = randomUUID(), peerToken = randomUUID()
    postgres = execFileSync('docker', ['run', '--rm', '-d', '-p', '127.0.0.1::5432', '-e', 'POSTGRES_PASSWORD',
      'postgres:17-alpine'], { encoding: 'utf8', env: { ...process.env, POSTGRES_PASSWORD: password } }).trim()
    const pgPort = docker('port', postgres, '5432/tcp').split(':').at(-1)
    for (let n = 0; ; n++) {
      try { docker('exec', postgres, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'); break }
      catch (error) { if (n >= 100) throw error; await delay(200) }
    }
    const apiEnv = { PLATFORM_PORT: String(apiPort), HOST: '127.0.0.1', SQLITE_PATH: filename,
      BUYER_WORKER_ORIGIN: origin(buyerPort), BUYER_USER_ID: demo.buyer.userId, DISPATCHER_TOKEN: dispatchToken }
    const api = start('platform', ['src/server.ts'], apiEnv)
    await ready(origin(apiPort) + '/healthz', api)
    const seller = start('seller-agent', ['start-platform.ts'], {
      ...modelEnv, SELLER_PORT: String(sellerPort), PLATFORM_ORIGIN: origin(apiPort), SELLER_PLATFORM_TOKEN: demo.seller.agentToken,
      SELLER_AGENT_ID: demo.seller.agentId, BUYER_USER_ID: demo.buyer.userId, BUYER_PEER_TOKEN: peerToken,
      SELLER_DB_PATH: join(dir, 'seller.sqlite'),
    })
    await ready(origin(sellerPort) + '/.well-known/agent-card.json', seller)
    const buyerEnv = { ...modelEnv, BUYER_PORT: String(buyerPort), PLATFORM_ORIGIN: origin(apiPort),
      BUYER_PLATFORM_TOKEN: demo.buyer.agentToken, DISPATCHER_TOKEN: dispatchToken, BUYER_ORIGIN: origin(buyerPort),
      SELLER_PEERS: JSON.stringify({ [demo.seller.agentId]: { endpoint: origin(sellerPort) + '/a2a', token: peerToken } }),
      DATABASE_URL: 'postgresql://postgres:' + password + '@127.0.0.1:' + pgPort + '/postgres' }
    const buyer = start('buyer-harness', ['dist/index.js'], buyerEnv)
    await ready(origin(buyerPort) + '/.well-known/agent-card.json', buyer)
    const web = start('web', ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(webPort)],
      { PLATFORM_ORIGIN: origin(apiPort) })
    await ready(origin(webPort), web)
    browser = await chromium.launch({ channel: 'chrome', headless: true })
    async function login(role) {
      const ctx = await browser.newContext()
      const page = await ctx.newPage()
      await page.goto(origin(webPort))
      await page.getByLabel('Demo session token').fill(demo[role].sessionToken)
      await page.getByRole('button', { name: 'Enter workspace' }).click()
      await page.getByRole('navigation').waitFor()
      return page
    }
    const sellerPage = await login('seller'), buyerPage = await login('buyer')
    const nav = (page, name) => page.getByRole('navigation').getByRole('button', { name, exact: true }).click()
    await nav(sellerPage, 'New listing')
    await sellerPage.getByLabel('Title', { exact: true }).fill('Copper reading lamp')
    await sellerPage.getByLabel('Location', { exact: true }).fill('Kuala Lumpur')
    await sellerPage.getByLabel('Asking price (RM)').fill('129')
    await sellerPage.getByLabel('Private minimum price (RM)').fill('115')
    await sellerPage.getByRole('button', { name: 'Save draft' }).click()
    const listing = sellerPage.locator('article').filter({ hasText: 'Copper reading lamp' })
    await listing.getByRole('button', { name: 'Publish listing' }).click()
    await listing.getByText('published', { exact: true }).waitFor()
    await nav(buyerPage, 'New request')
    await buyerPage.getByLabel('Item you’re looking for').fill('Copper reading lamp')
    await buyerPage.getByLabel('Maximum budget (RM)').fill('149')
    await buyerPage.getByRole('button', { name: 'Create request' }).click()
    await buyerPage.getByRole('heading', { name: 'Your requests' }).waitFor()
    await nav(buyerPage, 'Approvals')
    const approve = buyerPage.getByRole('button', { name: /Approve purchase for RM\s*129\.00/ })
    await approve.waitFor({ timeout: 45000 })
    await stop(buyer)
    await approve.click()
    await buyerPage.getByRole('button', { name: 'View meetup' }).click()
    const state = new DatabaseSync(filename, { readOnly: true })
    try {
      // Leave the worker down until the platform has recorded a failed delivery, then restart both.
      for (let n = 0; !state.prepare('SELECT id FROM buyer_dispatch WHERE attempts > 0').get(); n++) {
        assert.ok(n < 100, 'expected a durable pending delivery')
        await delay(100)
      }
      await stop(api)
      const restartedApi = start('platform', ['src/server.ts'], apiEnv)
      await ready(origin(apiPort) + '/healthz', restartedApi)
      const restartedBuyer = start('buyer-harness', ['dist/index.js'], buyerEnv)
      await ready(origin(buyerPort) + '/.well-known/agent-card.json', restartedBuyer)
      await buyerPage.getByRole('radio', { name: /KL Sentral/ }).check({ timeout: 45000 })
      await buyerPage.getByRole('button', { name: 'Confirm meetup' }).click()
      await nav(sellerPage, 'Inbox')
      await sellerPage.getByRole('button', { name: 'View meetup details' }).click()
      for (const page of [buyerPage, sellerPage]) {
        const link = page.getByRole('link', { name: /Download calendar file/ })
        await link.waitFor()
        const response = await page.request.get(new URL(await link.getAttribute('href'), origin(webPort)).href)
        assert.equal(response.status(), 200)
        assert.match(await response.text(), /BEGIN:VEVENT/)
      }
      for (const table of ['deals', 'meetups']) assert.equal(state.prepare('SELECT count(*) AS n FROM ' + table).get().n, 1)
      assert.equal(state.prepare('SELECT count(*) AS n FROM buyer_dispatch').get().n, 0)
    } finally { state.close() }
  } finally {
    await browser?.close()
    await Promise.all(children.map(stop))
    if (model.listening) await new Promise(resolve => model.close(resolve))
    for (const server of freePorts) if (server.listening) server.close()
    if (postgres) docker('rm', '-f', postgres)
    await rm(dir, { recursive: true, force: true })
  }
})
