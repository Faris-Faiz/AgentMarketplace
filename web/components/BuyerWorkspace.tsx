'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { api, ApiError, apiUrl } from '../lib/api'
import styles from './BuyerWorkspace.module.css'
import { BuyerChat } from './BuyerChat'

type Page<T> = { items: T[]; nextCursor: string | null }
type Price = { amountMinor: number; currency: 'MYR' }
type Approval = Price & {
  id: string
  negotiationId: string
  itemTitle: string
  conditions: string
  offerRevision: number
  expiresAt: string
  status: 'pending' | 'approved' | 'declined' | 'stale' | 'expired'
  dealId: string | null
}
type ApprovalDetail = Approval & { decisionChannels: 'app'[]; decidedAt: string | null }
type Deal = Price & { id: string; itemTitle: string; meetupId: string | null }
type Workspace = { role: 'buyer' | 'seller'; approvals: Approval[]; deals: Deal[] }
type BuyerRequest = {
  id: string
  query: string
  budgetMinor: number
  currency: 'MYR'
  location: string | null
  attributes: Record<string, string | number | boolean>
}
type Match = {
  id: string
  title: string
  location: string | null
  currency: 'MYR'
  askingMinor: number
}
type Slot = { slotId: string; venue: string; timeZone: string; startsAt: string; endsAt: string }
type MeetupOptions = { slots: Slot[]; expiresAt: string | null }
type Meetup = Slot & { id: string; status: 'confirmed' | 'canceled' }
type Read<T> = { data: T; error?: never } | { data?: never; error: string }

const approvalStatus = {
  pending: 'Awaiting your decision',
  approved: 'Approved',
  declined: 'Declined',
  stale: 'Terms changed',
  expired: 'Expired',
}
const demoZone = 'Asia/Kuala_Lumpur'
const currencyFormat = { MYR: new Intl.NumberFormat('en-MY', { style: 'currency', currency: 'MYR' }) }
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

function money(minor: number, currency: Price['currency']) {
  return currencyFormat[currency].format(minor / 100)
}

function time(iso: string, timeZone = demoZone) {
  return new Intl.DateTimeFormat('en-MY', {
    timeZone, dateStyle: 'medium', timeStyle: 'medium',
  }).format(new Date(iso))
}

function message(error: unknown) {
  return error instanceof Error ? error.message : 'The request failed. Try again.'
}

function useRead<T>(path: string | null, version: number, keepPrevious = false, poll = false) {
  const [result, setResult] = useState<{ path: string; version: number; read: Read<T> }>()
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    let timer: number | undefined
    async function update(url: string) {
      try {
        const data = await api<T>(url, { signal: controller.signal })
        if (!controller.signal.aborted) setResult({ path: url, version, read: { data } })
      } catch (error) {
        if (!controller.signal.aborted) setResult({ path: url, version, read: { error: message(error) } })
      }
      if (poll && !controller.signal.aborted) timer = window.setTimeout(() => update(url), 5000)
    }
    void update(path)
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [path, version, poll])
  return result && result.path === path && (keepPrevious || result.version === version) ? result.read : undefined
}

function useExpiry(expiresAt: string | null | undefined, refresh: () => void) {
  useEffect(() => {
    if (!expiresAt) return
    const delay = Date.parse(expiresAt) - Date.now()
    if (delay <= 0) return
    const timer = window.setTimeout(refresh, Math.min(delay + 100, 2_147_483_647))
    return () => window.clearTimeout(timer)
  }, [expiresAt, refresh])
}

