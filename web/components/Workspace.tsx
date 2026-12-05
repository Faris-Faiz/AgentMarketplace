'use client'

import { useCallback, useEffect, useState } from 'react'
import { api, ApiError } from '../lib/api'
import { BuyerWorkspace } from './BuyerWorkspace'
import { ChatSidebar } from './ChatSidebar'
import { ChatsProvider } from './chats'
import { BuyerAddress } from './DeliveryAddress'
import { SellerWorkspace } from './SellerWorkspace'

type Identity = {
  userId: string
  displayName: string
  role: 'buyer' | 'seller'
}
const sections = {
  // The buyer's navigation is their list of chats, shown in the sidebar instead of links.
  buyer: [],
  seller: [
    ['overview', 'Dashboard'],
    ['assistant', 'Assistant'],
    ['conversations', 'Negotiations'],
    ['inventory', 'Inventory'],
    ['logistics', 'Logistics'],
    ['inbox', 'Inbox'],
  ],
} as const
// Reachable from buttons and links, but not listed in the navigation.
const secondary: Record<'buyer' | 'seller', string[]> = {
  buyer: ['approvals'],
  seller: ['new-listing', 'meetups', 'listings'],
}

const iconPaths: Record<string, string> = {
  overview: 'M4 13h6V4H4v9Zm0 7h6v-4H4v4Zm10 0h6v-9h-6v9Zm0-16v4h6V4h-6Z',
  assistant: 'M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8L12 3Zm7 11l.9 2.1L22 17l-2.1.9L19 20l-.9-2.1L16 17l2.1-.9L19 14ZM5 15l.7 1.6L7.3 17l-1.6.7L5 19.3l-.7-1.6L2.7 17l1.6-.4L5 15Z',
  conversations: 'M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H11l-5 4v-4H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z',
  inventory: 'M3 7.5 12 3l9 4.5v9L12 21l-9-4.5v-9Zm0 0 9 4.5m0 0 9-4.5M12 12v9',
  logistics: 'M3 6h11v10H3V6Zm11 4h4l3 3v3h-7v-6ZM7 19a1.8 1.8 0 1 0 0-3.6A1.8 1.8 0 0 0 7 19Zm10 0a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6Z',
  inbox: 'M3 6h18v12H3V6Zm0 1 9 7 9-7',
}
function NavIcon({ id }: { id: string }) {
  return <svg className="nav-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={iconPaths[id] ?? iconPaths.overview} /></svg>
}

function Brand() {
  return (
    <div className="brand">
      <span className="brand-mark" aria-hidden="true" />
      <span className="brand-name">Agentic Marketplace</span>
    </div>
  )
}

function currentSection() {
  return (
    new URLSearchParams(window.location.search).get('section') || 'overview'
  )
}

// Demo only: lists the seeded sellers so a presenter can show the marketplace from each one's side.
function SellerSwitcher({ current, busy, onSwitch }: { current: string; busy: boolean; onSwitch: (userId: string) => void }) {
  const [sellers, setSellers] = useState<{ userId: string; name: string; persona: string }[]>([])
  useEffect(() => {
    fetch('/api/demo-sellers').then(response => response.json()).then(body => setSellers(body.items ?? [])).catch(() => undefined)
  }, [])
  if (sellers.length < 2) return null
  return <div className="seller-switch">
    <label className="nav-label" htmlFor="seller-switch">Viewing as (demo)</label>
    <select id="seller-switch" value={current} disabled={busy} onChange={event => onSwitch(event.target.value)}>
      {sellers.map(seller => <option key={seller.userId} value={seller.userId}>
        {seller.name}{seller.persona === 'honest' ? '' : ' · malicious'}
      </option>)}
    </select>
  </div>
}

const idempotencyKey = () => Array.from(crypto.getRandomValues(new Uint32Array(4)), part => part.toString(16).padStart(8, '0')).join('')
type SavedCard = { enabled: boolean; card: { brand: string; last4: string; expMonth: number; expYear: number } | null }

