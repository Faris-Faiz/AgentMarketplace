// Fills the demo seller's catalogue with a custom-PC parts shop (GPUs, CPUs, RAM, storage and more).
// Run after `npm run db:seed`. Safe to repeat: it does nothing once the catalogue exists.
import { migrate } from './migrate.ts'
import { db, tx } from '../src/shared.ts'

import { parts } from './pc-parts-data.ts'
import type { Part } from './pc-parts-data.ts'

const sellerId = '10000000-0000-4000-8000-000000000002'

// Bundles for buyers who want a whole machine.
const drafts: Part[] = [
  ['BND-1080P', 'Starter 1080p gaming bundle (Ryzen 5 5600 + B550M + 16GB + RX 7600)', 'bundle', 2099, 1900, 3, 1, 'new', { brand: 'Mixed', target: '1080p gaming' }],
  ['BND-1440P', '1440p performance bundle (Ryzen 7 7700X + B650 + 32GB DDR5 + RTX 4070 Super)', 'bundle', 5299, 4850, 2, 1, 'new', { brand: 'Mixed', target: '1440p gaming' }],
]

try {
  await migrate()
  const { rowCount: hasSeller } = await db.query('SELECT 1 FROM accounts WHERE id = $1', [sellerId])
  if (!hasSeller) throw new Error('Run `npm run db:seed` first.')
  const { rowCount: exists } = await db.query("SELECT 1 FROM listings WHERE seller_id = $1 AND attributes LIKE '%GPU-4090%'", [sellerId])
  if (exists) {
    console.log('PC parts catalogue already seeded.')
  } else {
    await tx(async c => {
      const add = async ([sku, title, category, ask, floor, stock, reorder, condition, specs]: Part, status: 'published' | 'draft') => {
        if (floor > ask) throw new Error(`${sku}: floor above asking price`)
        await c.query(`INSERT INTO listings
          (seller_id, title, description, category, location, attributes, asking_minor, floor_minor, status)
          VALUES ($1, $2, $3, $4, 'Kuala Lumpur', $5, $6, $7, $8)`, [
          sellerId, title, `${title}. Condition: ${condition}.`, category,
          JSON.stringify({ sku, stock, reorderLevel: reorder, condition, ...specs }), ask * 100, floor * 100, status,
        ])
      }
      for (const part of parts) await add(part, 'published')
      for (const bundle of drafts) await add(bundle, 'draft')
    })
    console.log(`Seeded ${parts.length} published parts and ${drafts.length} draft bundles.`)
  }
} finally {
  await db.end()
}
