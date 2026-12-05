import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { parseEnv } from 'node:util'

// Load only the settings the web app needs (Next's own, plus the model
// credential used by the buyer chat route); don't pass worker tokens or
// env-file flags to the Node processes that Next forks.
try {
  const local = parseEnv(readFileSync(new URL('../.env', import.meta.url), 'utf8'))
  for (const key of ['PORT', 'PLATFORM_ORIGIN', 'OPENAI_API_KEY', 'OPENAI_MODEL']) {
    if (local[key] !== undefined) process.env[key] ??= local[key]
  }
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}

const require = createRequire(import.meta.url)
process.argv[1] = require.resolve('next/dist/bin/next')
require(process.argv[1])
