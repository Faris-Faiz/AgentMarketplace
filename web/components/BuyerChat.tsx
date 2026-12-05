'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { api } from '../lib/api'
import { NegotiationFeed } from './AgentPod'
import { useChats } from './chats'
import styles from './BuyerChat.module.css'

type Message = { role: 'user' | 'agent'; text: string; choices?: string[] }
type Brief = {
  query: string
  budgetMinor: number
  currency: 'MYR'
  location: string | null
  attributes: Record<string, string>
  // A plan: several things to buy, one request and one negotiation each.
  items?: { query: string; budgetMinor: number; location: string | null; attributes: Record<string, string>; why?: string; inShop?: number }[]
}
type FullThread = { id: string; title: string; requestId: string | null; hasBrief: boolean; updatedAt: string } & { brief: Brief | null; messages: (Message & { id: number })[]; requestIds: string[] }
type Approval = { id: string; negotiationId: string; status: 'pending' | 'approved' | 'declined' | 'stale' | 'expired'; dealId: string | null }
type Deal = { id: string; meetupId: string | null }
type Snapshot = { approvals: Approval[]; deals: Deal[] }
type Payment = { enabled: boolean; status: 'unpaid' | 'pending' | 'paid' }

const greeting: Message = {
  role: 'agent',
  text: 'Hi! Tell me what you’d like to buy. I’ll check the details with you first, then my negotiating agent goes to work and brings you the best offer to approve.',
  choices: ['Build me a PC for running AI models, RM8000', 'Best graphics card under RM3000', 'My gaming PC is slow, I have RM1500'],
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

type RequestInfo = { id: string; query: string; budgetMinor: number; location: string | null; attributes: Record<string, string>; revision: number; status: string }
type PlanItem = NonNullable<Brief['items']>[number]

const sameItem = (item: PlanItem, request: RequestInfo) =>
  item.query === request.query && item.budgetMinor === request.budgetMinor && item.location === request.location
  && JSON.stringify(item.attributes) === JSON.stringify(request.attributes)

function PlanCard({ brief, title, action, note }: { brief: Brief; title: string; action: ReactNode; note: string }) {
  const items = brief.items
  return <article className={`card ${styles.brief}`}>
    <h3>{title}</h3>
    {items && items.length > 0 ? <>
      <ol className={styles.plan}>
        {items.map((item, index) => <li key={index}>
          <div><strong>{item.query}</strong><span>up to {myr.format(item.budgetMinor / 100)}</span></div>
          {item.why && <p>{item.why}</p>}
          {item.inShop === 0 && <p className={styles.warn}>No listing in the shop fits this yet. It will keep looking.</p>}
          {Object.entries(item.attributes).map(([name, value]) => <small key={name}>Must be {name}: {value}</small>)}
        </li>)}
      </ol>
      <p className={styles.total}>{brief.query ? `${brief.query} · ` : ''}Total up to {myr.format(items.reduce((sum, item) => sum + item.budgetMinor, 0) / 100)}{items.length > 1 ? ` across ${items.length} items` : ''}</p>
    </> : <dl>
      <dt>Item</dt><dd>{brief.query}</dd>
      <dt>Maximum budget</dt><dd>{myr.format(brief.budgetMinor / 100)}</dd>
      <dt>Location</dt><dd>{brief.location ?? 'Anywhere'}</dd>
      {Object.entries(brief.attributes).map(([name, value]) => <div key={name}><dt>Must be {name}</dt><dd>{value}</dd></div>)}
    </dl>}
    <div className={styles.actions}>{action}<span className="muted">{note}</span></div>
  </article>
}

// Everything about one request in the plan: its progress, the live negotiation, the offer to approve, payment and meetup.
function RequestSection({ request, heading, onActivity, renderOffer, renderPayment, renderMeetup }: {
  request: RequestInfo; heading: string | null; onActivity: () => void
  renderOffer: (approvalId: string) => ReactNode
  renderPayment: (dealId: string) => ReactNode
  renderMeetup: (dealId: string) => ReactNode
}) {
  const { snapshot, related, matches, payment } = useProgress(request.id)
  const approvals = (snapshot?.approvals ?? []).filter(item => related.has(item.id))
  const live = approvals.find(item => item.status === 'pending') ?? approvals[0]
  const deal = live?.dealId ? snapshot?.deals.find(item => item.id === live.dealId) : undefined
  const mustPay = !!deal && live?.status === 'approved' && (payment === null || (payment.enabled && payment.status !== 'paid'))
  const found = matches > 0 || approvals.length > 0
  const decided = !!live && live.status !== 'pending'
  const booked = !!deal?.meetupId
  const canceled = request.status === 'canceled'
  const steps = [
    { label: canceled ? 'Request canceled' : 'Request sent to your agent', state: 'done' as const },
    { label: 'Searching listings', detail: found ? `${matches} matching ${matches === 1 ? 'listing' : 'listings'}` : 'Looking for sellers…', state: found ? 'done' as const : 'active' as const },
    { label: 'Negotiating with sellers', detail: live ? undefined : found ? 'Working on your price…' : undefined, state: live ? 'done' as const : found ? 'active' as const : 'todo' as const },
    { label: live?.status === 'declined' ? 'You declined the offer' : live?.status === 'stale' || live?.status === 'expired' ? 'Offer is no longer valid' : 'Your approval',
      detail: live?.status === 'pending' ? 'An offer is waiting for you' : undefined,
      state: decided ? 'done' as const : live ? 'active' as const : 'todo' as const },
    ...(payment?.enabled ? [{ label: 'Pay securely', state: payment.status === 'paid' ? 'done' as const : live?.status === 'approved' ? 'active' as const : 'todo' as const }] : []),
    { label: 'Book a meetup', state: booked ? 'done' as const : live?.status === 'approved' && !mustPay ? 'active' as const : 'todo' as const },
  ]
  return <section className={styles.request} aria-label={heading ?? 'Your request'}>
    {heading && <h3 className={styles.requestHeading}>{heading}<span>up to {myr.format(request.budgetMinor / 100)}</span></h3>}
    <article className={`card ${styles.progress}`}>
      {!heading && <h3>Your agent is on it</h3>}
      <Timeline steps={steps} />
    </article>
    {!canceled && <NegotiationFeed requestId={request.id} onActivity={onActivity} />}
    {live && <div className={styles.embed}>{renderOffer(live.id)}</div>}
    {deal && live?.status === 'approved' && <div className={styles.embed}>
      <p className={styles.bubble + ' ' + styles.agent}>{deal.meetupId ? 'All set — here’s your meetup.' : mustPay ? 'Approved! Next, pay securely, then we’ll pick a meetup.' : 'Approved! Pick a time and place to meet.'}</p>
      {(mustPay || payment?.enabled) && renderPayment(deal.id)}
      {!mustPay && renderMeetup(deal.id)}
    </div>}
  </section>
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
  const requestIds = thread?.requestIds ?? []
  const saved = { messages: [greeting, ...(thread?.messages ?? [])], brief: thread?.brief ?? null, requestIds }

  // Quick replies belong to the agent's latest message only; once the buyer answers they are gone.
  const lastMessage = saved.messages.at(-1)
  const lastChoices = lastMessage?.role === 'agent' ? lastMessage.choices ?? [] : []
  const [requests, setRequests] = useState<RequestInfo[]>([])
  const idsKey = requestIds.join(',')
  const loadRequests = useCallback(async () => {
    if (!idsKey) { setRequests([]); return [] }
    const loaded = (await Promise.all(idsKey.split(',').map(id => api<RequestInfo>(`/v1/buyer-requests/${id}`).catch(() => null))))
      .filter((item): item is RequestInfo => item !== null)
    setRequests(loaded)
    return loaded
  }, [idsKey])
  useEffect(() => {
    void loadRequests()
    const timer = setInterval(loadRequests, 6000)
    return () => clearInterval(timer)
  }, [loadRequests])
  // The buyer can steer the agent for as long as any request in the plan is still being worked on.
  const steerable = requestIds.length === 0 || requests.some(item => item.status === 'active')
  const input = useRef<HTMLTextAreaElement>(null)
  // Requests already created for the plan being confirmed, so a retry after a failure does not duplicate them.
  const created = useRef(new Map<number, string>())

  // The thread follows new content only while the buyer is at the bottom. Once they scroll up to read, it stays put.
  // Only real input (wheel, touch, keys, scrollbar drag) counts as scrolling away: layout shifts as cards load must not.
  const box = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const dragging = useRef(false)
  const recentInput = useRef<number | undefined>(undefined)
  const userInput = useCallback(() => {
    window.clearTimeout(recentInput.current)
    recentInput.current = window.setTimeout(() => { recentInput.current = undefined }, 400)
  }, [])
  const onScroll = useCallback(() => {
    const el = box.current
    if (el && (dragging.current || recentInput.current !== undefined)) atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
  }, [])
  const toBottom = useCallback(() => {
    const el = box.current
    if (el && atBottom.current) el.scrollTop = el.scrollHeight
  }, [])
  useEffect(() => {
    const stop = () => { dragging.current = false }
    window.addEventListener('pointerup', stop)
    return () => window.removeEventListener('pointerup', stop)
  }, [])
  useEffect(() => {
    const el = inner.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(toBottom)
    observer.observe(el)
    return () => observer.disconnect()
  }, [toBottom])
  useEffect(toBottom, [toBottom, saved.messages.length, saved.brief, requestIds.length, busy])
  const follow = toBottom

  async function send(event?: FormEvent, preset?: string) {
    event?.preventDefault()
    const text = (preset ?? draft).trim()
    if (!text || busy || !thread) return
    atBottom.current = true // sending a message always brings the reply into view
    setThread({ ...thread, brief: null, messages: [...thread.messages, { id: -1, role: 'user', text }] })
    setDraft('')
    setError('')
    setBusy('thinking')
    created.current.clear()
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

  const planOf = (brief: Brief): PlanItem[] => brief.items?.length ? brief.items
    : [{ query: brief.query, budgetMinor: brief.budgetMinor, location: brief.location, attributes: brief.attributes }]

  async function openItem(item: PlanItem, index: number) {
    const known = created.current.get(index)
    if (known) return known
    const request = await write<{ id: string }>('/v1/buyer-requests', 'POST', {
      query: item.query, budgetMinor: item.budgetMinor, currency: 'MYR', location: item.location, attributes: item.attributes,
    })
    await write(`/v1/chats/${threadId}/requests`, 'POST', { requestId: request.id })
    created.current.set(index, request.id)
    return request.id
  }

  async function confirm() {
    if (!thread?.brief || busy) return
    setBusy('sending')
    setError('')
    try {
      const items = planOf(thread.brief)
      for (const [index, item] of items.entries()) await openItem(item, index)
      await write(`/v1/chats/${threadId}`, 'PATCH', { brief: null })
      await write(`/v1/chats/${threadId}/messages`, 'POST', {
        role: 'agent', text: items.length > 1
          ? `Done — I’ve briefed my negotiating agents on all ${items.length} items. I’ll show each one’s progress here and ask for your approval before anything is bought.`
          : 'Done — I’ve briefed my negotiating agent. I’ll show progress here and ask for your approval before anything is bought.',
      })
      created.current.clear()
      await reload()
      refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send your request.')
      await reload().catch(() => undefined)
    } finally {
      setBusy(null)
    }
  }

  // Applies the updated plan to the requests already running, matching items by position.
  async function confirmUpdate() {
    if (!thread?.brief || busy) return
    setBusy('sending')
    setError('')
    try {
      const items = planOf(thread.brief)
      const current = await loadRequests()
      for (const [index, item] of items.entries()) {
        const existing = current[index]
        if (!existing) await openItem(item, index)
        else if (existing.status === 'active' && !sameItem(item, existing)) {
          await write(`/v1/buyer-requests/${existing.id}`, 'PATCH', {
            expectedRevision: existing.revision, query: item.query, budgetMinor: item.budgetMinor, location: item.location, attributes: item.attributes,
          })
        }
      }
      for (const removed of current.slice(items.length)) {
        if (removed.status === 'active') await write(`/v1/buyer-requests/${removed.id}`, 'PATCH', { expectedRevision: removed.revision, status: 'canceled' })
      }
      await write(`/v1/chats/${threadId}`, 'PATCH', { brief: null })
      await write(`/v1/chats/${threadId}/messages`, 'POST', {
        role: 'agent', text: 'Updated — I’ve restarted the search for what changed. Any offer waiting for a changed item is cancelled, and I’ll bring you a new one to approve.',
      })
      created.current.clear()
      await reload()
      await loadRequests()
      refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update your plan.')
      await reload().catch(() => undefined)
    } finally {
      setBusy(null)
    }
  }

  return <section className={styles.chat} aria-label="Chat with your buying agent">
    <div className={styles.thread} role="log" aria-live="polite" ref={box} onScroll={onScroll}
      onWheel={userInput} onTouchMove={userInput} onKeyDown={userInput} onPointerDown={() => { dragging.current = true }}>
     <div className={styles.threadInner} ref={inner}>
      {saved.messages.map((message, index) => <p key={index} className={`${styles.bubble} ${styles[message.role]}`}>{message.text}</p>)}
      {steerable && busy === null && lastChoices.length > 0 && <div className={styles.choices} role="group" aria-label="Suggested replies">
        {lastChoices.map(choice => <button key={choice} type="button" className={styles.choice} onClick={() => void send(undefined, choice)}>{choice}</button>)}
      </div>}
      {busy === 'thinking' && <p className={`${styles.bubble} ${styles.agent} ${styles.typing}`} role="status">Thinking…</p>}

      {saved.brief && !requestIds.length && <PlanCard brief={saved.brief}
        title={saved.brief.items && saved.brief.items.length > 1 ? 'Here’s my plan' : 'Here’s what I’ll look for'}
        action={<button type="button" className="button" disabled={busy !== null} onClick={confirm}>
          {busy === 'sending' ? 'Starting…' : 'Start shopping'}
        </button>}
        note="Not right? Just tell me what to change." />}

      {saved.brief && requestIds.length > 0 && steerable && <PlanCard brief={saved.brief} title="Update what my agents are doing"
        action={<button type="button" className="button" disabled={busy !== null || !requests.length} onClick={confirmUpdate}>
          {busy === 'sending' ? 'Updating…' : 'Update my plan'}
        </button>}
        note="This restarts the negotiations for anything that changed and cancels offers waiting for it." />}

      {requests.map((request, index) => <RequestSection key={request.id} request={request}
        heading={requests.length > 1 ? `${index + 1}. ${request.query}` : null} onActivity={follow}
        renderOffer={renderOffer} renderPayment={renderPayment} renderMeetup={renderMeetup} />)}
     </div>
    </div>

    {error && <p className="error" role="alert">{error}</p>}
    {steerable && <form className={styles.composer} onSubmit={send}>
      <label className="visually-hidden" htmlFor="chat-input">Message your agent</label>
      <textarea id="chat-input" ref={input} rows={2} value={draft} maxLength={1000} disabled={busy !== null}
        placeholder={requestIds.length ? 'Steer your agents, e.g. “raise my budget to RM9000”, “swap the CPU for an Intel one”' : 'Tell me what you want, e.g. “a PC to run AI models, RM8000” or “a used desk lamp under RM150”'}
        onChange={event => setDraft(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send() } }} />
      <button className="button" disabled={busy !== null || !draft.trim()}>Send</button>
    </form>}
  </section>
}

export function BuyerChat(props: {
  userId: string
  renderOffer: (approvalId: string) => ReactNode
  renderPayment: (dealId: string) => ReactNode
  renderMeetup: (dealId: string) => ReactNode
  refresh: () => void
}) {
  const { userId: _userId, ...rest } = props
  const { threads, activeId, error, reload } = useChats()
  if (!threads || !activeId) return error ? <p className="error" role="alert">{error}</p> : <p className="muted">Loading your chats…</p>
  return <ChatThread key={activeId} threadId={activeId} onChanged={reload} {...rest} />
}
