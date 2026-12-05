import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const directory = mkdtempSync(join(tmpdir(), 'marketplace-test-'))
process.env.SQLITE_PATH = join(directory, 'test.sqlite')
const { db } = await import('../src/shared.ts')
process.once('exit', () => {
  db.end()
  rmSync(directory, { recursive: true, force: true })
})
const { migrate } = await import('./migrate.ts')
await migrate()
