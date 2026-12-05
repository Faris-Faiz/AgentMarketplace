import { readdirSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { db, tx } from '../src/shared.ts'

const directory = new URL('../migrations/', import.meta.url)

export async function migrate() {
  const files = readdirSync(directory).filter(file => /^\d+.*\.sql$/.test(file)).sort()
  return tx(client => {
    client.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
      filename text PRIMARY KEY,
      applied_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    ) STRICT`)
    const applied = client.query<{ filename: string }>('SELECT filename FROM schema_migrations')
    const seen = new Set(applied.rows.map(row => row.filename))
    const pending = files.filter(file => !seen.has(file))
    for (const file of pending) {
      client.exec(readFileSync(new URL(file, directory), 'utf8'))
      client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file])
    }
    return pending
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    for (const file of await migrate()) console.log(`Applied ${file}`)
  } finally {
    db.end()
  }
}
