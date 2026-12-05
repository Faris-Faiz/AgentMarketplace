import { buildApp } from './app.ts'
import { migrate } from '../db/migrate.ts'
import { db } from './shared.ts'

await migrate()
const app = await buildApp({ logger: true })

async function shutdown() {
  await app.close()
  await db.end()
}

process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)

try {
  await app.listen({ port: Number(process.env.PORT ?? 3001), host: process.env.HOST ?? '127.0.0.1' })
} catch (error) {
  await shutdown()
  throw error
}