function useWrite(userId: string, refresh: () => void) {
  const active = useRef(false)
  const fallback = useRef(new Map<string, string>())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [status, setStatus] = useState<string>()

  async function post<T>(path: string, value: object) {
    if (active.current) return
    active.current = true
    setBusy(true)
    setError(undefined)
    setStatus(undefined)
    const body = JSON.stringify(value)
    // Store the exact request with its key so retries can survive a reload.
    const storageKey = `buyer-action:${userId}:${path}:${body}`
    let key = fallback.current.get(storageKey)
    try {
      key = window.sessionStorage.getItem(storageKey) ?? key
    } catch {
      // The current view can still retry when session storage is unavailable.
    }
    key ??= Array.from(crypto.getRandomValues(new Uint32Array(4)), part => part.toString(16).padStart(8, '0')).join('')
    fallback.current.set(storageKey, key)
    try {
      window.sessionStorage.setItem(storageKey, key)
    } catch {
      // The in-memory key covers retries in this view.
    }

    let clear = false
    try {
      const result = await api<T>(path, { method: 'POST', headers: { 'Idempotency-Key': key }, body })
      clear = true
      refresh()
      return result
    } catch (error) {
      setError(message(error))
      if (error instanceof ApiError && (error.status === 409 || error.status === 410)) {
        clear = error.code === 'IDEMPOTENCY_CONFLICT'
        setStatus('Review the latest details before trying again.')
        refresh()
      }
    } finally {
      if (clear) {
        fallback.current.delete(storageKey)
        try {
          window.sessionStorage.removeItem(storageKey)
        } catch {
          // The in-memory key has already been removed.
        }
      }
      active.current = false
      setBusy(false)
    }
  }

  return { post, busy, error, status }
}

function ReadResult<T>({ read, loading, children }: {
  read: Read<T> | undefined
  loading: string
  children: (value: T) => ReactNode
}) {
  if (!read) return <p className="muted" role="status">{loading}</p>
  if (read.error !== undefined) return <p className="error" role="alert">{read.error}</p>
  return children(read.data)
}

function WriteFeedback({ error, status }: { error?: string; status?: string }) {
  return <>
    {error && <p className="error" role="alert">{error}</p>}
    {status && <p className="status" role="status">{status}</p>}
  </>
}

type PhoneCall = {
  id: string; status: 'queued' | 'dialing' | 'verified' | 'done' | 'failed'
  outcome: 'approved' | 'declined' | 'unclear' | 'unavailable' | null; code: string | null
}

// Phone approval: the platform calls the buyer, who enters this code on the keypad and answers yes or no.
function PhoneApproval({ approvalId, userId, version, refresh }: { approvalId: string; userId: string; version: number; refresh: () => void }) {
  const call = useRead<PhoneCall | null>(`/v1/approvals/${encodeURIComponent(approvalId)}/call`, version, true, true)
  const write = useWrite(userId, refresh)
  const current = call?.data ?? null
  const live = current?.status === 'queued' || current?.status === 'dialing' || current?.status === 'verified'
  const decidedByCall = current?.status === 'done' && (current.outcome === 'approved' || current.outcome === 'declined')
  useEffect(() => { if (decidedByCall) refresh() }, [decidedByCall, refresh])
  return <section className="card" aria-label="Approve by phone">
    <h4>Approve by phone</h4>
    {live ? <>
      <p role="status">{current.status === 'verified'
        ? 'You are on the call. Say yes or press 1 to approve. Say no or press 2 to decline.'
        : 'Calling your phone now. When it asks, enter this code on your keypad:'}</p>
      {current.status !== 'verified' && current.code && <p><strong style={{ fontSize: '1.6rem', letterSpacing: '.2em' }}>{current.code}</strong></p>}
    </> : <>
      {current?.status === 'failed' && <p role="status">The call could not be completed. You can try again or decide here.</p>}
      {current?.status === 'done' && (current.outcome === 'unclear' || current.outcome === 'unavailable') && <p role="status">
        {current.outcome === 'unavailable' ? 'The offer changed during the call, so nothing was approved.' : 'The call ended without a clear decision. Nothing was approved.'}</p>}
      {decidedByCall && <p role="status">Your {current?.outcome === 'approved' ? 'approval' : 'decline'} was recorded from the call.</p>}
      {!decidedByCall && <button type="button" className="button secondary" disabled={write.busy}
        onClick={() => void write.post(`/v1/approvals/${approvalId}/call`, {})}>
        {current ? 'Call me again' : 'Call me to approve'}
      </button>}
    </>}
    <WriteFeedback {...write} />
  </section>
}

