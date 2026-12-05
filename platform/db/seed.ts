import { randomBytes } from 'node:crypto'
import { rename, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const threeSellers = process.argv.includes('--three-sellers')
if (threeSellers && (!process.env.SQLITE_PATH || !process.env.DEMO_CREDENTIALS_PATH)) {
  throw new Error('Use separate SQLITE_PATH and DEMO_CREDENTIALS_PATH files for the three-seller demo.')
}
const { migrate } = await import('./migrate.ts')
const { demoAgentScopes } = await import('../src/auth.ts')
const { db, hash, tx } = await import('../src/shared.ts')

const seedId = (kind: number, index: number) => `${kind}0000000-0000-4000-8000-${String(index).padStart(12, '0')}`
const offers = threeSellers ? [
  { seller: 'Ampang Lamp Co.', title: 'Copper reading lamp – Ampang', description: 'Working desk lamp', asking: 14400, floor: 11500, condition: 'good', venue: 'KL Sentral main concourse' },
  { seller: 'Bangsar Lighting', title: 'Copper reading lamp – Bangsar', description: 'Working desk lamp', asking: 16200, floor: 13000, condition: 'good', venue: 'Bangsar LRT entrance' },
  { seller: 'Pudu Lamp Shop', title: 'Copper reading lamp – Pudu', description: 'Secondhand desk lamp', asking: 9000, floor: 8000, venue: 'Pudu LRT entrance' },
] : [
  { seller: 'Demo Seller', title: 'Standing lamp', description: 'Working adjustable standing lamp', asking: 14000, floor: 11500, condition: 'good', venue: 'KL Sentral main concourse' },
]

function credential(role: 'buyer' | 'seller', displayName: string, index: number) {
  return {
    role, userId: seedId(1, index), agentId: seedId(2, index), displayName,
    sessionToken: randomBytes(32).toString('base64url'),
    agentToken: randomBytes(32).toString('base64url'),
    agentScopes: demoAgentScopes[role],
  }
}
const buyer = credential('buyer', 'Demo Buyer', 1)
const sellers = offers.map(({ seller }, index) => ({
  ...credential('seller', seller, index + 2),
  listingId: seedId(3, index + 1),
  slotId: seedId(4, index + 1),
}))
const [{ listingId, slotId, ...seller }] = sellers
const demo = threeSellers ? { buyer, sellers } : { buyer, seller, listingId, slotId }
const destination = resolve(process.env.DEMO_CREDENTIALS_PATH ?? fileURLToPath(new URL('../.demo.json', import.meta.url)))
const staged = `${destination}.${randomBytes(8).toString('hex')}.tmp`

try {
  await migrate()
  await writeFile(staged, JSON.stringify(demo, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
  await tx(async client => {
    for (const account of [buyer, ...sellers]) {
      await client.query('INSERT INTO accounts (id, role, display_name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [account.userId, account.role, account.displayName])
      await client.query('INSERT INTO agents (id, user_id, name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [account.agentId, account.userId, `${account.displayName} Agent`])
      await client.query(`INSERT INTO credentials (token_hash, user_id, kind, scopes, expires_at)
        VALUES ($1, $2, 'user', '[]', strftime('%Y-%m-%dT%H:%M:%fZ','now','+1 day')), ($3, $2, 'agent', $4, strftime('%Y-%m-%dT%H:%M:%fZ','now','+1 day'))`,
      [hash(account.sessionToken), account.userId, hash(account.agentToken), JSON.stringify(account.agentScopes)])
    }
    for (const [index, { title, description, asking, floor, condition, venue }] of offers.entries()) {
      const { userId, listingId, slotId } = sellers[index]
      await client.query(`INSERT INTO listings
        (id, seller_id, title, description, category, location, attributes, asking_minor, floor_minor, status)
        VALUES ($1, $2, $3, $4, 'lighting', 'Kuala Lumpur', $5, $6, $7, 'published') ON CONFLICT DO NOTHING`,
      [listingId, userId, title, description, JSON.stringify({ condition }), asking, floor])
      await client.query(`INSERT INTO slots (id, seller_id, venue, starts_at, ends_at, time_zone)
        VALUES ($1, $2, $3, strftime('%Y-%m-%dT%H:00:00.000Z','now','+1 day'),
          strftime('%Y-%m-%dT%H:30:00.000Z','now','+1 day'), 'Asia/Kuala_Lumpur') ON CONFLICT DO NOTHING`,
      [slotId, userId, venue])
    }
  })
  await rename(staged, destination)
  console.log(`Demo credentials and seeded IDs are in ${process.env.DEMO_CREDENTIALS_PATH ?? 'platform/.demo.json'}. Credentials expire in 24 hours.`)
} finally {
  await rm(staged, { force: true })
  await db.end()
}