// The buyer's saved card: added once on Stripe's page, then used to pay any approved deal without re-entering it.
function BuyerWallet() {
  const [wallet, setWallet] = useState<SavedCard | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const call = useCallback((path: string, method: 'POST' | 'DELETE', body?: object) =>
    api<any>(path, { method, headers: { 'Idempotency-Key': idempotencyKey() }, ...(body ? { body: JSON.stringify(body) } : {}) }), [])

  useEffect(() => {
    // Back from Stripe's save-card page: confirm it with the platform, then tidy the address bar.
    const url = new URL(window.location.href)
    const session = url.searchParams.get('walletSession')
    const finish = () => { for (const name of ['walletSession', 'walletCanceled']) url.searchParams.delete(name); window.history.replaceState(window.history.state, '', url) }
    if (session && /^cs_[A-Za-z0-9_]+$/.test(session)) {
      call('/v1/wallet/verify', 'POST', { sessionId: session }).then(setWallet).catch(() => setError('Could not confirm the saved card.')).finally(finish)
    } else {
      api<SavedCard>('/v1/wallet').then(setWallet).catch(() => undefined)
      if (url.searchParams.has('walletCanceled')) finish()
    }
  }, [call])

  async function add() {
    setBusy(true); setError('')
    try {
      const { url } = await call('/v1/wallet/setup-session', 'POST', {})
      window.location.assign(url)
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not open the card page.'); setBusy(false) }
  }
  async function remove() {
    if (!confirm('Remove your saved card?')) return
    setBusy(true); setError('')
    try { setWallet(await call('/v1/wallet', 'DELETE')) } catch (err) { setError(err instanceof Error ? err.message : 'Could not remove the card.') }
    setBusy(false)
  }
  if (!wallet?.enabled) return null
  return <div className="wallet">
    <p className="nav-label">Payment</p>
    {wallet.card
      ? <p className="wallet-card"><span>💳 {wallet.card.brand.toUpperCase()} •••• {wallet.card.last4}</span>
        <button type="button" className="linkish" disabled={busy} onClick={remove}>Remove</button></p>
      : <button type="button" className="wallet-add" disabled={busy} onClick={add}>＋ Save a card for one-tap payments</button>}
    {error && <p className="error" role="alert">{error}</p>}
  </div>
}

export function Workspace() {
  const [identity, setIdentity] = useState<Identity | null>(null)
  const [loading, setLoading] = useState(true)
  const [section, setSection] = useState('overview')
  const [token, setToken] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)

  useEffect(() => {
    setCollapsed(localStorage.getItem('sidebar-collapsed') === '1')
  }, [])
  useEffect(() => {
    if (!menuOpen) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenuOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [menuOpen])
  const toggleSidebar = () => setCollapsed(value => {
    localStorage.setItem('sidebar-collapsed', value ? '0' : '1')
    return !value
  })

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
  async function signIn(credentials: { sessionToken: string } | { demoRole: 'buyer' | 'seller'; demoSeller?: string }) {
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
  const active = links.some(([id]) => id === section) || secondary[identity.role].includes(section) ? section : 'overview'
  // The buyer's chat is one fixed-height screen: only the conversation scrolls, the composer stays in view.
  const fill = identity.role === 'buyer' && active === 'overview'
  const shell = (
    <div className={`app-shell ${fill ? 'fill' : ''}`}>
      <aside className={`sidebar ${collapsed ? 'collapsed' : ''} ${menuOpen ? 'open' : ''}`} id="sidebar">
        <div className="sidebar-head">
          <Brand />
          <button className="menu-button" type="button" aria-expanded={menuOpen} aria-controls="sidebar-body"
            onClick={() => setMenuOpen(open => !open)}>
            <span className="menu-bars" aria-hidden="true" />
            <span className="visually-hidden">{menuOpen ? 'Close menu' : 'Open menu'}</span>
          </button>
        </div>
        <div className="sidebar-backdrop" onClick={() => setMenuOpen(false)} aria-hidden="true" />
        <div className="sidebar-body" id="sidebar-body"
          onClickCapture={event => { if ((event.target as HTMLElement).closest('nav, ul')) setMenuOpen(false) }}>
        {identity.role === 'buyer' ? <ChatSidebar current={active === 'overview'} onOpen={() => navigate('overview')} /> : <>
        <p className="nav-label">{identity.role} workspace</p>
        <nav aria-label="Workspace">
          <ul>
            {links.map(([id, label]) => (
              <li key={id}>
                <button
                  className={`nav-link ${active === id ? 'active' : ''}`}
                  aria-current={active === id ? 'page' : undefined}
                  onClick={() => navigate(id)}
                  title={label}
                >
                  <NavIcon id={id} />
                  <span className="nav-text">{label}</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
        </>}
        {identity.role === 'buyer' && <><BuyerAddress /><BuyerWallet /></>}
        {identity.role === 'seller' && <SellerSwitcher current={identity.userId} busy={busy}
          onSwitch={id => void signIn({ demoRole: 'seller', demoSeller: id })} />}
        <button className="sidebar-toggle" onClick={toggleSidebar} aria-expanded={!collapsed} aria-controls="sidebar"
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}>
          <span aria-hidden="true">{collapsed ? '»' : '«'}</span><span className="toggle-text">Collapse</span>
        </button>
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
        </div>
      </aside>
      <main className={`main ${fill ? 'fill' : ''}`}>
        <div className="main-inner">
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div
            className={
              active === 'overview' && identity.role === 'buyer'
                ? 'workspace-content overview-content'
                : 'workspace-content'
            }
          >
            {identity.role === 'buyer' ? (
              <BuyerWorkspace section={active} onNavigate={navigate} />
            ) : (
              <SellerWorkspace key={identity.userId} section={active} name={identity.displayName} onNavigate={navigate} />
            )}
          </div>
        </div>
      </main>
    </div>
  )
  return identity.role === 'buyer' ? <ChatsProvider userId={identity.userId}>{shell}</ChatsProvider> : shell
}
