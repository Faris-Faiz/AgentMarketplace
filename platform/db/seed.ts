import { randomBytes } from 'node:crypto'
import { rename, rm, writeFile } from 'node:fs/promises'
import { migrate } from './migrate.ts'
import { demoAgentScopes } from '../src/auth.ts'
import { db, hash, tx } from '../src/shared.ts'

const accounts = [
  { role: 'buyer', userId: '10000000-0000-4000-8000-000000000001', agentId: '20000000-0000-4000-8000-000000000001', displayName: 'Demo Buyer' },
  { role: 'seller', userId: '10000000-0000-4000-8000-000000000002', agentId: '20000000-0000-4000-8000-000000000002', displayName: 'Demo Seller' },
] as const
const listingId = '30000000-0000-4000-8000-000000000001'
const slotId = '40000000-0000-4000-8000-000000000001'
const credentials = accounts.map(account => ({
  ...account,
  sessionToken: randomBytes(32).toString('base64url'),
  agentToken: randomBytes(32).toString('base64url'),
  agentScopes: demoAgentScopes[account.role],
}))

const destination = new URL('../.demo.json', import.meta.url)
const staged = new URL(`../.demo.json.${randomBytes(8).toString('hex')}.tmp`, import.meta.url)

try {
  await migrate()
  const demo = { buyer: credentials[0], seller: credentials[1], listingId, slotId }
  await writeFile(staged, JSON.stringify(demo, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
  await tx(async client => {
    for (const account of credentials) {
      await client.query('INSERT INTO accounts (id, role, display_name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [account.userId, account.role, account.displayName])
      await client.query('INSERT INTO agents (id, user_id, name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [account.agentId, account.userId, `${account.displayName} Agent`])
      await client.query(`INSERT INTO credentials (token_hash, user_id, kind, scopes, expires_at)
        VALUES ($1, $2, 'user', '[]', strftime('%Y-%m-%dT%H:%M:%fZ','now','+1 day')), ($3, $2, 'agent', $4, strftime('%Y-%m-%dT%H:%M:%fZ','now','+1 day'))`,
      [hash(account.sessionToken), account.userId, hash(account.agentToken), JSON.stringify(account.agentScopes)])
    }
    const sellerId = credentials[1].userId
    await client.query(`INSERT INTO listings
      (id, seller_id, title, description, category, location, attributes, asking_minor, floor_minor, status)
      VALUES ($1, $2, 'Standing lamp', 'Working adjustable standing lamp', 'lighting', 'Kuala Lumpur',
        '{"condition":"good"}', 14000, 11500, 'published') ON CONFLICT DO NOTHING`, [listingId, sellerId])
    await client.query(`INSERT INTO slots (id, seller_id, venue, starts_at, ends_at, time_zone)
      VALUES ($1, $2, 'KL Sentral main concourse', strftime('%Y-%m-%dT%H:00:00.000Z','now','+1 day'),
        strftime('%Y-%m-%dT%H:30:00.000Z','now','+1 day'), 'Asia/Kuala_Lumpur') ON CONFLICT DO NOTHING`,
    [slotId, sellerId])
  })
  await rename(staged, destination)
  console.log('Demo credentials and seeded IDs are in platform/.demo.json. Credentials expire in 24 hours.')
} finally {
  await rm(staged, { force: true })
  await db.end()
}
