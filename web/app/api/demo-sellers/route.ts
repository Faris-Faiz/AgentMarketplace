import { NextResponse } from 'next/server'
import { demoSellers } from '../../../lib/demo-sellers'

// Demo only: the sellers a presenter can switch between. Never includes tokens.
export async function GET() {
  if (process.env.NODE_ENV === 'production') return NextResponse.json({ items: [] })
  const sellers = await demoSellers()
  return NextResponse.json({ items: sellers.map(({ userId, name, persona }) => ({ userId, name, persona })) })
}
