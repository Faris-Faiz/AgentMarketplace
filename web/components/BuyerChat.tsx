'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { api } from '../lib/api'
import { NegotiationPanel } from './AgentPod'
import styles from './BuyerChat.module.css'

type Message = { role: 'user' | 'agent'; text: string }
type Brief = {
  query: string
  budgetMinor: number
  currency: 'MYR'
  location: string | null
  attributes: Record<string, string>
}
type Thread = { id: string; title: string; requestId: string | null; hasBrief: boolean; updatedAt: string }
type FullThread = Thread & { brief: Brief | null; messages: (Message & { id: number })[] }
type Approval = { id: string; negotiationId: string; status: 'pending' | 'approved' | 'declined' | 'stale' | 'expired'; dealId: string | null }
type Deal = { id: string; meetupId: string | null }
type Snapshot = { approvals: Approval[]; deals: Deal[] }
type Payment = { enabled: boolean; status: 'unpaid' | 'pending' | 'paid' }

const greeting: Message = {
  role: 'agent',
  text: 'Hi! Tell me what you’d like to buy. I’ll check the details with you first, then my negotiating agent goes to work and brings you the best offer to approve.',
}
const avatars = [
  { bg: '#f6e4fb', accent: '#b52fd1', ears: '#f9c9de', face: '#fff' },
  { bg: '#fde1e1', accent: '#e0364a', ears: '#e8692c', face: '#fff' },
  { bg: '#e0eefd', accent: '#2f76d1', ears: '#8aa4c8', face: '#fff' },
  { bg: '#e2f6e6', accent: '#2fa653', ears: '#9bcf7a', face: '#fff' },
]
function AgentAvatar({ seed }: { seed: string }) {
  const index = Array.from(seed).reduce((sum, char) => sum + char.charCodeAt(0), 0) % avatars.length
  const { bg, accent, ears, face } = avatars[index]
  return <svg className={styles.avatar} viewBox="0 0 72 72" aria-hidden="true">
    <circle cx="36" cy="36" r="36" fill={bg} />
    <ellipse cx="26" cy="20" rx="5" ry="11" fill={ears} /><ellipse cx="46" cy="20" rx="5" ry="11" fill={ears} />
    <circle cx="36" cy="40" r="21" fill={face} stroke="#dfe6f3" strokeWidth="3" />
    <circle cx="28" cy="38" r="2.6" fill="#25233d" /><circle cx="44" cy="38" r="2.6" fill="#25233d" />
    <circle cx="24" cy="45" r="3" fill="#f7b3c4" /><circle cx="48" cy="45" r="3" fill="#f7b3c4" />
    <ellipse cx="36" cy="44" rx="2" ry="1.4" fill="#25233d" />
    <path d="M17 62q19 10 38 0" stroke={accent} strokeWidth="4" fill="none" strokeLinecap="round" />
    <circle cx="14" cy="50" r="3.5" fill={accent} /><circle cx="58" cy="50" r="3.5" fill={accent} />
  </svg>
}
const myr = new Intl.NumberFormat('en-MY', { style: 'currency', currency: 'MYR' })
const key = () => Array.from(crypto.getRandomValues(new Uint32Array(4)), part => part.toString(16).padStart(8, '0')).join('')
const write = <T,>(path: string, method: 'POST' | 'PATCH' | 'DELETE', body?: object) =>
  api<T>(path, { method, headers: { 'Idempotency-Key': key() }, ...(body ? { body: JSON.stringify(body) } : {}) })

function useProgress(requestId: string | null) {
  const [state, setState] = useState<{ matches: number; snapshot: Snapshot | null; related: Set<string>; payment: Payment | null }>({
    matches: 0, snapshot: null, related: new Set(), payment: null,
  })
  const negotiations = useRef(new Map<string, string>())
  useEffect(() => {
    if (!requestId) return
    let stopped = false
    async function poll() {
      try {
        const [matches, snapshot] = await Promise.all([
          api<{ items: unknown[] }>(`/v1/buyer-requests/${requestId}/matches`),
          api<Snapshot>('/v1/workspace'),
        ])
        for (const id of new Set(snapshot.approvals.map(item => item.negotiationId)))
          if (!negotiations.current.has(id))
            negotiations.current.set(id, (await api<{ buyerRequestId: string }>(`/v1/negotiations/${id}`)).buyerRequestId)
        if (stopped) return
        const related = new Set(snapshot.approvals
          .filter(item => negotiations.current.get(item.negotiationId) === requestId).map(item => item.id))
        const dealId = snapshot.approvals.find(item => related.has(item.id) && item.status === 'approved')?.dealId
        const payment = dealId ? await api<Payment>(`/v1/deals/${dealId}/payment`) : null
        if (stopped) return
        setState({ matches: matches.items.length, snapshot, related, payment })
      } catch { /* keep the last known progress and retry */ }
    }
    void poll()
    const timer = setInterval(poll, 4000)
    return () => { stopped = true; clearInterval(timer) }
  }, [requestId])
  return state
}