function ApprovalPanel({ id, userId, version, refresh, keepSelected }: {
  id: string
  userId: string
  version: number
  refresh: () => void
  keepSelected: (id: string) => void
}) {
  const read = useRead<ApprovalDetail>(`/v1/approvals/${encodeURIComponent(id)}`, version)
  const write = useWrite(userId, refresh)
  useExpiry(read?.data?.status === 'pending' ? read.data.expiresAt : null, refresh)

  return <article className="card">
    <ReadResult read={read} loading="Loading offer terms…">
      {approval => {
        const canDecide = approval.status === 'pending' && approval.decisionChannels.includes('app')
        const decide = (decision: 'yes' | 'no') => {
          keepSelected(approval.id)
          void write.post(`/v1/approvals/${approval.id}/decision`, {
            decision, offerRevision: approval.offerRevision,
          })
        }
        return <>
          <h3>{approval.itemTitle}</h3>
          <p className="status" role="status">{approvalStatus[approval.status]}</p>
          <dl className={styles.terms} aria-label="Exact offer terms">
            <dt>Purchase price</dt>
            <dd className={styles.purchasePrice}>{money(approval.amountMinor, approval.currency)} ({approval.currency})</dd>
            <dt>Seller’s conditions</dt>
            <dd className={styles.conditions}>{approval.conditions || 'No additional conditions'}</dd>
            <dt>Offer revision</dt>
            <dd>{approval.offerRevision}</dd>
            <dt>Offer expires</dt>
            <dd><time dateTime={approval.expiresAt}>{time(approval.expiresAt)} ({demoZone})</time></dd>
            {approval.decidedAt && <>
              <dt>Decision recorded</dt>
              <dd><time dateTime={approval.decidedAt}>{time(approval.decidedAt)} ({demoZone})</time></dd>
            </>}
          </dl>
          {canDecide && <div className={styles.actions}>
            <button type="button" className="button secondary" disabled={write.busy} onClick={() => decide('no')}>
              Decline offer
            </button>
            <button type="button" className="button" disabled={write.busy} onClick={() => decide('yes')}>
              Approve purchase for {money(approval.amountMinor, approval.currency)}
            </button>
            {write.busy && <span role="status">Recording your decision…</span>}
          </div>}
          {canDecide && <PhoneApproval approvalId={approval.id} userId={userId} version={version} refresh={refresh} />}
        </>
      }}
    </ReadResult>
    <WriteFeedback {...write} />
  </article>
}

