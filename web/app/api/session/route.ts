import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { NextRequest, NextResponse } from 'next/server'
import { demoSellers } from '../../../lib/demo-sellers'
import { backendUrl, cookieName, sameOrigin, sessionCookie, tokenPattern } from '../../../lib/server'

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return NextResponse.json({ code: 'FORBIDDEN', message: 'Invalid request origin.' }, { status: 403 })
  const body = await request.json().catch(() => null)
  let token = body?.sessionToken
  if (body?.demoRole !== undefined) {
    if (process.env.NODE_ENV === 'production' || (body.demoRole !== 'buyer' && body.demoRole !== 'seller'))
      return NextResponse.json({ code: 'FORBIDDEN', message: 'Demo sign-in is unavailable.' }, { status: 403 })
    if (body.demoRole === 'seller' && typeof body.demoSeller === 'string') {
      token = (await demoSellers()).find(seller => seller.userId === body.demoSeller)?.sessionToken
      if (!token) return NextResponse.json({ code: 'DEMO_UNAVAILABLE', message: 'That demo seller is not seeded, or its session expired. Run the seeds again.' }, { status: 404 })
    } else try {
      const demo = JSON.parse(await readFile(path.join(process.cwd(), '..', 'platform', '.demo.json'), 'utf8'))
      token = demo?.[body.demoRole]?.sessionToken
    } catch {
      return NextResponse.json({ code: 'DEMO_UNAVAILABLE', message: 'Run the platform seed first (platform/.demo.json not found).' }, { status: 404 })
    }
  }
  if (typeof token !== 'string' || !tokenPattern.test(token)) return NextResponse.json({ code: 'INVALID_SESSION', message: 'Enter a valid session token.' }, { status: 400 })
  try {
    const response = await fetch(backendUrl('/v1/me'), { headers: { Authorization: `Session ${token}` }, redirect: 'manual', cache: 'no-store' })
    if (!response.ok) return NextResponse.json({ code: 'INVALID_SESSION', message: 'The session could not be validated.' }, { status: response.status >= 400 && response.status < 500 ? response.status : 502 })
    const identity = await response.json()
    const result = NextResponse.json(identity)
    result.cookies.set(sessionCookie(token, request))
    return result
  } catch {
    return NextResponse.json({ code: 'BACKEND_UNAVAILABLE', message: 'Could not reach the platform.' }, { status: 502 })
  }
}

export async function DELETE(request: NextRequest) {
  if (!sameOrigin(request)) return NextResponse.json({ code: 'FORBIDDEN', message: 'Invalid request origin.' }, { status: 403 })
  const result = NextResponse.json({ ok: true })
  result.cookies.set({ ...sessionCookie('', request), name: cookieName, maxAge: 0 })
  return result
}
