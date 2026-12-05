import type { FastifyRequest } from 'fastify'
import { actors, db, fail, hash } from './shared.ts'
import type { Actor } from './shared.ts'

export const demoAgentScopes = {
  buyer: ['listings:read', 'buyer-requests:read', 'negotiations:read', 'negotiations:write', 'approvals:read', 'deals:read', 'meetups:read'],
  seller: ['listings:read', 'negotiations:read', 'negotiations:write', 'deals:read', 'meetups:read', 'meetup-options:write', 'meetup-slots:read'],
}

export async function authenticate(request: FastifyRequest) {
  const route = request.routeOptions.url
  if (!route?.startsWith('/v1/')) return

  const authorization = request.headers.authorization
  const header = /^(Session|Bearer) ([A-Za-z0-9_-]{43})$/i.exec(authorization ?? '')
  const cookie = request.headers.cookie?.split(';').map(value => value.trim())
    .find(value => value.startsWith('marketplace_session='))?.slice('marketplace_session='.length)
  const token = authorization === undefined ? cookie : header?.[2]
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    fail(401, 'UNAUTHENTICATED', 'A valid credential is required.')
  }

  const kind = header?.[1]?.toLowerCase() === 'bearer' ? 'agent' : 'user'
  const { rows: [credential] } = await db.query<{
    user_id: string; role: Actor['role']; scopes: string
  }>(`SELECT c.user_id, c.scopes, a.role
      FROM credentials c JOIN accounts a ON a.id = c.user_id
      WHERE c.token_hash = $1 AND c.kind = $2 AND c.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')`, [hash(token), kind])
  if (!credential) fail(401, 'UNAUTHENTICATED', 'A valid credential is required.')

  if (kind === 'agent') {
    const read = request.method === 'GET' || request.method === 'HEAD'
    let group = route.split('/')[2]
    if (!read && route.endsWith('/comparison')) group = 'negotiations'
    if (read && route.endsWith('/meetup-slots')) group = 'meetup-slots'
    if (!read && route.endsWith('/meetup-options')) group = 'meetup-options'
    const scope = `${group}:${read ? 'read' : 'write'}`
    const scopes: unknown = JSON.parse(credential.scopes)
    if (!Array.isArray(scopes) || !scopes.includes(scope)) {
      fail(403, 'INSUFFICIENT_SCOPE', 'This agent is not scoped for this operation.')
    }
  }

  actors.set(request, { userId: credential.user_id, role: credential.role, kind })
}
