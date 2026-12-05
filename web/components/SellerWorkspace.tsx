'use client'

import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, api, apiUrl } from '../lib/api'
import { kualaLumpurInstant, rmToMinor, sellerTimeZone } from './seller-inputs'
import styles from './SellerWorkspace.module.css'

type Listing = {
  id: string
  title: string
  status: 'draft' | 'published' | 'sold' | 'archived'
  revision: number
  askingMinor: number
  currency: string
}
type Deal = {
  id: string
  itemTitle: string
  amountMinor: number
  currency: string
  meetupId: string | null
}
type Workspace = { role: 'buyer' | 'seller'; listings: Listing[]; deals: Deal[] }
type Agent = { id: string; name: string; role: 'buyer' | 'seller' }
type TimeWindow = { venue: string; startsAt: string; endsAt: string; timeZone: string }
type Slot = TimeWindow & { id: string }
type Meetup = TimeWindow & { status: 'confirmed' | 'canceled'; cancelReason: string | null }
type Notification = {
  id: string
  meetupId: string
  kind: 'meetup.confirmed' | 'meetup.canceled'
  createdAt: string
  readAt: string | null
  unread: boolean
}

type ReadState<T> = { data?: T; error?: string; loading: boolean }
type Mutation = {
  path: string
  method: 'POST' | 'PATCH'
  body: object
  scope?: string
  complete: () => void
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'The request failed. Please try again.'
}

