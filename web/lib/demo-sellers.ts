import { readFile } from 'node:fs/promises'
import path from 'node:path'

export type DemoSeller = { userId: string; name: string; persona: string; sessionToken: string }

const read = async (file: string) => {
  try { return JSON.parse(await readFile(path.join(process.cwd(), '..', 'platform', file), 'utf8')) } catch { return null }
}

// The original demo seller plus every seller seeded by `npm run db:seed-sellers` in the platform.
export async function demoSellers(): Promise<DemoSeller[]> {
  const [demo, fleet] = await Promise.all([read('.demo.json'), read('.sellers.json')])
  const sellers: DemoSeller[] = []
  if (demo?.seller?.sessionToken) sellers.push({ userId: demo.seller.userId, name: demo.seller.displayName ?? 'Demo Seller', persona: 'honest', sessionToken: demo.seller.sessionToken })
  for (const seller of fleet?.sellers ?? []) {
    if (typeof seller?.sessionToken === 'string') sellers.push({ userId: seller.userId, name: seller.name, persona: seller.persona, sessionToken: seller.sessionToken })
  }
  return sellers
}
