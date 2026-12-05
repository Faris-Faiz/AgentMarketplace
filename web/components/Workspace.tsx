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
    ['overview', 'Chat', '✎'],
    ['pod', 'Agent pod', '◉'],
    ['requests', 'Requests', '◫'],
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

function Brand() {
  return (
    <div className="brand">
      <span className="brand-mark" aria-hidden="true" />
      Orbit Market
    </div>
  )
}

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
    window.scrollTo({ top: 0, behavior: 'instant' })
  }, [])

  async function login(event: React.FormEvent) {
    event.preventDefault()
    await signIn({ sessionToken: token.trim() })
  }
  async function signIn(credentials: { sessionToken: string } | { demoRole: 'buyer' | 'seller' }) {
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(credentials),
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
      <div className="entry">
        <header className="masthead">
          <Brand />
          <a href="#trade-guide">How it works</a>
        </header>
        <main className="entry-grid">
          <section className="entry-copy">
            <h1>Agents negotiate.<br />You decide.</h1>
            <p className="intro">Give your agent a buying brief or list something for sale. Review the final terms before a purchase goes ahead.</p>
            <form className="session-form" onSubmit={login}>
              <h2>Workspace sign-in</h2>
              <div className="role-buttons">
                <button type="button" className="button" disabled={busy} onClick={() => signIn({ demoRole: 'buyer' })}>Log in as buyer</button>
                <button type="button" className="button secondary" disabled={busy} onClick={() => signIn({ demoRole: 'seller' })}>Log in as seller</button>
              </div>
              <p className="hint">Or paste a session token:</p>
              <label className="field" htmlFor="session-token">Demo session token</label>
              <input
                id="session-token"
                type="password"
                aria-describedby="token-help"
                autoComplete="off"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                placeholder="Paste your buyer or seller token"
                required
              />
              {error && <p className="error" role="alert">{error}</p>}
              <button className="button" disabled={busy}>
                {busy ? 'Checking…' : 'Enter workspace'}
              </button>
              <p className="hint" id="token-help">
                Find your buyer or seller <code>sessionToken</code> in <code>platform/.demo.json</code>.
              </p>
            </form>
          </section>
          <section className="trade-guide" id="trade-guide" aria-labelledby="trade-guide-title">
            <img className="exchange-print" src="/market-handoff.webp" alt="Two hands exchanging an orange desk lamp." width="1200" height="800" />
            <div className="guide-copy">
              <h2 id="trade-guide-title">How a trade works</h2>
              <ol>
                <li>Set a budget or an asking price.</li>
                <li>Review the negotiated offer.</li>
                <li>Approve the terms and book a meetup.</li>
              </ol>
            </div>
          </section>
        </main>
      </div>
    )

  const links = sections[identity.role]
  const active = links.some(([id]) => id === section) || (identity.role === 'buyer' && section === 'approvals') ? section : 'overview'
  const primary = identity.role === 'buyer' ? 'new-request' : 'new-listing'
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <Brand />
        <p className="nav-label">{identity.role} workspace</p>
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
          {active === 'overview' && identity.role === 'seller' && (
            <section className="hero">
              <div className="hero-copy">
                <h1>Your selling desk</h1>
                <p>
                  {'Set your asking price, publish listings, and share times to meet.'}
                </p>
                <button
                  className="button hero-button"
                  onClick={() => navigate(primary)}
                >
                  <span aria-hidden="true">＋</span>{' '}
                  New listing
                </button>
              </div>
              <img src="/market-handoff.webp" alt="" className="hero-art" width="1200" height="800" />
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
