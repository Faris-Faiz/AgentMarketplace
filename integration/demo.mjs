import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { openWorkspace, startDemo } from './demo-stack.mjs'

const shutdown = new Promise(resolve => {
  process.on('SIGINT', resolve)
  process.on('SIGTERM', resolve)
  process.on('SIGHUP', resolve)
})
const stack = await startDemo({ threeSellers: true, live: process.argv.includes('--live') })
let browser
try {
  browser = await chromium.launch({
    channel: 'chrome', headless: false, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
  })
  const disconnected = once(browser, 'disconnected')
  for (const account of [...stack.sellers, stack.demo.buyer]) {
    await openWorkspace(browser, stack.webOrigin, account)
  }
  console.log('Demo ready at ' + stack.webOrigin + '. Create a buyer request for Copper reading lamp.')
  console.log('Use budget RM180, location Kuala Lumpur, and required attribute condition with value good.')
  console.log('The local voice callback fixture is at ' + stack.apiOrigin + '.')
  console.log('Close Chrome or press Ctrl+C to stop the isolated demo.')
  await Promise.race([shutdown, disconnected])
} finally {
  try { await browser?.close() } finally { await stack.cleanup() }
}
