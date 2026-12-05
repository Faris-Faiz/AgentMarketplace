import { readdir, readFile } from 'node:fs/promises'
import { db, tx } from '../src/shared.ts'

const directory = new URL('../migrations/', import.meta.url)

try {
  const files = (await readdir(directory)).filter(file => /^\d+.*\.sql$/.test(file)).sort()
  await tx(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('marketplace-migrations'))")
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      filename text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`)
    const applied = await client.query<{ filename: string }>('SELECT filename FROM schema_migrations')
    const seen = new Set(applied.rows.map(row => row.filename))
    for (const file of files) {
      if (seen.has(file)) continue
      await client.query(await readFile(new URL(file, directory), 'utf8'))
      await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file])
      console.log(`Applied ${file}`)
    }
  })
} finally {
  await db.end()
}