function NewRequest({ userId, refresh, openRequest }: {
  userId: string
  refresh: () => void
  openRequest: (id: string) => void
}) {
  const write = useWrite(userId, refresh)
  const [validation, setValidation] = useState<string>()

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const query = String(fields.get('query') ?? '').trim()
    const location = String(fields.get('location') ?? '').trim()
    const attributeName = String(fields.get('attributeName') ?? '').trim()
    const attributeValue = String(fields.get('attributeValue') ?? '').trim()
    const budgetMinor = Math.round(Number(fields.get('budget')) * 100)
    if (!query || !Number.isInteger(budgetMinor) || budgetMinor < 1 || budgetMinor > 2_147_483_647) {
      setValidation('Enter an item and a valid maximum budget.')
      return
    }
    if (Boolean(attributeName) !== Boolean(attributeValue)) {
      setValidation('Enter both a required attribute name and value.')
      return
    }
    setValidation(undefined)
    const created = await write.post<BuyerRequest>('/v1/buyer-requests', {
      query, budgetMinor, currency: 'MYR', location: location || null,
      ...(attributeName && { attributes: { [attributeName]: attributeValue } }),
    })
    if (created) openRequest(created.id)
  }

  return <section className="panel">
    <h2 className="section-title">New request</h2>
    <form className={styles.form} onSubmit={submit}>
      <fieldset disabled={write.busy} className={styles.fields}>
        <label className="field">
          Item you’re looking for
          <input name="query" type="text" required maxLength={120} pattern={'.*\\S.*'} />
        </label>
        <label className="field">
          Maximum budget (RM)
          <input name="budget" type="number" inputMode="decimal" required min="0.01" max="21474836.47" step="0.01" />
        </label>
        <label className="field">
          Location (optional)
          <input name="location" type="text" maxLength={120} />
        </label>
        <label className="field">
          Required attribute name (optional)
          <input name="attributeName" type="text" maxLength={120} />
        </label>
        <label className="field">
          Required attribute value (optional)
          <input name="attributeValue" type="text" maxLength={120} />
        </label>
        <button className="button" type="submit">{write.busy ? 'Saving…' : 'Create request'}</button>
      </fieldset>
      {validation && <p className="error" role="alert">{validation}</p>}
      <WriteFeedback {...write} />
    </form>
  </section>
}

function pagePath(path: string, cursor: string | null) {
  return cursor ? `${path}?cursor=${encodeURIComponent(cursor)}` : path
}

function PageButtons({ cursor, nextCursor, setCursor }: {
  cursor: string | null
  nextCursor: string | null
  setCursor: (cursor: string | null) => void
}) {
  return <div className={styles.actions}>
    {cursor && <button type="button" className="button secondary" onClick={() => setCursor(null)}>First page</button>}
    {nextCursor && <button type="button" className="button secondary" onClick={() => setCursor(nextCursor)}>Next page</button>}
  </div>
}

const comparisonOutcome = {
  winner: 'Winner',
  higher_firm_offer: 'Higher firm offer',
  firm_offer: 'Firm offer received',
  attribute_unverified: 'Excluded · Required attribute unverified',
  attribute_mismatch: 'Excluded · Required attribute does not match',
  declined: 'Seller declined',
  not_selected: 'Not selected',
  over_budget: 'Excluded · Firm offer exceeds budget',
  expired: 'Excluded · Firm offer expired',
}

type ComparisonItem = {
  listingId: string
  sellerName: string
  outcome: keyof typeof comparisonOutcome
  requiredAttribute: string | null
  amountMinor: number | null
  currency: Price['currency']
  savingsMinor: number | null
}

function SellerComparison({ path, version }: { path: string; version: number }) {
  const comparison = useRead<{ items: ComparisonItem[] }>(path + '/comparison', version, true, true)
  return <section aria-labelledby="comparison-heading">
    <h3 id="comparison-heading">Seller comparison</h3>
    <ReadResult read={comparison} loading="Loading seller comparison…">
      {({ items }) => items.length ? <ul className={styles.results}>
        {items.map(item => <li key={item.listingId} aria-labelledby={`seller-${item.listingId}`}>
          <h4 id={`seller-${item.listingId}`}>{item.sellerName}</h4>
          <p>{comparisonOutcome[item.outcome]}{item.requiredAttribute && ` (${item.requiredAttribute})`}</p>
          {item.amountMinor !== null
            ? <p>Firm quote · {money(item.amountMinor, item.currency)}</p>
            : <p className="muted">No verified firm quote</p>}
          {item.savingsMinor !== null && <p className={styles.purchasePrice}>
            Savings vs budget · {money(item.savingsMinor, item.currency)}
          </p>}
        </li>)}
      </ul> : <p className="muted">No seller comparison recorded for this request revision.</p>}
    </ReadResult>
  </section>
}

