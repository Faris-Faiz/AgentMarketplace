import { NextRequest, NextResponse } from 'next/server'
import { backendUrl, cookieName, sameOrigin, sessionCookie, tokenPattern } from '../../../lib/server'

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return NextResponse.json({ code: 'FORBIDDEN', message: 'Invalid request origin.' }, { status: 403 })
  const body = await request.json().catch(() => null)
  const token = body?.sessionToken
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
