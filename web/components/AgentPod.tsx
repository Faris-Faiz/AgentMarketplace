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

function ago(iso: string | null, now: number) {
  if (!iso) return 'no activity yet'
  const seconds = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000))
  return seconds < 5 ? 'just now' : seconds < 60 ? `${seconds}s ago` : seconds < 3600 ? `${Math.round(seconds / 60)}m ago` : `${Math.round(seconds / 3600)}h ago`
}

function stage(n: Negotiation) {
  if (n.status === 'agreed') return { label: 'Deal agreed', tone: 'good' }
  if (n.status === 'closed') return { label: n.approvalStatus === 'declined' ? 'You declined' : 'Closed', tone: 'idle' }
  if (n.approvalStatus === 'pending') return { label: 'Offer ready for you', tone: 'attention' }
  return { label: 'Negotiating', tone: 'live' }
}

function Trail({ negotiation, onClose }: { negotiation: Negotiation; onClose: () => void }) {
  const result = usePoll<{ items: AuditEvent[] }>(`/v1/negotiations/${negotiation.id}/events`, 2500)
  const events = result?.items

  function download() {
    const blob = new Blob([JSON.stringify({ negotiation, events }, null, 2)], { type: 'application/json' })
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = `audit-${negotiation.id}.json`
    link.click()
    URL.revokeObjectURL(link.href)
  }

  return <section className={`card ${styles.trail}`} aria-label={`Audit trail for ${negotiation.listingTitle}`}>
    <header className={styles.trailHeader}>
      <div>
        <h3>{negotiation.listingTitle}</h3>
        <p className="muted">Your agent ↔ {negotiation.sellerName}’s agent · asking {myr(negotiation.askingMinor)}</p>
      </div>
      <div className={styles.trailActions}>
        <button type="button" className="button secondary" onClick={download} disabled={!events}>Export audit (JSON)</button>
        <button type="button" className="button secondary" onClick={onClose}>Close</button>
      </div>
    </header>
    <ol className={styles.log} role="log" aria-live="polite">
      {!events && <li className="muted">Loading the conversation…</li>}
      {events?.length === 0 && <li className="muted">No activity recorded yet.</li>}
      {events?.map(event => <li key={event.id} className={styles[event.actor]}>{renderEvent(event)}</li>)}
    </ol>
    <p className={styles.footnote}>Recorded by the platform. Entries can’t be edited or deleted. Times are {zone}.</p>
  </section>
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
    return <>
      <div className={`${styles.bubble} ${styles.mine}`}>
        <span className={styles.who}>Your agent · {String(b.topic)}</span>
        <span>{String(b.text)}</span><small>{time}</small>
      </div>
      {b.reply && <div className={`${styles.bubble} ${styles.theirs}`}>
        <span className={styles.who}>Seller’s agent</span><span>{String(b.reply)}</span>
      </div>}
    </>
  }
}

export function AgentPod() {
  const requests = usePoll<{ items: Request[] }>('/v1/buyer-requests', 6000)
  const [picked, setPicked] = useState<string | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer) }, [])

  const chats = usePoll<{ items: { requestId: string | null }[] }>('/v1/chats', 10000)
  const saved = chats?.items.find(chat => chat.requestId)?.requestId ?? null
  const items = requests?.items ?? []
  const request = items.find(item => item.id === picked) ?? items.find(item => item.id === saved) ?? items[0]
  const negotiations = usePoll<{ items: Negotiation[] }>(request ? `/v1/buyer-requests/${request.id}/negotiations` : null, 3000)
  const matches = usePoll<{ items: unknown[] }>(request ? `/v1/buyer-requests/${request.id}/matches` : null, 6000)
  const agents = negotiations?.items ?? []
  const open = agents.find(item => item.id === openId)
  const live = agents.filter(item => item.status === 'open').length
  const best = agents.flatMap(item => item.latestOffer?.actor === 'seller' ? [item.latestOffer.amountMinor] : []).sort((a, b) => a - b)[0]

  if (!requests) return <p className="muted">Loading your agents…</p>
  if (!request) return <section className="panel"><p className="muted">No agents are working yet. Tell your agent what you want in the Chat tab and they’ll appear here.</p></section>

  return <section className={`panel ${styles.pod}`}>
    <div className={styles.heading}>
      <h2 className="section-title">Agent pod</h2>
      {items.length > 1 && <label className={styles.picker}>Request
        <select value={request.id} onChange={event => { setPicked(event.target.value); setOpenId(null) }}>
          {items.map(item => <option key={item.id} value={item.id}>{item.query} · up to {myr(item.budgetMinor)}</option>)}
        </select>
      </label>}
    </div>

    <article className={`card ${styles.lead}`}>
      <span className={styles.avatar} aria-hidden="true">◎</span>
      <div>
        <h3>Lead agent · “{request.query}”</h3>
        <p>{!negotiations ? 'Checking in…' : agents.length === 0
          ? (matches && matches.items.length === 0 ? 'Scanning listings for a match…' : 'Found matches. Briefing negotiators…')
          : `${agents.length} ${agents.length === 1 ? 'agent' : 'agents'} negotiating (${live} still live)${best ? ` · best seller price ${myr(best)} against your ${myr(request.budgetMinor)} budget` : ''}.`}</p>
      </div>
    </article>

    <ul className={styles.grid}>
      {agents.map(agent => {
        const s = stage(agent)
        return <li key={agent.id}>
          <button type="button" className={`${styles.agent} ${styles[s.tone]}`} aria-pressed={agent.id === openId}
            onClick={() => setOpenId(agent.id === openId ? null : agent.id)}>
            <span className={styles.avatar} aria-hidden="true">{agent.sellerName.charAt(0).toUpperCase()}</span>
            <span className={styles.body}>
              <strong>{agent.listingTitle}</strong>
              <span className="muted">vs {agent.sellerName}’s agent</span>
              <span className={styles.status}><i aria-hidden="true" />{s.label}</span>
              <span>{agent.latestOffer
                ? `${agent.latestOffer.actor === 'seller' ? 'Seller' : 'You'} · ${offerLabel[agent.latestOffer.kind]} ${myr(agent.latestOffer.amountMinor)}`
                : `Asking ${myr(agent.askingMinor)} · no offers yet`}</span>
              <small>{agent.eventCount} {agent.eventCount === 1 ? 'entry' : 'entries'} · {ago(agent.lastEventAt, now)}</small>
            </span>
          </button>
        </li>
      })}
    </ul>
    {negotiations && agents.length === 0 && <p className="muted">Negotiating agents will appear here as soon as they start talking to sellers.</p>}

    {open ? <Trail key={open.id} negotiation={open} onClose={() => setOpenId(null)} />
      : agents.length > 0 && <p className="muted">Select an agent to read its full conversation with the seller.</p>}
  </section>
}