async function readPages<T>(path: string, init?: RequestInit): Promise<T[]> {
  const items: T[] = []
  let cursor: string | null = null
  do {
    const page: { items: T[]; nextCursor: string | null } = await api(
      `${path}?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, init,
    )
    items.push(...page.items)
    cursor = page.nextCursor
  } while (cursor)
  return items
}

function useSellerRead<T>(path: string | null, refresh: number, read = api<T>): ReadState<T> {
  const [state, setState] = useState<ReadState<T> & { path: string | null }>({ path: null, loading: false })
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    const { signal } = controller
    setState(previous => ({ path, data: previous.path === path ? previous.data : undefined, loading: true }))
    void read(path, { signal }).then(data => {
      if (!signal.aborted) setState({ path, data, loading: false })
    }).catch(error => {
      if (!signal.aborted) setState(previous => ({ ...previous, path, error: errorMessage(error), loading: false }))
    })
    return () => controller.abort()
  }, [path, refresh, read])
  return state.path === path ? state : { loading: Boolean(path) }
}

function ReadFeedback({ state }: { state: ReadState<unknown> }) {
  return <>
    {state.loading && <p className="muted" role="status">Loading…</p>}
    {state.error && <p className="error" role="alert">{state.error}</p>}
  </>
}

function price(amountMinor: number, currency: string) {
  return new Intl.NumberFormat('en-MY', { style: 'currency', currency }).format(amountMinor / 100)
}

function localTime(instant: string, timeZone = sellerTimeZone) {
  return new Intl.DateTimeFormat('en-MY', { dateStyle: 'medium', timeStyle: 'short', timeZone })
    .format(new Date(instant))
}

function TimeWindowDetails({ window }: { window: TimeWindow }) {
  return <dl>
    <dt>Venue</dt><dd>{window.venue}</dd>
    <dt>Starts</dt><dd><time dateTime={window.startsAt}>{localTime(window.startsAt, window.timeZone)}</time></dd>
    <dt>Ends</dt><dd><time dateTime={window.endsAt}>{localTime(window.endsAt, window.timeZone)}</time></dd>
    <dt>Time zone</dt><dd>{window.timeZone}</dd>
  </dl>
}

function MeetupDetails({ id, refresh }: { id: string; refresh: number }) {
  const meetup = useSellerRead<Meetup>(`/v1/meetups/${id}`, refresh)
  return <>
    <ReadFeedback state={meetup} />
    {meetup.data && <>
      <p className="status">{meetup.data.status === 'confirmed' ? 'Confirmed' : 'Canceled'}</p>
      <TimeWindowDetails window={meetup.data} />
      {meetup.data.cancelReason && <p>Cancellation reason: {meetup.data.cancelReason}</p>}
      <a className="button secondary" href={apiUrl(`/v1/meetups/${id}/calendar.ics`)}>Download calendar file (.ics)</a>
    </>}
  </>
}

export function SellerWorkspace({ section, onNavigate }: { section: string; onNavigate: (section: string) => void }) {
  const [refresh, setRefresh] = useState(0)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [retryWrite, setRetryWrite] = useState<(() => void) | null>(null)
  const [openNotification, setOpenNotification] = useState<string | null>(null)
  const writing = useRef(false)

  const needsWorkspace = ['overview', 'listings', 'meetups'].includes(section)
  const needsAgent = section === 'new-listing' || section === 'slots'
  const workspace = useSellerRead<Workspace>(needsWorkspace ? '/v1/workspace' : null, refresh)
  const agents = useSellerRead<{ items: Agent[] }>(needsAgent ? '/v1/agents' : null, refresh)
  const agent = agents.data?.items.find(item => item.role === 'seller')
  const slotPath = agent ? `/v1/agents/${agent.id}/meetup-slots` : null
  const slots = useSellerRead(section === 'slots' ? slotPath : null, refresh, readPages<Slot>)
  const inbox = useSellerRead(section === 'inbox' ? '/v1/notifications' : null, refresh, readPages<Notification>)
  const reload = () => setRefresh(value => value + 1)
  const disabled = busy || Boolean(retryWrite)

  function mutate({ path, method, body, scope, complete }: Mutation) {
    if (writing.current || retryWrite) return
    const storageKey = `seller-write:${method}:${scope ?? path}`
    const payload = JSON.stringify(body)
    let key = ''

    function clearKey() {
      try {
        sessionStorage.removeItem(storageKey)
      } catch {
        // Storage can be disabled. The in-memory key is enough for this submission.
      }
    }

    async function send() {
      if (writing.current) return
      writing.current = true
      setBusy(true)
      setError('')
      setNotice('')
      try {
        if (!key) {
          key = crypto.randomUUID()
          try {
            key = sessionStorage.getItem(storageKey) || key
            // Keep the draft floor in memory while preserving the key across reloads in this tab.
            sessionStorage.setItem(storageKey, key)
          } catch {
            // The retry button still uses the key held by this submission.
          }
        }
        await api(path, { method, body: payload, headers: { 'Idempotency-Key': key } })
        clearKey()
        setRetryWrite(null)
        complete()
        reload()
      } catch (failure) {
        const rejected = failure instanceof ApiError && failure.status >= 400 && failure.status < 500
          && ![401, 403, 408, 429].includes(failure.status)
        if (rejected) {
          clearKey()
          setRetryWrite(null)
          reload()
        } else {
          setRetryWrite(() => () => void send())
        }
        setError(failure instanceof ApiError && failure.code === 'IDEMPOTENCY_CONFLICT'
          ? 'The previous submission used different details. Review the saved records before starting a new action.'
          : errorMessage(failure))
      } finally {
        writing.current = false
        setBusy(false)
      }
    }
    void send()
  }

  function saveDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!agent) return
    const form = event.currentTarget
    const fields = new FormData(form)
    const askingMinor = rmToMinor(String(fields.get('asking')))
    const floorMinor = rmToMinor(String(fields.get('floor')))
    setNotice('')
    if (askingMinor === null || floorMinor === null || floorMinor > askingMinor) {
      setError('Enter positive RM amounts with up to two decimal places and a floor at or below the asking price. The maximum is RM21,474,836.47.')
      return
    }
    mutate({
      path: '/v1/listings', scope: `listing-draft:${agent.id}`, method: 'POST',
      body: {
        agentId: agent.id,
        title: String(fields.get('title')).trim(),
        description: String(fields.get('description')).trim(),
        category: String(fields.get('category')).trim() || null,
        location: String(fields.get('location')).trim() || null,
        askingMinor, floorMinor, currency: 'MYR',
      },
      complete: () => {
        form.reset()
        setNotice('Draft saved. Publish it from your listings when it is ready.')
        onNavigate('listings')
      },
    })
  }

  function saveSlot(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!slotPath) return
    const form = event.currentTarget
    const fields = new FormData(form)
    const startsAt = kualaLumpurInstant(String(fields.get('startsAt')))
    const endsAt = kualaLumpurInstant(String(fields.get('endsAt')))
    setNotice('')
    if (!startsAt || !endsAt || Date.parse(endsAt) <= Date.parse(startsAt)) {
      setError('Enter valid Kuala Lumpur times with an end after the start.')
      return
    }
    mutate({
      path: slotPath, method: 'POST',
      body: { venue: String(fields.get('venue')).trim(), startsAt, endsAt, timeZone: sellerTimeZone },
      complete: () => {
        form.reset()
        setNotice('Meetup slot saved.')
      },
    })
  }

  const listings = workspace.data?.listings
  const deals = workspace.data?.deals
  const labels: Record<string, string> = {
    overview: 'Seller overview', listings: 'Your listings', 'new-listing': 'Create listing draft',
    slots: 'Meetup slots', meetups: 'Your meetups', inbox: 'Notifications',
  }

  return <section className="panel" aria-labelledby="seller-section-title">
    <div className={styles.heading}>
      <h2 className="section-title" id="seller-section-title">{labels[section]}</h2>
      <button type="button" className="button secondary" onClick={reload}>Refresh</button>
    </div>
    {busy && <p className="muted" role="status">Submitting…</p>}
    {notice && <p className="status" role="status">{notice}</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {retryWrite && <button type="button" className="button secondary" disabled={busy} onClick={retryWrite}>
      Retry last submission
    </button>}

    {needsWorkspace && <ReadFeedback state={workspace} />}
    {needsAgent && <ReadFeedback state={agents} />}
    {needsAgent && agents.data && !agent && <p className="muted">Your account has no seller agent.</p>}

    {section === 'overview' && listings && deals && <div className="card-grid">
      <article className="card">
        <h3>Inventory</h3>
        <p>{listings.filter(item => item.status === 'published').length} published · {listings.filter(item => item.status === 'draft').length} drafts</p>
        <button type="button" className="button secondary" onClick={() => onNavigate('listings')}>View listings</button>
      </article>
      <article className="card">
        <h3>Deals</h3>
        <p>{deals.length} {deals.length === 1 ? 'deal' : 'deals'}</p>
        <button type="button" className="button secondary" onClick={() => onNavigate('meetups')}>View meetups</button>
      </article>
      <article className="card">
        <h3>Availability</h3>
        <button type="button" className="button secondary" onClick={() => onNavigate('slots')}>Manage meetup slots</button>
      </article>
    </div>}

    {section === 'listings' && listings && (listings.length === 0
      ? <p className="muted">You have no listings yet.</p>
      : <div className="card-grid">{listings.map(listing => <article className="card" key={listing.id}>
        <h3>{listing.title}</h3>
        <p>{price(listing.askingMinor, listing.currency)}</p>
        <p className={styles.listingStatus}><span className="status">{listing.status}</span></p>
        {listing.status === 'draft' && <button type="button" className="button" disabled={disabled}
          onClick={() => mutate({
            path: `/v1/listings/${listing.id}/publish`, method: 'POST',
            body: { expectedRevision: listing.revision },
            complete: () => setNotice('Listing published.'),
          })}>Publish listing</button>}
      </article>)}</div>)}

    {section === 'new-listing' && agent && <form className={styles.form} onSubmit={saveDraft}>
      <fieldset className="card" disabled={disabled}>
        <legend>Listing details</legend>
        <label className="field">Title<input name="title" required maxLength={120} /></label>
        <label className="field">Description<textarea name="description" maxLength={3000} /></label>
        <label className="field">Category<input name="category" maxLength={120} /></label>
        <label className="field">Location<input name="location" maxLength={120} /></label>
        <label className="field">Asking price (RM)<input name="asking" inputMode="decimal" required /></label>
        <label className="field">Private minimum price (RM)
          <input name="floor" inputMode="decimal" required autoComplete="off" aria-describedby="seller-floor-help" />
        </label>
        <p className="muted" id="seller-floor-help">Your minimum is visible to you and your seller agent.</p>
        <button className="button" type="submit">Save draft</button>
      </fieldset>
    </form>}

    {section === 'slots' && <>
      {agent && <form className={styles.form} onSubmit={saveSlot}>
        <fieldset className="card" disabled={disabled}>
          <legend>Add availability in Kuala Lumpur (UTC+08:00)</legend>
          <label className="field">Venue<input name="venue" required maxLength={120} /></label>
          <label className="field">Starts<input name="startsAt" type="datetime-local" required /></label>
          <label className="field">Ends<input name="endsAt" type="datetime-local" required /></label>
          <button className="button" type="submit">Save slot</button>
        </fieldset>
      </form>}
      <ReadFeedback state={slots} />
      {slots.data && (slots.data.length === 0
        ? <p className="muted">You have no meetup slots yet.</p>
        : <div className="card-grid">{[...slots.data]
          .sort((left, right) => left.startsAt.localeCompare(right.startsAt))
          .map(slot => <article className="card" key={slot.id}>
            <TimeWindowDetails window={slot} />
            <p>Slot ID <code className={styles.slotId}>{slot.id}</code></p>
          </article>)}</div>)}
    </>}

    {section === 'meetups' && deals && (deals.length === 0
      ? <p className="muted">You have no deals with meetups to arrange yet.</p>
      : <div className="card-grid">{deals.map(deal => <article className="card" key={deal.id}>
        <h3>{deal.itemTitle}</h3>
        <p>{price(deal.amountMinor, deal.currency)}</p>
        {deal.meetupId ? <MeetupDetails id={deal.meetupId} refresh={refresh} />
          : <p className="muted">Awaiting a meetup booking.</p>}
      </article>)}</div>)}

    {section === 'inbox' && <>
      <ReadFeedback state={inbox} />
      {inbox.data && (inbox.data.length === 0
        ? <p className="muted">Your inbox is empty.</p>
        : <div className="card-grid">{inbox.data.map(notification => <article className="card" key={notification.id}>
          <h3>{notification.kind === 'meetup.confirmed' ? 'Meetup confirmed' : 'Meetup canceled'}</h3>
          <p><time dateTime={notification.createdAt}>{localTime(notification.createdAt)}</time></p>
          <p className="status">{notification.unread ? 'Unread' : 'Read'}</p>
          <div className={styles.actions}>
            {notification.unread && <button type="button" className="button secondary" disabled={disabled}
              onClick={() => mutate({
                path: `/v1/notifications/${notification.id}`, method: 'PATCH',
                body: { read: true }, complete: () => setNotice('Notification marked as read.'),
              })}>Mark as read</button>}
            <button type="button" className="button secondary" aria-expanded={openNotification === notification.id}
              onClick={() => setOpenNotification(id => id === notification.id ? null : notification.id)}>
              {openNotification === notification.id ? 'Hide meetup details' : 'View meetup details'}
            </button>
          </div>
          {openNotification === notification.id && <MeetupDetails id={notification.meetupId} refresh={refresh} />}
        </article>)}</div>)}
    </>}
  </section>
}