function Timeline({ steps }: { steps: { label: string; detail?: string; state: 'done' | 'active' | 'todo' }[] }) {
  return <ol className={styles.timeline} aria-label="Progress">
    {steps.map(step => <li key={step.label} className={styles[step.state]} aria-current={step.state === 'active' ? 'step' : undefined}>
      <span className={styles.dot} aria-hidden="true">{step.state === 'done' ? '✓' : ''}</span>
      <span><strong>{step.label}</strong>{step.detail && <small>{step.detail}</small>}</span>
    </li>)}
  </ol>
}

function ChatThread({ threadId, onChanged, renderOffer, renderPayment, renderMeetup, refresh }: {
  threadId: string
  onChanged: () => void
  renderOffer: (approvalId: string) => ReactNode
  renderPayment: (dealId: string) => ReactNode
  renderMeetup: (dealId: string) => ReactNode
  refresh: () => void
}) {
  const [thread, setThread] = useState<FullThread | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState<'thinking' | 'sending' | null>(null)
  const [error, setError] = useState('')
  const reload = useCallback(async () => {
    const next = await api<FullThread>(`/v1/chats/${threadId}`)
    setThread(next)
    onChanged()
    return next
  }, [threadId, onChanged])
  useEffect(() => { reload().catch(err => setError(err instanceof Error ? err.message : 'Could not load this chat.')) }, [reload])
  const saved = { messages: [greeting, ...(thread?.messages ?? [])], brief: thread?.brief ?? null, requestId: thread?.requestId ?? null }
  const progress = useProgress(saved.requestId)
  const [request, setRequest] = useState<{ revision: number; status: string } | null>(null)
  const loadRequest = useCallback(async () => {
    if (!saved.requestId) return
    setRequest(await api<{ revision: number; status: string }>(`/v1/buyer-requests/${saved.requestId}`).catch(() => null))
  }, [saved.requestId])
  useEffect(() => {
    void loadRequest()
    const timer = setInterval(loadRequest, 6000)
    return () => clearInterval(timer)
  }, [loadRequest])
  // The buyer can steer the agent for as long as the request is still being worked on.
  const steerable = !saved.requestId || request?.status === 'active'
  const end = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)

  const { snapshot, related, matches, payment } = progress
  const approvals = (snapshot?.approvals ?? []).filter(item => related.has(item.id))
  const live = approvals.find(item => item.status === 'pending') ?? approvals[0]
  const deal = live?.dealId ? snapshot?.deals.find(item => item.id === live.dealId) : undefined
  const mustPay = !!deal && live?.status === 'approved' && (payment === null || (payment.enabled && payment.status !== 'paid'))

  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }) },
    [saved.messages.length, saved.brief, saved.requestId, busy, live?.status, deal?.meetupId, mustPay])

  async function send(event?: FormEvent) {
    event?.preventDefault()
    const text = draft.trim()
    if (!text || busy || !thread) return
    setThread({ ...thread, brief: null, messages: [...thread.messages, { id: -1, role: 'user', text }] })
    setDraft('')
    setError('')
    setBusy('thinking')
    try {
      const response = await fetch('/api/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ threadId, text }),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.message || 'The agent could not respond.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The agent could not respond.')
    } finally {
      await reload().catch(() => undefined)
      setBusy(null)
      input.current?.focus()
    }
  }

  async function confirm() {
    if (!thread?.brief || busy) return
    setBusy('sending')
    setError('')
    try {
      const created = await write<{ id: string }>('/v1/buyer-requests', 'POST', thread.brief)
      await write(`/v1/chats/${threadId}`, 'PATCH', { requestId: created.id, brief: null })
      await write(`/v1/chats/${threadId}/messages`, 'POST', {
        role: 'agent', text: 'Done — I’ve briefed my negotiating agent. I’ll show progress here and ask for your approval before anything is bought.',
      })
      await reload()
      refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send your request.')
    } finally {
      setBusy(null)
    }
  }

  async function confirmUpdate() {
    if (!thread?.brief || !saved.requestId || !request || busy) return
    setBusy('sending')
    setError('')
    try {
      const { query, budgetMinor, location, attributes } = thread.brief
      await write(`/v1/buyer-requests/${saved.requestId}`, 'PATCH', { expectedRevision: request.revision, query, budgetMinor, location, attributes })
      await write(`/v1/chats/${threadId}`, 'PATCH', { brief: null })
      await write(`/v1/chats/${threadId}/messages`, 'POST', {
        role: 'agent', text: 'Updated — I’ve restarted the search with your changes. Any earlier offer is cancelled, and I’ll bring you a new one to approve.',
      })
      await reload()
      await loadRequest()
      refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update your request.')
    } finally {
      setBusy(null)
    }
  }

  const steps = !saved.requestId ? [] : (() => {
    const found = matches > 0 || approvals.length > 0
    const decided = !!live && live.status !== 'pending'
    const booked = !!deal?.meetupId
    return [
      { label: 'Request sent to your agent', state: 'done' as const },
      { label: 'Searching listings', detail: found ? `${matches} matching ${matches === 1 ? 'listing' : 'listings'}` : 'Looking for sellers…', state: found ? 'done' as const : 'active' as const },
      { label: 'Negotiating with sellers', detail: live ? undefined : found ? 'Working on your price…' : undefined, state: live ? 'done' as const : found ? 'active' as const : 'todo' as const },
      { label: live?.status === 'declined' ? 'You declined the offer' : live?.status === 'stale' || live?.status === 'expired' ? 'Offer is no longer valid' : 'Your approval',
        detail: live?.status === 'pending' ? 'An offer is waiting for you' : undefined,
        state: decided ? 'done' as const : live ? 'active' as const : 'todo' as const },
      ...(payment?.enabled ? [{ label: 'Pay securely', state: payment.status === 'paid' ? 'done' as const : live?.status === 'approved' ? 'active' as const : 'todo' as const }] : []),
      { label: 'Book a meetup', state: booked ? 'done' as const : live?.status === 'approved' && !mustPay ? 'active' as const : 'todo' as const },
    ]
  })()

  return <section className={styles.chat} aria-label="Chat with your buying agent">
    <div className={styles.thread} role="log" aria-live="polite">
      {saved.messages.map((message, index) => <p key={index} className={`${styles.bubble} ${styles[message.role]}`}>{message.text}</p>)}
      {busy === 'thinking' && <p className={`${styles.bubble} ${styles.agent} ${styles.typing}`} role="status">Thinking…</p>}

      {saved.brief && !saved.requestId && <article className={`card ${styles.brief}`}>
        <h3>Here’s what I’ll look for</h3>
        <dl>
          <dt>Item</dt><dd>{saved.brief.query}</dd>
          <dt>Maximum budget</dt><dd>{myr.format(saved.brief.budgetMinor / 100)}</dd>
          <dt>Location</dt><dd>{saved.brief.location ?? 'Anywhere'}</dd>
          {Object.entries(saved.brief.attributes).map(([name, value]) => <div key={name}><dt>Must be {name}</dt><dd>{value}</dd></div>)}
        </dl>
        <div className={styles.actions}>
          <button type="button" className="button" disabled={busy !== null} onClick={confirm}>
            {busy === 'sending' ? 'Sending…' : 'Start negotiating'}
          </button>
          <span className="muted">Not right? Just tell me what to change.</span>
        </div>
      </article>}

      {saved.brief && saved.requestId && steerable && <article className={`card ${styles.brief}`}>
        <h3>Update what my agent is doing</h3>
        <dl>
          <dt>Item</dt><dd>{saved.brief.query}</dd>
          <dt>Maximum budget</dt><dd>{myr.format(saved.brief.budgetMinor / 100)}</dd>
          <dt>Location</dt><dd>{saved.brief.location ?? 'Anywhere'}</dd>
          {Object.entries(saved.brief.attributes).map(([name, value]) => <div key={name}><dt>Must be {name}</dt><dd>{value}</dd></div>)}
        </dl>
        <div className={styles.actions}>
          <button type="button" className="button" disabled={busy !== null || !request} onClick={confirmUpdate}>
            {busy === 'sending' ? 'Updating…' : 'Update my agent'}
          </button>
          <span className="muted">This restarts the negotiations and cancels any offer waiting for you.</span>
        </div>
      </article>}

      {saved.requestId && <article className={`card ${styles.progress}`}>
        <h3>Your agent is on it</h3>
        <Timeline steps={steps} />
      </article>}
      {saved.requestId && <NegotiationPanel requestId={saved.requestId} />}
      {live && <div className={styles.embed}>{renderOffer(live.id)}</div>}
      {deal && live?.status === 'approved' && <div className={styles.embed}>
        <p className={styles.bubble + ' ' + styles.agent}>{deal.meetupId ? 'All set — here’s your meetup.' : mustPay ? 'Approved! Next, pay securely, then we’ll pick a meetup.' : 'Approved! Pick a time and place to meet.'}</p>
        {(mustPay || payment?.enabled) && renderPayment(deal.id)}
        {!mustPay && renderMeetup(deal.id)}
      </div>}
      <div ref={end} />
    </div>

    {error && <p className="error" role="alert">{error}</p>}
    {steerable && <form className={styles.composer} onSubmit={send}>
      <label className="visually-hidden" htmlFor="chat-input">Message your agent</label>
      <textarea id="chat-input" ref={input} rows={2} value={draft} maxLength={1000} disabled={busy !== null}
        placeholder={saved.requestId ? 'Steer your agent, e.g. “raise my budget to RM9000” or “it must have 32GB RAM”' : 'e.g. I’m looking for a used desk lamp under RM150'}
        onChange={event => setDraft(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send() } }} />
      <button className="button" disabled={busy !== null || !draft.trim()}>Send</button>
    </form>}
  </section>
}