function RequestDetail({ id, version, workspace, openApproval }: {
  id: string
  version: number
  workspace: Read<Workspace> | undefined
  openApproval: (id: string) => void
}) {
  const [cursor, setCursor] = useState<string | null>(null)
  const path = `/v1/buyer-requests/${id}`
  const request = useRead<BuyerRequest>(path, version)
  const matches = useRead<Page<Match>>(pagePath(`${path}/matches`, cursor), version)
  const approvals = workspace?.data?.approvals
  const [activity, setActivity] = useState<{ approvals: Approval[]; items?: Approval[]; error?: string }>()

  useEffect(() => {
    if (!approvals) return
    const controller = new AbortController()
    const negotiations = [...new Set(approvals.map(approval => approval.negotiationId))]
    Promise.all(negotiations.map(negotiationId => api<{ buyerRequestId: string }>(
      `/v1/negotiations/${negotiationId}`, { signal: controller.signal },
    ))).then(
      records => {
        if (controller.signal.aborted) return
        const related = new Set(negotiations.filter((_, index) => records[index].buyerRequestId === id))
        setActivity({ approvals, items: approvals.filter(approval => related.has(approval.negotiationId)) })
      },
      error => {
        if (!controller.signal.aborted) setActivity({ approvals, error: message(error) })
      },
    )
    return () => controller.abort()
  }, [approvals, id])

  return <article className="card">
    <ReadResult read={request} loading="Loading request…">
      {item => <>
        <h3>{item.query}</h3>
        <p className="status">Request saved</p>
        <dl className={styles.terms}>
          <dt>Maximum budget</dt><dd>{money(item.budgetMinor, item.currency)}</dd>
          <dt>Location</dt><dd>{item.location ?? 'Any location'}</dd>
          {Object.entries(item.attributes).map(([name, value]) => (
            <div className={styles.term} key={name}><dt>{name}</dt><dd>{String(value)}</dd></div>
          ))}
          <dt>Request ID</dt><dd><code>{item.id}</code></dd>
        </dl>
      </>}
    </ReadResult>
    <SellerComparison path={path} version={version} />
    <h3>Matching listings</h3>
    <ReadResult read={matches} loading="Checking matching listings…">
      {page => <>
        {page.items.length ? <ul className={styles.results}>
          {page.items.map(item => (
            <li key={item.id}>{item.title} · {money(item.askingMinor, item.currency)}{item.location && ` · ${item.location}`}</li>
          ))}
        </ul> : <p className="muted">No matching listings on this page.</p>}
        {(cursor || page.nextCursor) && <PageButtons cursor={cursor} nextCursor={page.nextCursor} setCursor={setCursor} />}
      </>}
    </ReadResult>
    <h3>Recent offer decisions</h3>
    {workspace?.error ? <p className="error" role="alert">{workspace.error}</p> : (!activity || activity.approvals !== approvals) ? (
      <p className="muted" role="status">Checking offer decisions…</p>
    ) : activity.error ? (
      <p className="error" role="alert">{activity.error}</p>
    ) : activity.items?.length ? (
      <ul className={styles.results}>
        {activity.items.map(approval => <li key={approval.id}>
          <button type="button" className="button secondary" onClick={() => openApproval(approval.id)}>
            {approval.itemTitle} · {approvalStatus[approval.status]}
          </button>
        </li>)}
      </ul>
    ) : <p className="muted">No recent offer decisions for this request.</p>}
  </article>
}

