import { NextRequest, NextResponse } from 'next/server'
import { backendUrl, cookieName, sameOrigin, tokenPattern } from '../../../../lib/server'

async function proxy(request: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params
  if (path[0] !== 'v1' || path.length < 2 || path.some(part => !part || part === '.' || part === '..' || /[\\/]/.test(part))) return NextResponse.json({ code: 'NOT_FOUND', message: 'Route not found.' }, { status: 404 })
  if (request.method !== 'GET' && !sameOrigin(request)) return NextResponse.json({ code: 'FORBIDDEN', message: 'Invalid request origin.' }, { status: 403 })
  const token = request.cookies.get(cookieName)?.value
  if (!token || !tokenPattern.test(token)) return NextResponse.json({ code: 'UNAUTHENTICATED', message: 'Sign in to continue.' }, { status: 401 })
  const headers = new Headers({ Authorization: `Session ${token}` })
  for (const name of ['content-type', 'idempotency-key']) {
    const value = request.headers.get(name)
    if (value) headers.set(name, value)
  }
  try {
    const target = backendUrl('/' + path.map(encodeURIComponent).join('/') + request.nextUrl.search)
    const response = await fetch(target, { method: request.method, headers, body: request.method === 'GET' ? undefined : await request.arrayBuffer(), redirect: 'manual', cache: 'no-store' })
    if (response.status >= 300 && response.status < 400) return NextResponse.json({ code: 'BAD_GATEWAY', message: 'Unexpected platform redirect.' }, { status: 502 })
    const resultHeaders = new Headers({ 'Cache-Control': 'no-store' })
    for (const name of ['content-type', 'content-disposition']) {
      const value = response.headers.get(name)
      if (value) resultHeaders.set(name, value)
    }
    return new NextResponse(response.body, { status: response.status, headers: resultHeaders })
  } catch {
    return NextResponse.json({ code: 'BACKEND_UNAVAILABLE', message: 'Could not reach the platform.' }, { status: 502 })
  }
}
export const GET = proxy
export const POST = proxy
export const PUT = proxy
export const PATCH = proxy
export const DELETE = proxy
