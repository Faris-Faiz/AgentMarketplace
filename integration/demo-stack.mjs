import { spawn, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const origin = port => 'http://127.0.0.1:' + port
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

async function listen(server) {
  await once(server.listen(0, '127.0.0.1'), 'listening')
  return server.address().port
}

async function close(server) {
  if (server.listening) await new Promise(resolve => server.close(resolve))
}

async function ready(url, child) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (child.exitCode !== null || child.signalCode) throw new Error('Service exited while starting ' + url)
    try { if ((await fetch(url, { signal: AbortSignal.timeout(500) })).ok) return } catch {}
    await delay(200)
  }
  throw new Error('Service did not start at ' + url)
}

export async function stop(child) {
  if (child.exitCode !== null || child.signalCode) return
  const exited = once(child, 'exit')
  child.kill('SIGTERM')
  const timeout = setTimeout(() => child.kill('SIGKILL'), 6000)
  try { await exited } finally { clearTimeout(timeout) }
}

function fixtureModel() {
  return createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/responses') { res.writeHead(404).end(); return }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    let name
    try { name = JSON.parse(Buffer.concat(chunks).toString()).text?.format?.name }
    catch { res.writeHead(400).end(); return }
    const verdict = ['buyer_threat_screen', 'buyer_intent_verdict'].includes(name)
      ? { result: 'safe' } : name === 'seller_intent' ? { verdict: 'allow' } : null
    if (!verdict) { res.writeHead(400).end(); return }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ id: 'resp_fixture', object: 'response', status: 'completed', output: [{
      type: 'message', role: 'assistant', status: 'completed', id: 'msg_fixture',
      content: [{ type: 'output_text', text: JSON.stringify(verdict), annotations: [] }],
    }] }))
  })
}

export async function startDemo({ threeSellers = false, live = false } = {}) {
  const { OPENAI_API_KEY, OPENAI_BASE_URL, OPENAI_MODEL, PATH, HOME, TMPDIR } = process.env
  if (live && !OPENAI_API_KEY) throw new Error('Set OPENAI_API_KEY before using --live.')
  const childEnv = { PATH, HOME, TMPDIR }
  const dir = await mkdtemp(join(tmpdir(), 'market-browser-'))
  const children = []
  const ports = []
  const model = live ? null : fixtureModel()
  let postgres

  async function start(pkg, args, env, health) {
    const child = spawn(process.execPath, args, { cwd: join(root, pkg), env: { ...childEnv, ...env }, stdio: 'ignore' })
    children.push(child)
    await ready(health, child)
    return child
  }

  async function cleanup() {
    try {
      await Promise.all(children.map(stop))
      await Promise.all(ports.map(close))
      if (model) await close(model)
      if (postgres) docker('rm', '-f', postgres)
    } finally { await rm(dir, { recursive: true, force: true }) }
  }

  try {
    const filename = join(dir, 'platform.sqlite')
    const credentials = join(dir, '.demo.json')
    execFileSync(process.execPath, ['db/seed.ts', ...(threeSellers ? ['--three-sellers'] : [])], {
      cwd: join(root, 'platform'), env: { ...childEnv, SQLITE_PATH: filename, DEMO_CREDENTIALS_PATH: credentials },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const demo = JSON.parse(await readFile(credentials, 'utf8'))
    const sellers = demo.sellers ?? [{ ...demo.seller, listingId: demo.listingId, slotId: demo.slotId }]
    for (let n = 0; n < 3 + sellers.length; n++) ports.push(createServer())
    const [apiPort, buyerPort, webPort, ...sellerPorts] = await Promise.all(ports.map(listen))
    const modelEnv = model
      ? { OPENAI_BASE_URL: origin(await listen(model)) + '/v1', OPENAI_API_KEY: 'offline-test' }
      : { OPENAI_API_KEY, OPENAI_BASE_URL, OPENAI_MODEL }
    const password = randomUUID(), dispatchToken = randomUUID()
    postgres = execFileSync('docker', ['run', '--rm', '-d', '-p', '127.0.0.1::5432', '-e', 'POSTGRES_PASSWORD',
      'postgres:17-alpine'], { encoding: 'utf8', env: { ...process.env, POSTGRES_PASSWORD: password } }).trim()
    const pgPort = docker('port', postgres, '5432/tcp').split(':').at(-1)
    for (let n = 0; ; n++) {
      try { docker('exec', postgres, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'); break }
      catch (error) { if (n >= 100) throw error; await delay(200) }
    }
    await Promise.all(ports.map(close))

    const apiOrigin = origin(apiPort), webOrigin = origin(webPort), buyerOrigin = origin(buyerPort)
    const apiEnv = { PLATFORM_PORT: String(apiPort), PORT: String(apiPort), HOST: '127.0.0.1', SQLITE_PATH: filename,
      BUYER_WORKER_ORIGIN: buyerOrigin, BUYER_USER_ID: demo.buyer.userId, DISPATCHER_TOKEN: dispatchToken }
    const apiScript = threeSellers ? 'fixtures/voice-review.ts' : 'src/server.ts'
    const startApi = () => start('platform', [apiScript], apiEnv, apiOrigin + '/healthz')
    const api = await startApi()
    const agentCard = '/.well-known/agent-card.json'
    const sellerPeers = await Promise.all(sellers.map(async (seller, index) => {
      const port = sellerPorts[index]
      const endpoint = origin(port)
      const token = randomUUID()
      await start('seller-agent', ['start-platform.ts'], {
        ...modelEnv, SELLER_PORT: String(port), PLATFORM_ORIGIN: apiOrigin, SELLER_PLATFORM_TOKEN: seller.agentToken,
        SELLER_AGENT_ID: seller.agentId, BUYER_USER_ID: demo.buyer.userId, BUYER_PEER_TOKEN: token,
        SELLER_DB_PATH: join(dir, seller.agentId + '.sqlite'),
      }, endpoint + agentCard)
      return [seller.agentId, { endpoint: endpoint + '/a2a', token }]
    }))
    const buyerEnv = { ...modelEnv, BUYER_PORT: String(buyerPort), PLATFORM_ORIGIN: apiOrigin,
      BUYER_PLATFORM_TOKEN: demo.buyer.agentToken, DISPATCHER_TOKEN: dispatchToken, BUYER_ORIGIN: buyerOrigin,
      SELLER_PEERS: JSON.stringify(Object.fromEntries(sellerPeers)),
      DATABASE_URL: 'postgresql://postgres:' + password + '@127.0.0.1:' + pgPort + '/postgres' }
    const startBuyer = () => start('buyer-harness', ['dist/index.js'], buyerEnv, buyerOrigin + agentCard)
    const buyer = await startBuyer()
    await start('web', ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(webPort)],
      { PLATFORM_ORIGIN: apiOrigin }, webOrigin)
    return { dir, filename, demo, sellers, api, buyer, apiOrigin, webOrigin, startApi, startBuyer, cleanup }
  } catch (error) {
    await cleanup()
    throw error
  }
}

export async function openWorkspace(browser, webOrigin, account) {
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.goto(webOrigin)
  await page.getByLabel('Demo session token').fill(account.sessionToken)
  await page.getByRole('button', { name: 'Enter workspace' }).click()
  await page.getByRole('navigation').waitFor()
  return page
}