function Requests({ selectedId, select, version, workspace, openApproval, newRequest }: {
  selectedId: string | null
  select: (id: string | null) => void
  version: number
  workspace: Read<Workspace> | undefined
  openApproval: (id: string) => void
  newRequest: () => void
}) {
  const [cursor, setCursor] = useState<string | null>(null)
  const requests = useRead<Page<BuyerRequest>>(pagePath('/v1/buyer-requests', cursor), version)
  const id = selectedId ?? requests?.data?.items[0]?.id

  return <>
    <ReadResult read={requests} loading="Loading your requests…">
      {page => <>
        {page.items.length ? <div className="card-grid">
          {page.items.map(item => <button
            key={item.id}
            type="button"
            className="button secondary"
            aria-pressed={id === item.id}
            onClick={() => select(item.id)}
          >
            {item.query} · {money(item.budgetMinor, item.currency)}
          </button>)}
        </div> : <p className="muted">{cursor ? 'There are no requests on this page.' : 'You haven’t created a request yet.'}</p>}
        {(cursor || page.nextCursor) && <PageButtons cursor={cursor} nextCursor={page.nextCursor} setCursor={next => {
          setCursor(next)
          select(null)
        }} />}
        {!cursor && !page.items.length && <button className="button" type="button" onClick={newRequest}>Create a request</button>}
      </>}
    </ReadResult>
    {id && <RequestDetail key={id} id={id} version={version} workspace={workspace} openApproval={openApproval} />}
  </>
}

function SlotTime({ slot }: { slot: Slot }) {
  return <>
    <time dateTime={slot.startsAt}>{time(slot.startsAt, slot.timeZone)}</time>
    {' to '}
    <time dateTime={slot.endsAt}>{time(slot.endsAt, slot.timeZone)}</time>
    {' ('}{slot.timeZone}{')'}
  </>
}

function PaymentPanel({ id, userId, version, refresh }: {
  id: string
  userId: string
  version: number
  refresh: () => void
}) {
  const read = useRead<{ enabled: boolean; status: 'unpaid' | 'pending' | 'paid'; amountMinor: number; currency: 'MYR' }>(
    `/v1/deals/${id}/payment`, version)
  const write = useWrite(userId, refresh)
  const [redirecting, setRedirecting] = useState(false)
  const [checking, setChecking] = useState(false)
  const verified = useRef(false)

  // Returning from Stripe Checkout: ask the platform to confirm the payment with Stripe.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (verified.current || params.get('paid')?.toLowerCase() !== id.toLowerCase()) return
    verified.current = true
    setChecking(true)
    api(`/v1/deals/${id}/payment/verify`, { method: 'POST', headers: { 'Idempotency-Key': Array.from(crypto.getRandomValues(new Uint32Array(4)), part => part.toString(16).padStart(8, '0')).join('') } })
      .catch(() => undefined)
      .finally(() => {
        const url = new URL(window.location.href)
        for (const name of ['paid', 'session_id', 'payCanceled']) url.searchParams.delete(name)
        window.history.replaceState(window.history.state, '', url)
        setChecking(false)
        refresh()
      })
  }, [id, refresh])

  async function pay() {
    const session = await write.post<{ url: string | null }>(`/v1/deals/${id}/payment-session`, {})
    if (session?.url) {
      setRedirecting(true)
      window.location.assign(session.url)
    }
  }

  return <article className="card">
    <ReadResult read={read} loading="Checking payment…">
      {payment => !payment.enabled ? <p className="muted">Payment is arranged at the meetup.</p> : payment.status === 'paid' ? (
        <p className="status" role="status">Paid {money(payment.amountMinor, payment.currency)} — thank you.</p>
      ) : <>
        <h3>Pay securely</h3>
        <p>Pay {money(payment.amountMinor, payment.currency)} by card or ChatGPT Wallet on Stripe’s checkout page. We never see your card details.</p>
        <button type="button" className="button" disabled={write.busy || redirecting || checking} onClick={pay}>
          {checking ? 'Confirming payment…' : redirecting ? 'Opening checkout…' : `Pay ${money(payment.amountMinor, payment.currency)}`}
        </button>
        {new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search).has('payCanceled') &&
          <p className="muted">Checkout was canceled. You can try again whenever you’re ready.</p>}
      </>}
    </ReadResult>
    <WriteFeedback {...write} />
  </article>
}

