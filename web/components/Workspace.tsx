'use client'

import { useCallback, useEffect, useState } from 'react'
import { api, ApiError } from '../lib/api'
import { BuyerWorkspace } from './BuyerWorkspace'
import { SellerWorkspace } from './SellerWorkspace'

type Identity = {
  userId: string
  displayName: string
  role: 'buyer' | 'seller'
}
const sections = {
  buyer: [
    ['overview', 'Overview', '⌂'],
    ['requests', 'My requests', '◫'],
    ['new-request', 'New request', '＋'],
    ['approvals', 'Approvals', '✓'],
    ['meetups', 'Meetups', '◷'],
  ],
  seller: [
    ['overview', 'Overview', '⌂'],
    ['listings', 'My listings', '◫'],
    ['new-listing', 'New listing', '＋'],
    ['slots', 'Availability', '◷'],
    ['meetups', 'Meetups', '◎'],
    ['inbox', 'Inbox', '✉'],
  ],
} as const

function currentSection() {
  return (
    new URLSearchParams(window.location.search).get('section') || 'overview'
  )
}

export function Workspace() {
  const [identity, setIdentity] = useState<Identity | null>(null)
  const [loading, setLoading] = useState(true)
  const [section, setSection] = useState('overview')
  const [token, setToken] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setSection(currentSection())
    const onPop = () => setSection(currentSection())
    window.addEventListener('popstate', onPop)
    api<Identity>('/v1/me')
      .then(setIdentity)
      .catch((err) => {
        if (!(err instanceof ApiError && err.status === 401))
          setError(err.message || 'Could not reach the platform.')
      })
      .finally(() => setLoading(false))
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const navigate = useCallback((next: string) => {
    const url = new URL(window.location.href)
    if (next === 'overview') url.searchParams.delete('section')
    else url.searchParams.set('section', next)
    if (next !== 'approvals') url.searchParams.delete('approvalId')
    window.history.pushState(null, '', url)
    setSection(next)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }, [])

  async function login(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionToken: token.trim() }),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.message || 'Sign in failed.')
      setToken('')
      setIdentity(body)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in failed.')
    } finally {
      setBusy(false)
    }
  }
  async function logout() {
    try {
      const response = await fetch('/api/session', { method: 'DELETE' })
      if (!response.ok) throw new Error('Could not sign out.')
      setIdentity(null)
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not sign out.')
    }
  }

  if (loading)
    return (
      <main className="session-wrap">
        <p className="muted">Opening your workspace…</p>
      </main>
    )
  if (!identity)
    return (
      <main className="session-wrap">
        <section className="session-card">
          <div className="brand-mark">✦</div>
          <p className="eyebrow">ORBIT MARKET</p>
          <h1>Welcome aboard.</h1>
          <p className="muted">
            Sign in to manage requests, listings, and meetups.
          </p>
          <form onSubmit={login}>
            <label className="field">
              Demo session token
              <input
                type="password"
                autoComplete="off"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                placeholder="Paste your session token"
                required
              />
            </label>
            <p className="hint">
              Use the buyer or seller sessionToken from{' '}
              <code>platform/.demo.json</code>.
            </p>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <button className="button" disabled={busy}>
              {busy ? 'Checking…' : 'Enter workspace'}{' '}
              <span aria-hidden="true">→</span>
            </button>
          </form>
        </section>
      </main>
    )

  const links = sections[identity.role]
  const active = links.some(([id]) => id === section) ? section : 'overview'
  const primary = identity.role === 'buyer' ? 'new-request' : 'new-listing'
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">✦</span>
          <span>
            Orbit<span className="brand-light"> Market</span>
          </span>
        </div>
        <p className="nav-label">YOUR WORKSPACE</p>
        <nav aria-label="Workspace">
          <ul>
            {links.map(([id, label, icon]) => (
              <li key={id}>
                <button
                  className={`nav-link ${active === id ? 'active' : ''}`}
                  aria-current={active === id ? 'page' : undefined}
                  onClick={() => navigate(id)}
                >
                  <span className="nav-icon" aria-hidden="true">
                    {icon}
                  </span>
                  {label}
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <div className="sidebar-bottom">
          <div className="profile-avatar">
            {identity.displayName.charAt(0).toUpperCase()}
          </div>
          <div className="profile-text">
            <strong>{identity.displayName}</strong>
            <span>{identity.role} workspace</span>
          </div>
          <button className="signout" onClick={logout}>
            Sign out
          </button>
        </div>
      </aside>
      <main className="main">
        <div className="main-inner">
          {active === 'overview' && (
            <section className="hero">
              <div className="hero-copy">
                <h1>
                  Welcome aboard,
                  <br />
                  {identity.displayName}.
                </h1>
                <p>
                  {identity.role === 'buyer'
                    ? 'Create requests, review offers, and arrange meetups.'
                    : 'Manage listings, availability, and meetups.'}
                </p>
                <button
                  className="button hero-button"
                  onClick={() => navigate(primary)}
                >
                  <span aria-hidden="true">＋</span>{' '}
                  {identity.role === 'buyer' ? 'New request' : 'New listing'}
                </button>
              </div>
              <img src="/space-crew.svg" alt="" className="hero-art" />
            </section>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div
            className={
              active === 'overview'
                ? 'workspace-content overview-content'
                : 'workspace-content'
            }
          >
            {identity.role === 'buyer' ? (
              <BuyerWorkspace section={active} onNavigate={navigate} />
            ) : (
              <SellerWorkspace section={active} onNavigate={navigate} />
            )}
          </div>
        </div>
      </main>
    </div>
  )
}
