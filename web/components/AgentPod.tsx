'use client'

import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import styles from './AgentPod.module.css'

type Actor = 'buyer_agent' | 'seller_agent' | 'buyer' | 'system'
type OfferKind = 'propose' | 'counter' | 'firm'
type AuditEvent = { id: number; at: string; actor: Actor; kind: 'opened' | 'message' | 'offer' | 'closed' | 'approval_requested' | 'decision'; body: Record<string, any>; private: boolean }
type Negotiation = {
  id: string; listingId: string; listingTitle: string; askingMinor: number; sellerName: string
  status: 'open' | 'closed' | 'agreed'; closeReason: string | null
  latestOffer: { kind: OfferKind; actor: 'buyer' | 'seller'; amountMinor: number } | null
  approvalStatus: string | null; lastEventAt: string | null; eventCount: number
}
type Request = { id: string; query: string; budgetMinor: number; status: string }

const zone = 'Asia/Kuala_Lumpur'
const myr = (minor: number) => new Intl.NumberFormat('en-MY', { style: 'currency', currency: 'MYR' }).format(minor / 100)
const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-MY', { timeZone: zone, hour: '2-digit', minute: '2-digit', second: '2-digit' })
const offerLabel: Record<OfferKind, string> = { propose: 'Offer', counter: 'Counter-offer', firm: 'Firm offer' }

function usePoll<T>(path: string | null, ms: number): T | undefined {
  const [data, setData] = useState<T>()
  useEffect(() => {
    setData(undefined)
    if (!path) return
    let stopped = false
    const load = () => api<T>(path).then(value => { if (!stopped) setData(value) }, () => undefined)
    load()
    const timer = setInterval(load, ms)
    return () => { stopped = true; clearInterval(timer) }
  }, [path, ms])
  return data
}

function renderEvent(event: AuditEvent) {
  const time = <time dateTime={event.at}>{clock(event.at)}</time>
  const b = event.body
  switch (event.kind) {
    case 'opened': return <p className={styles.system}>Your agent opened a negotiation · {time}</p>
    case 'closed': return <p className={styles.system}>Negotiation closed — {String(b.reason ?? 'no reason given')} · {time}</p>
    case 'approval_requested': return <p className={styles.system}>Sent to you for approval at {myr(b.amountMinor)} · {time}</p>
    case 'decision': return <p className={styles.system}>You {b.decision === 'yes' ? 'approved' : 'declined'} {myr(b.amountMinor)} · {time}</p>
    case 'offer': return <div className={`${styles.bubble} ${styles.offer}`}>
      <span className={styles.who}>{event.actor === 'buyer_agent' ? 'Your agent' : 'Seller’s agent'} · {offerLabel[b.offerKind as OfferKind]}</span>
      <strong className={styles.price}>{myr(b.amountMinor)}</strong>
      {b.conditions && <span>{String(b.conditions)}</span>}
      <small>Revision {b.revision} · {time}</small>
    </div>
    case 'message': if (event.private) return <div className={`${styles.bubble} ${styles.thought}`}>
      <span className={styles.who}>Your agent’s reasoning · only you can see this</span>
      <span>{String(b.text)}</span><small>{time}</small>
    </div>
    // The buyer agent's safety checks: what it refused, or what made it careful, in the seller's own words.
    if (b.topic === 'guardrail' || b.topic === 'caution') {
      const blocked = b.topic === 'guardrail'
      const [lead, ...reasons] = String(b.text).split(' • ')
      return <div className={`${styles.bubble} ${styles.guard}`} data-tone={blocked ? 'blocked' : 'caution'} role="alert">
        <span className={styles.who}>🛡 Safety guardrail · {blocked ? 'seller blocked' : 'proceeding with care'}</span>
        <strong>{lead.replace(/\.$/, '')}</strong>
        {reasons.length > 0 && <ul>{reasons.map(reason => <li key={reason}>{reason.trim()}</li>)}</ul>}
        <small>{time}</small>
      </div>
    }
    // The protocol envelopes between the agents ("offer.propose" and the like) only repeat the offers, so the conversation skips them.
    if (/^(offer|listing|deal|meetup)\./.test(String(b.topic))) return null
    const seller = event.actor === 'seller_agent'
    return <div className={`${styles.bubble} ${seller ? styles.theirs : styles.mine}`}>
      <span className={styles.who}>{seller ? 'Seller’s agent' : 'Your agent'}</span>
      <span>{String(b.text)}</span><small>{time}</small>
    </div>
  }
}

// Follows one negotiation's recorded conversation. Only events after the last one seen are fetched.
function useEvents(negotiationId: string) {
  const [events, setEvents] = useState<AuditEvent[] | null>(null)
  useEffect(() => {
    setEvents(null)
    let stopped = false
    let after = 0
    const load = async () => {
      if (document.visibilityState === 'hidden') return
      try {
        const { items } = await api<{ items: AuditEvent[] }>(`/v1/negotiations/${negotiationId}/events?after=${after}`)
        if (stopped) return
        if (items.length) {
          after = items[items.length - 1].id
          setEvents(previous => [...(previous ?? []), ...items])
        } else setEvents(previous => previous ?? [])
      } catch { /* keep what we have and try again */ }
    }
    void load()
    const timer = setInterval(load, 2500)
    return () => { stopped = true; clearInterval(timer) }
  }, [negotiationId])
  return events
}

function Conversation({ negotiation, onActivity }: { negotiation: Negotiation; onActivity?: () => void }) {
  const events = useEvents(negotiation.id)
  const count = events?.length ?? 0
  useEffect(() => { if (count) onActivity?.() }, [count, onActivity])
  return <div className={styles.conversation} role="log" aria-live="polite"
    aria-label={`Conversation about ${negotiation.listingTitle} with ${negotiation.sellerName}’s agent`}>
    <p className={styles.system}>Your agent ↔ {negotiation.sellerName}’s agent · {negotiation.listingTitle} · asking {myr(negotiation.askingMinor)}</p>
    {!events && <p className={styles.system}>Loading the conversation…</p>}
    {events?.length === 0 && <p className={styles.system}>The agents have not said anything yet.</p>}
    {events?.map(event => {
      const line = renderEvent(event)
      return line && <div key={event.id} className={styles[event.actor]}>{line}</div>
    })}
    {negotiation.status === 'open' && events && events.length > 0 && <p className={styles.system} role="status">Agents are talking…</p>}
  </div>
}

// Prints the real agent-to-agent conversation for every seller negotiating on this request, live, as chat.
export function NegotiationFeed({ requestId, onActivity }: { requestId: string; onActivity?: () => void }) {
  const negotiations = usePoll<{ items: Negotiation[] }>(`/v1/buyer-requests/${requestId}/negotiations`, 3000)
  const items = negotiations?.items ?? []
  if (negotiations && items.length === 0) return <p className={styles.system}>Waiting for your agent to start talking to sellers…</p>
  return <>{items.map(item => <Conversation key={item.id} negotiation={item} onActivity={onActivity} />)}</>
}
