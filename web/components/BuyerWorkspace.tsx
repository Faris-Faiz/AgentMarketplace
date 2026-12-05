'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { api, ApiError, apiUrl } from '../lib/api'
import styles from './BuyerWorkspace.module.css'
import { BuyerChat } from './BuyerChat'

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
  const wallet = useRead<{ enabled: boolean; card: { brand: string; last4: string } | null }>('/v1/wallet', version)
  const saved = wallet && 'data' in wallet ? wallet.data?.card : null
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

  async function paySaved() {
    await write.post(`/v1/deals/${id}/pay-saved`, {})
  }

  async function pay() {
    const session = await write.post<{ url: string | null }>(`/v1/deals/${id}/payment-session`, {})
    if (session?.url) {
      setRedirecting(true)
      window.location.assign(session.url)
    }
  }

  return <article className="card">
    <ReadResult read={read} loading="Checking payment…">
      {payment => !payment.enabled ? <>
        <h3>Agentic checkout <span className="acp-tag">ACP</span></h3>
        <p className="error" role="alert">Payments are not set up on this platform, so this deal cannot be paid yet. Ask the platform owner to configure Stripe.</p>
      </> : payment.status === 'paid' ? (
        <>
          <h3>Agentic checkout <span className="acp-tag">ACP</span></h3>
          <p className="status" role="status">Paid {money(payment.amountMinor, payment.currency)}. Your agent completed checkout.</p>
        </>
      ) : <>
        <h3>Agentic checkout <span className="acp-tag">ACP</span></h3>
        <p>Your agent has opened checkout for exactly the {money(payment.amountMinor, payment.currency)} you approved. Confirm and it pays on your behalf.</p>
        {saved && <>
          <button type="button" className="button" disabled={write.busy || redirecting || checking} onClick={paySaved}>
            {write.busy ? 'Paying…' : `Confirm and pay ${money(payment.amountMinor, payment.currency)}`}
          </button>
          <p className="muted">Charged to your saved {saved.brand.toUpperCase()} ending {saved.last4}. Or <button type="button" className="linkish" disabled={write.busy || redirecting || checking} onClick={pay}>use a different card on Stripe’s page</button>.</p>
        </>}
        {!saved && <>
          <button type="button" className="button" disabled={write.busy || redirecting || checking} onClick={pay}>
            {checking ? 'Confirming payment…' : redirecting ? 'Opening checkout…' : `Confirm and pay ${money(payment.amountMinor, payment.currency)}`}
          </button>
          <p className="muted">You pay on Stripe’s checkout page and we never see your card details. Save a card in the sidebar to skip this next time.</p>
        </>}
        {new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search).has('payCanceled') &&
          <p className="muted">Checkout was canceled. You can try again whenever you’re ready.</p>}
      </>}
    </ReadResult>
    <WriteFeedback {...write} />
  </article>
}

type DeliveryInfo = {
  status: 'requested' | 'shipped' | 'delivered'; automatic: boolean; courier: string | null; trackingNumber: string | null
  address: { recipient: string; line1: string; line2: string; city: string; state: string; postcode: string }
}

// How the item reaches the buyer: shipped to their saved address, or handed over at a meetup.
function FulfilmentPanel({ id, userId, version, refresh, children }: {
  id: string; userId: string; version: number; refresh: () => void; children: ReactNode
}) {
  const delivery = useRead<DeliveryInfo | null>(`/v1/deals/${id}/delivery`, version, true)
  const home = useRead<{ line1: string } | null>('/v1/address', version)
  const write = useWrite(userId, refresh)
  const info = delivery && 'data' in delivery ? delivery.data : undefined
  if (info) {
    const steps = ['requested', 'shipped', 'delivered'] as const
    const labels = { requested: 'Waiting for the seller to ship', shipped: 'On its way', delivered: 'Delivered' }
    return <article className="card">
      <h3>Delivery</h3>
      <p>{info.automatic ? 'Your agent arranged delivery automatically. ' : ''}Shipping to {info.address.recipient}, {info.address.line1}{info.address.line2 ? `, ${info.address.line2}` : ''}, {info.address.city} {info.address.postcode}.</p>
      <ol className="steps" aria-label="Delivery progress">
        {steps.map(step => <li key={step} aria-current={step === info.status ? 'step' : undefined}
          style={{ fontWeight: step === info.status ? 700 : 400, opacity: steps.indexOf(step) <= steps.indexOf(info.status) ? 1 : .5 }}>{labels[step]}</li>)}
      </ol>
      {info.trackingNumber && <p>{info.courier} tracking number <strong>{info.trackingNumber}</strong></p>}
      {info.status === 'shipped' && <button type="button" className="button" disabled={write.busy}
        onClick={() => void write.post(`/v1/deals/${id}/delivery/received`, {})}>I received it</button>}
      <WriteFeedback {...write} />
    </article>
  }
  const hasAddress = home && 'data' in home && !!home.data
  return <>
    {children}
    {delivery && <article className="card">
      <h3>Prefer delivery?</h3>
      {hasAddress
        ? <><p>Have the seller ship this to your saved address instead of meeting up.</p>
          <button type="button" className="button secondary" disabled={write.busy}
            onClick={() => void write.post(`/v1/deals/${id}/delivery`, {})}>Deliver to my address</button></>
        : <p className="muted">Set a delivery address in the sidebar to have items delivered instead.</p>}
      <WriteFeedback {...write} />
    </article>}
  </>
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
  const workspace = useRead<Workspace>('/v1/workspace', version, true, ['overview', 'approvals'].includes(section))
  const me = useRead<{ userId: string; role: 'buyer' | 'seller' }>('/v1/me', version, true)
  const [approvalId, setApprovalId] = useState<string | null>(null)
  const [overviewId, setOverviewId] = useState<string | null>(null)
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
      const snapshot = workspace?.data
      const approval = snapshot?.approvals.find(item => item.status === 'pending') ?? snapshot?.approvals[0]
      const overview = section === 'overview'
      const activeApproval = (overview ? overviewId : approvalId) ?? approval?.id

      if (overview) {
        const others = snapshot?.approvals.filter(item => item.status === 'pending') ?? []
        return <section className={`panel ${styles.section} ${styles.fillSection}`}>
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
            renderMeetup={id => <FulfilmentPanel id={id} userId={identity.userId} version={version} refresh={refresh}>
              <MeetupPanel id={id} userId={identity.userId} version={version} refresh={refresh} keepSelected={() => undefined} />
            </FulfilmentPanel>} />
        </section>
      }

      return <section className={`panel ${styles.section}`}>
        <div className={styles.heading}>
          <h2 className="section-title">Approvals</h2>
          <button type="button" className="button secondary" onClick={refresh}>Refresh</button>
        </div>
        <>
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
        </>
      </section>
    }}
  </ReadResult>
}