export function BuyerChat({ userId, ...rest }: {
  userId: string
  renderOffer: (approvalId: string) => ReactNode
  renderPayment: (dealId: string) => ReactNode
  renderMeetup: (dealId: string) => ReactNode
  refresh: () => void
}) {
  const pointer = `buyer-chat-active:${userId}`
  const [threads, setThreads] = useState<Thread[] | null>(null)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const creating = useRef(false)

  const load = useCallback(async () => {
    const { items } = await api<{ items: Thread[] }>('/v1/chats')
    setThreads(items)
    return items
  }, [])

  const open = useCallback(async (items: Thread[], preferred?: string | null) => {
    const wanted = items.find(thread => thread.id === preferred) ?? items[0]
    if (wanted) { setActiveId(wanted.id); localStorage.setItem(pointer, wanted.id); return }
    if (creating.current) return
    creating.current = true
    try {
      const created = await write<Thread>('/v1/chats', 'POST')
      setThreads([created]); setActiveId(created.id); localStorage.setItem(pointer, created.id)
    } finally { creating.current = false }
  }, [pointer])

  useEffect(() => {
    load().then(items => open(items, localStorage.getItem(pointer)))
      .catch(err => setError(err instanceof Error ? err.message : 'Could not load your chats.'))
  }, [load, open, pointer])

  const changed = useCallback(() => { void load() }, [load])

  async function create() {
    const blank = threads?.find(thread => !thread.requestId && !thread.hasBrief && thread.title === 'New chat')
    if (blank) { setActiveId(blank.id); localStorage.setItem(pointer, blank.id); return }
    try {
      const created = await write<Thread>('/v1/chats', 'POST')
      setThreads(items => [created, ...(items ?? [])]); setActiveId(created.id); localStorage.setItem(pointer, created.id)
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not start a chat.') }
  }

  async function remove(thread: Thread) {
    if (!confirm('Delete this chat? A request already sent keeps running.')) return
    try {
      await write(`/v1/chats/${thread.id}`, 'DELETE')
      const items = await load()
      await open(items, activeId === thread.id ? null : activeId)
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not delete the chat.') }
  }

  if (!threads || !activeId) return error ? <p className="error" role="alert">{error}</p> : <p className="muted">Loading your chats…</p>
  return <div className={styles.layout}>
    <aside className={styles.threads} aria-label="Your agents">
      <ul>
        {threads.map(thread => <li key={thread.id}>
          <button type="button" className={styles.threadButton} aria-current={thread.id === activeId ? 'true' : undefined}
            onClick={() => { setActiveId(thread.id); localStorage.setItem(pointer, thread.id) }}>
            <AgentAvatar seed={thread.id} />
            <strong>{thread.title}</strong>
            <span className={styles.status} data-working={thread.requestId ? 'true' : undefined}
              title={thread.requestId ? 'Agents working' : thread.hasBrief ? 'Awaiting your go-ahead' : 'Gathering details'}
              role="img" aria-label={thread.requestId ? 'Agents working' : thread.hasBrief ? 'Awaiting your go-ahead' : 'Gathering details'} />
          </button>
          <button type="button" className={styles.remove} aria-label={`Delete agent ${thread.title}`} onClick={() => remove(thread)}>✕</button>
        </li>)}
      </ul>
      <button type="button" className={styles.newAgent} onClick={create}>
        <span aria-hidden="true">+</span>New agent
      </button>
      {error && <p className="error" role="alert">{error}</p>}
    </aside>
    <ChatThread key={activeId} threadId={activeId} onChanged={changed} {...rest} />
  </div>
}