function MeetupPanel({ id, userId, version, refresh, keepSelected }: {
  id: string
  userId: string
  version: number
  refresh: () => void
  keepSelected: (id: string) => void
}) {
  const deal = useRead<Deal>(`/v1/deals/${id}`, version)
  const current = deal?.data
  const meetup = useRead<Meetup>(current?.meetupId ? `/v1/meetups/${current.meetupId}` : null, version)
  const options = useRead<MeetupOptions>(current && !current.meetupId ? `/v1/deals/${id}/meetup-options` : null, version, false, true)
  const [selectedSlot, setSelectedSlot] = useState<string>()
  const write = useWrite(userId, refresh)
  const nextExpiry = [options?.data?.expiresAt, options?.data?.slots[0]?.startsAt]
    .filter((value): value is string => !!value).sort()[0]
  useExpiry(nextExpiry, refresh)

  function book(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const slot = options?.data?.slots.find(value => value.slotId === selectedSlot)
    if (slot) {
      keepSelected(id)
      void write.post<Meetup>(`/v1/deals/${id}/meetups`, { slotId: slot.slotId })
    }
  }

  return <article className="card">
    <ReadResult read={deal} loading="Loading your deal…">
      {item => <>
        <h3>{item.itemTitle}</h3>
        <p>{money(item.amountMinor, item.currency)}</p>
        {item.meetupId ? <ReadResult read={meetup} loading="Loading confirmed meetup…">
          {booking => <>
            <p className="status" role="status">{booking.status === 'confirmed' ? 'Meetup confirmed' : 'Meetup canceled'}</p>
            <p>{booking.venue}<br /><SlotTime slot={booking} /></p>
            <a className="button secondary" href={apiUrl(`/v1/meetups/${booking.id}/calendar.ics`)}>Download calendar file (.ics)</a>
          </>}
        </ReadResult> : <ReadResult read={options} loading="Checking available meetup slots…">
          {available => available.slots.length ? (
            <form onSubmit={book} className={styles.form}>
              <fieldset className={styles.slots} disabled={write.busy}>
                <legend>Available meetup slots</legend>
                {available.slots.map(slot => <label className={styles.slot} key={slot.slotId}>
                  <input type="radio" required name="meetup-slot" value={slot.slotId}
                    checked={selectedSlot === slot.slotId} onChange={() => setSelectedSlot(slot.slotId)} />
                  <span>{slot.venue}<br /><SlotTime slot={slot} /></span>
                </label>)}
              </fieldset>
              {available.expiresAt && <p className="muted">
                Book by <time dateTime={available.expiresAt}>{time(available.expiresAt)} ({demoZone})</time>
              </p>}
              <button className="button" type="submit"
                disabled={write.busy || !available.slots.some(slot => slot.slotId === selectedSlot)}>
                {write.busy ? 'Booking…' : 'Confirm meetup'}
              </button>
            </form>
          ) : <p className="muted">No slots are available. Check again after the seller shares meetup times.</p>}
        </ReadResult>}
      </>}
    </ReadResult>
    <WriteFeedback {...write} />
  </article>
}

