import { spawn } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { createInterface } from 'node:readline'
import type { DbClient } from '../src/shared.ts'

// Keep the v1 export explicit and in foreign-key order.
const tables = [
  ['accounts', 'id role display_name'],
  ['agents', 'id user_id name'],
  ['credentials', 'token_hash user_id kind scopes expires_at'],
  ['listings', 'id seller_id title description category location attributes asking_minor floor_minor status revision'],
  ['buyer_requests', 'id buyer_id query budget_minor location attributes'],
  ['slots', 'id seller_id venue starts_at ends_at time_zone'],
  ['idempotency_records', 'user_id actor_kind key fingerprint status content_type body'],
  ['negotiations', 'id buyer_request_id listing_id buyer_id seller_id status revision close_reason'],
  ['offers', 'id negotiation_id revision kind amount_minor currency listing_revision item_title conditions expires_at'],
  ['approvals', 'id offer_id listing_id status decided_at decision_source'],
  ['deals', 'id buyer_id seller_id listing_id offer_id approval_id'],
  ['meetup_options', 'deal_id slot_id venue time_zone starts_at ends_at expires_at'],
  ['meetups', 'id deal_id slot_id venue time_zone starts_at ends_at status booking_version cancel_reason updated_at'],
  ['meetup_calendar_outbox', 'meetup_id user_id booking_version event_id action created_at'],
  ['notifications', 'id user_id meetup_id kind created_at read_at'],
].map(([table, columns]) => ({ table, columns: columns.split(' ') }))

const timestamps = new Set(['starts_at', 'ends_at', 'expires_at', 'decided_at', 'updated_at', 'created_at', 'read_at'])
const timestampPattern = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?\+00:00$/

class ImportError extends Error {}

function count(client: DbClient, table: string): string {
  return client.query<{ count: string }>(`SELECT CAST(count(*) AS TEXT) AS count FROM ${table}`).rows[0].count
}

function exportSql(): string {
  const statements = ['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;', "SET LOCAL TIME ZONE 'UTC';"]
  for (const { table, columns } of tables) {
    // Cast nested JSON to text to keep numbers inside it out of JavaScript's JSON parser.
    const fields = columns.map(column => {
      if (column === 'attributes') return 'attributes::text'
      if (column === 'scopes') return 'array_to_json(scopes)::text'
      return column
    })
    statements.push(`SELECT '${table}:' || count(*) FROM ${table};`)
    // Hex keeps each row on one line without COPY's text escaping.
    statements.push(`COPY (SELECT encode(convert_to(json_build_array(${fields.join(', ')})::text, 'UTF8'), 'hex') FROM ${table}) TO STDOUT;`)
  }
  return [...statements, 'COMMIT;'].join('\n')
}

function insertRow(client: DbClient, sql: string, columns: string[], line: string): void {
  const bytes = Buffer.from(line, 'hex')
  if (bytes.length * 2 !== line.length) throw new Error('Invalid export encoding')
  const row: unknown = JSON.parse(bytes.toString('utf8'))
  if (!Array.isArray(row) || row.length !== columns.length) throw new Error('Invalid export row')
  client.query(sql, row.map((value: unknown, index) => {
    if (value === null) return value
    if (typeof value === 'string') {
      if (!timestamps.has(columns[index])) return value
      const match = timestampPattern.exec(value)
      if (!match) throw new Error('Timestamp outside the SQLite UTC format')
      return `${match[1]}.${(match[2] ?? '').slice(0, 3).padEnd(3, '0')}Z`
    }
    if (typeof value === 'number' && Number.isSafeInteger(value)) return value
    throw new Error('Invalid export value')
  }))
}

async function copy(client: DbClient): Promise<string[]> {
  // Server diagnostics can contain data or connection details. Report fixed errors instead.
  const psql = spawn('psql', ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-f', '-'], {
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  const result = new Promise<string | undefined>(resolve => {
    psql.once('error', (error: NodeJS.ErrnoException) => resolve(error.code === 'ENOENT'
      ? 'Install psql and make it available on PATH.'
      : 'Could not start psql.'))
    psql.once('close', status => resolve(status === 0 ? undefined
      : 'PostgreSQL export failed. Check the libpq connection settings and v1 source schema.'))
  })
  psql.stdin.once('error', () => psql.kill())
  const reader = createInterface({ input: psql.stdout, crlfDelay: Infinity })
  const lines = reader[Symbol.asyncIterator]()
  psql.stdin.end(exportSql())

  async function nextLine(): Promise<string> {
    const next = await lines.next()
    if (next.done) throw new ImportError(await result ?? 'PostgreSQL export ended unexpectedly.')
    return next.value
  }

  try {
    const summary = []
    for (const { table, columns } of tables) {
      const header = await nextLine()
      const prefix = `${table}:`
      const expected = header.slice(prefix.length)
      if (!header.startsWith(prefix) || !/^\d+$/.test(expected)) {
        throw new ImportError(`Invalid PostgreSQL export header for ${table}.`)
      }
      const placeholders = columns.map((_, index) => `$${index + 1}`).join(', ')
      const sql = `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`
      for (let remaining = BigInt(expected); remaining > 0n; remaining--) {
        const line = await nextLine()
        try {
          insertRow(client, sql, columns, line)
        } catch {
          throw new ImportError(`Could not import a row into ${table}. Check the source data and destination schema.`)
        }
      }
      if (count(client, table) !== expected) throw new ImportError(`Row count mismatch in ${table}.`)
      summary.push(`${table}=${expected}`)
    }
    if (!(await lines.next()).done) throw new ImportError('PostgreSQL export returned unexpected data.')
    const error = await result
    if (error) throw new ImportError(error)
    return summary
  } finally {
    reader.close()
    if (psql.exitCode === null) psql.kill()
    await result
  }
}

async function run(): Promise<string[]> {
  const destination = process.env.SQLITE_PATH || new URL('../data/marketplace.sqlite', import.meta.url)
  if (!statSync(destination, { throwIfNoEntry: false })?.isFile()) {
    throw new ImportError('Migrate the SQLite destination before importing.')
  }
  const { db, tx } = await import('../src/shared.ts')
  try {
    return await tx(async client => {
      try {
        if (!client.query('SELECT filename FROM schema_migrations LIMIT 1').rows.length) throw new Error()
        for (const { table, columns } of tables) client.query(`SELECT ${columns.join(', ')} FROM ${table} LIMIT 0`)
      } catch {
        throw new ImportError('Migrate the SQLite destination before importing.')
      }
      for (const { table } of tables) {
        if (client.query(`SELECT 1 FROM ${table} LIMIT 1`).rows.length) {
          throw new ImportError(`The SQLite destination is nonempty (${table}). Use an empty migrated database.`)
        }
      }
      const imported = await copy(client)
      // The destination was migrated while empty. Reconcile the v1 rows imported above.
      for (const file of ['004_reconcile_fulfilled_requests.sql', '005_demo_slot_scope.sql']) {
        client.exec(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'))
      }
      if (client.query('PRAGMA foreign_key_check').rows.length) throw new ImportError('SQLite foreign key check failed.')
      const integrity = client.query<{ integrity_check: string }>('PRAGMA integrity_check').rows
      if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok') {
        throw new ImportError('SQLite integrity check failed.')
      }
      return imported
    })
  } finally {
    await db.end()
  }
}

try {
  const summary = await run()
  console.log(`Imported PostgreSQL v1 data (${summary.join(', ')}).`)
} catch (error) {
  console.error(error instanceof ImportError ? error.message : 'Import failed. Check the SQLite destination path and permissions.')
  process.exitCode = 1
}
