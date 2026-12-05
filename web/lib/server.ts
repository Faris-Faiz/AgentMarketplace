import { NextRequest } from 'next/server'

export const cookieName = 'marketplace_web_session'
export const tokenPattern = /^[A-Za-z0-9_-]{43}$/

export function backendUrl(path: string) {
  const base = new URL(process.env.PLATFORM_ORIGIN || 'http://127.0.0.1:3001')
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.pathname !== '/' || base.search || base.hash) throw new Error('PLATFORM_ORIGIN must be an HTTP(S) origin')
  return new URL(path, base)
}

export function sameOrigin(request: NextRequest) {
  const origin = request.headers.get('origin')
  try {
    const url = new URL(origin || '')
    return url.host === request.headers.get('host') && url.protocol === request.nextUrl.protocol && request.headers.get('sec-fetch-site') !== 'cross-site'
  } catch { return false }
}

export function sessionCookie(token: string, request: NextRequest) {
  return { name: cookieName, value: token, httpOnly: true, sameSite: 'strict' as const, secure: request.nextUrl.protocol === 'https:', path: '/' }
}