export function BuyerWorkspace({ section, onNavigate }: {
  section: string
  onNavigate: (section: string) => void
}) {
  const [version, setVersion] = useState(0)
  const refresh = useCallback(() => setVersion(value => value + 1), [])
  const workspace = useRead<Workspace>('/v1/workspace', version, true, ['overview', 'requests', 'approvals'].includes(section))
  const me = useRead<{ userId: string; role: 'buyer' | 'seller' }>('/v1/me', version, true)
  const [approvalId, setApprovalId] = useState<string | null>(null)
  const [overviewId, setOverviewId] = useState<string | null>(null)
  const [requestId, setRequestId] = useState<string | null>(null)
  const checkedUrl = useRef(false)
  const previousSection = useRef(section)

  useEffect(() => {
    function readApprovalLink() {
      const params = new URLSearchParams(window.location.search)
      const directId = params.get('approvalId')?.toLowerCase() ?? null
      setApprovalId(directId)
      if (!checkedUrl.current && directId && params.get('section') !== 'approvals') onNavigate('approvals')
      checkedUrl.current = true
    }
    readApprovalLink()
    window.addEventListener('popstate', readApprovalLink)
    return () => window.removeEventListener('popstate', readApprovalLink)
  }, [onNavigate])

  useEffect(() => {
    if (previousSection.current === section) return
    previousSection.current = section
    if (section === 'overview') setOverviewId(null)
    refresh()
  }, [section, refresh])

  function openApproval(id: string) {
    setApprovalId(id)
    if (section !== 'approvals') onNavigate('approvals')
    const url = new URL(window.location.href)
    url.searchParams.set('approvalId', id)
    window.history.replaceState(window.history.state, '', url)
  }

  return <ReadResult read={me} loading="Loading your buyer workspace…">
    {identity => {
      if (identity.role !== 'buyer') return <p className="error" role="alert">A buyer session is required.</p>
      if (section === 'new-request') return <NewRequest userId={identity.userId} refresh={refresh} openRequest={id => {
        setRequestId(id)
        onNavigate('requests')
      }} />

      const snapshot = workspace?.data
      const approval = snapshot?.approvals.find(item => item.status === 'pending') ?? snapshot?.approvals[0]
      const overview = section === 'overview'
      const activeApproval = (overview ? overviewId : approvalId) ?? approval?.id

      if (overview) {
        const others = snapshot?.approvals.filter(item => item.status === 'pending') ?? []
        return <section className={`panel ${styles.section}`}>
          <div className={styles.heading}>
            <h2 className="section-title">Chat with your agent</h2>
          </div>
          {others.length > 0 && <button type="button" className="button secondary" onClick={() => onNavigate('approvals')}>
            {others.length} {others.length === 1 ? 'offer is' : 'offers are'} waiting for your decision
          </button>}
          <BuyerChat userId={identity.userId} refresh={refresh}
            renderOffer={id => <ApprovalPanel id={id} userId={identity.userId} version={version} refresh={refresh}
              keepSelected={() => undefined} />}
            renderPayment={id => <PaymentPanel id={id} userId={identity.userId} version={version} refresh={refresh} />}
            renderMeetup={id => <MeetupPanel id={id} userId={identity.userId} version={version} refresh={refresh}
              keepSelected={() => undefined} />} />
        </section>
      }

      return <section className={`panel ${styles.section}`}>
        <div className={styles.heading}>
          <h2 className="section-title">{
            overview ? 'Purchase decision' : section === 'requests' ? 'Your requests' : 'Approvals'
          }</h2>
          <button type="button" className="button secondary" onClick={refresh}>Refresh</button>
        </div>
        {section === 'requests' ? (
          <Requests selectedId={requestId} select={setRequestId} version={version} workspace={workspace}
            openApproval={openApproval} newRequest={() => onNavigate('new-request')} />
        ) : <>
          <ReadResult read={workspace} loading="Loading your approvals…">
            {data => !data.approvals.length && !activeApproval ? (
              <p className="muted">No offers to approve yet. When an offer is ready, review its price and conditions here.</p>
            ) : !overview && data.approvals.length > 0 ? <div className="card-grid">
              {data.approvals.map(item => <button
                type="button" className="button secondary" key={item.id}
                aria-pressed={item.id === activeApproval} onClick={() => openApproval(item.id)}
              >{item.itemTitle} · {approvalStatus[item.status]}</button>)}
            </div> : null}
          </ReadResult>
          {activeApproval && (uuid.test(activeApproval) ? <ApprovalPanel key={activeApproval} id={activeApproval}
            userId={identity.userId} version={version} refresh={refresh}
            keepSelected={overview ? setOverviewId : setApprovalId} /> : <p className="error" role="alert">Invalid approval link.</p>)}
          {overview && snapshot && snapshot.approvals.length > 1 && (
            <button type="button" className="button secondary" onClick={() => onNavigate('approvals')}>View all approvals</button>
          )}
        </>}
      </section>
    }}
  </ReadResult>
}
