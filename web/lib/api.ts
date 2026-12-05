export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message)
    this.name = 'ApiError'
  }
}

export function apiUrl(path: string): string {
  if (!path.startsWith('/v1/') || path.startsWith('//') || path.includes('#')) throw new Error('Expected a /v1/ path')
  const url = new URL(path, 'http://localhost')
  if (url.origin !== 'http://localhost' || !url.pathname.startsWith('/v1/')) throw new Error('Expected a /v1/ path')
  return `/api/proxy${url.pathname}${url.search}`
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  const response = await fetch(apiUrl(path), { ...init, headers })
  if (!response.ok) {
    const error = await response.json().catch(() => ({}))
    throw new ApiError(response.status, error.code || 'REQUEST_FAILED', error.message || 'Request failed.')
  }
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}
