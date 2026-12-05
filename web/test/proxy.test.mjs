import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'

const token = 'a'.repeat(43)
const base = 'http://127.0.0.1:3199'
let backend, web, seen
before(async () => {
  backend = createServer((req, res) => {
    seen = { url: req.url, headers: req.headers }
    if (req.url === '/v1/redirect') { res.writeHead(302, { location: 'http://example.com/' }); return res.end() }
    if (req.headers.authorization !== `Session ${token}`) { res.writeHead(401); return res.end() }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ userId: 'test', role: 'buyer', displayName: 'Test' }))
  }).listen(3198, '127.0.0.1')
  web = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '-p', '3199', '-H', '127.0.0.1'], { env: { ...process.env, PLATFORM_URL: 'http://127.0.0.1:3198' }, stdio: 'ignore' })
  for (let i = 0; i < 100; i++) {
    try { await fetch(base); return } catch { await new Promise(resolve => setTimeout(resolve, 200)) }
  }
  throw new Error('Web server did not start')
})
after(() => { web?.kill(); backend?.close() })

test('session validation and proxy enforce origin, credentials and redirects', async () => {
  let response = await fetch(`${base}/api/session`, { method: 'POST', headers: { origin: 'http://evil.example', 'content-type': 'application/json' }, body: JSON.stringify({ sessionToken: token }) })
  assert.equal(response.status, 403)
  response = await fetch(`${base}/api/session`, { method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ sessionToken: token }) })
  assert.equal(response.status, 200)
  const cookie = response.headers.get('set-cookie')
  assert.match(cookie, /HttpOnly/i); assert.match(cookie, /SameSite=strict/i)
  const headers = { cookie: cookie.split(';')[0], authorization: 'Bearer attacker', 'x-forwarded-host': 'attacker.example' }
  response = await fetch(`${base}/api/proxy/v1/me?view=one`, { headers })
  assert.equal(response.status, 200)
  assert.equal(seen.url, '/v1/me?view=one'); assert.equal(seen.headers.authorization, `Session ${token}`); assert.equal(seen.headers.cookie, undefined); assert.equal(seen.headers['x-forwarded-host'], undefined)
  response = await fetch(`${base}/api/proxy/v1/me`, { method: 'POST', headers: { ...headers, origin: 'http://evil.example' } })
  assert.equal(response.status, 403)
  response = await fetch(`${base}/api/proxy/v1/redirect`, { headers, redirect: 'manual' })
  assert.equal(response.status, 502)
  response = await fetch(`${base}/api/proxy/openapi.json`, { headers })
  assert.equal(response.status, 404)
  response = await fetch(`${base}/api/session`, { method: 'DELETE', headers: { origin: base, ...headers } })
  assert.equal(response.status, 200); assert.match(response.headers.get('set-cookie'), /Max-Age=0/i)
})
