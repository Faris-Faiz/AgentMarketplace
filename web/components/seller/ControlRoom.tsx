'use client'

import { useEffect, useRef, useState } from 'react'
import { api } from '../../lib/api'
import { price, useSellerRead } from '../../lib/seller-data'
import type { Desk } from '../../lib/seller-data'
import { phaseLabel, phaseOf, transcript, turnOf } from '../../lib/seller-metrics'
import type { Conversation, InventoryListing, Offer, Phase } from '../../lib/seller-metrics'
import styles from '../SellerDesk.module.css'
import { Chip, PhaseChip } from './ui'

const previewLimit = 12

function useOffers(conversation: Conversation | undefined, enabled = true) {
  // Refetch only when the conversation actually moved, not on every poll.
  const stamp = conversation ? conversation.offerCount * 10 + (conversation.status === 'open' ? 0 : 1) + (conversation.approvalStatus ? 2 : 0) : 0
  return useSellerRead<{ items: Offer[] }>(conversation && enabled ? `/v1/negotiations/${conversation.id}/offers?limit=100` : null, stamp)
}

type AuditEvent = {
  id: number; at: string; actor: 'buyer_agent' | 'seller_agent' | 'buyer' | 'system'
  kind: 'opened' | 'message' | 'offer' | 'closed' | 'approval_requested' | 'decision'
  body: Record<string, any>; private: boolean
}

/** Follows a negotiation's event log live: only events after the last one seen are fetched, every 2.5 seconds. */
function useEvents(negotiationId: string) {
  const [events, setEvents] = useState<AuditEvent[] | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    setEvents(null)
    setError('')
    let stopped = false
    let after = 0
    const load = async () => {
      if (document.visibilityState === 'hidden') return
      try {
        const { items } = await api<{ items: AuditEvent[] }>(`/v1/negotiations/${negotiationId}/events?after=${after}`)
        if (stopped) return
        setError('')
        if (items.length) {
          after = items[items.length - 1].id
          setEvents(previous => [...(previous ?? []), ...items])
        } else setEvents(previous => previous ?? [])
      } catch (caught) {
        if (!stopped) setError(caught instanceof Error ? caught.message : 'Could not load the conversation.')
      }
    }
    void load()
    const timer = setInterval(load, 2500)
    return () => { stopped = true; clearInterval(timer) }
  }, [negotiationId])
  return { events, error }
}

const offerWord: Record<string, string> = { propose: 'Offer', counter: 'Counter-offer', firm: 'Firm offer' }
const clock = (instant: string) => new Intl.DateTimeFormat('en-MY', { timeStyle: 'medium', timeZone: 'Asia/Kuala_Lumpur' }).format(new Date(instant))

function EventLine({ event }: { event: AuditEvent }) {
  const body = event.body
  const time = <time dateTime={event.at}>{clock(event.at)}</time>
  const mine = event.actor === 'seller_agent'
  if (event.kind === 'opened') return <p className={styles.systemNote}>The buyer's agent opened this conversation · {time}</p>
  if (event.kind === 'closed') return <p className={styles.systemNote} data-tone="grey">Closed: {String(body.reason ?? 'no reason given')} · {time}</p>
  if (event.kind === 'approval_requested') return <p className={styles.systemNote}>Final terms sent to the buyer for approval at {price(body.amountMinor)} · {time}</p>
  if (event.kind === 'decision') return <p className={styles.systemNote} data-tone={body.decision === 'yes' ? 'green' : 'grey'}>
    The buyer {body.decision === 'yes' ? 'approved' : 'declined'} {price(body.amountMinor)} · {time}</p>
  const who = event.actor === 'buyer_agent' ? 'Buyer agent' : 'Your agent'
  if (event.kind === 'offer') return <div className={styles.line} data-side={mine ? 'seller' : 'buyer'}>
    <small>{who} · {offerWord[body.offerKind] ?? 'Offer'} · {time}</small>
    <div className={styles.bubble}><span className={styles.amount}>{price(body.amountMinor)}</span>{body.conditions && <span>{String(body.conditions)}</span>}</div>
  </div>
  if (body.topic === 'guardrail' || body.topic === 'caution') return <p className={styles.systemNote} data-tone={body.topic === 'guardrail' ? 'grey' : undefined}>
    🛡 The buyer's safety guardrail {body.topic === 'guardrail' ? 'blocked this conversation' : 'flagged something'}: {String(body.text)} · {time}</p>
  // The protocol envelopes between the agents only repeat the offers, so the conversation skips them.
  if (/^(offer|listing|deal|meetup)\./.test(String(body.topic))) return null
  return <div className={styles.line} data-side={mine ? 'seller' : 'buyer'}>
    <small>{who}{event.private ? ' · reasoning only you can see' : ''} · {time}</small>
    <div className={styles.bubble} style={event.private ? { borderStyle: 'dashed', fontStyle: 'italic' } : undefined}>{String(body.text)}</div>
  </div>
}

function PriceMeter({ conversation, listing }: { conversation: Conversation; listing: InventoryListing | undefined }) {
  const offer = conversation.lastOffer
  if (!offer || !listing) return null
  const low = listing.floorMinor
  const high = listing.askingMinor
  const span = Math.max(1, high - low)
  const position = Math.min(100, Math.max(0, 100 * (offer.amountMinor - low) / span))
  const below = offer.amountMinor < low
  return <span style={{ display: 'block' }}>
    <span className={styles.priceMeter} role="img"
      aria-label={`Latest ${price(offer.amountMinor)}, between your minimum ${price(low)} and asking ${price(high)}`}>
      <i style={{ left: `${position}%` }} /><small>Min {price(low)}</small><small>Ask {price(high)}</small>
    </span>
    {below && <Chip tone="red">Below your minimum</Chip>}
  </span>
}

function Lane({ conversation, listing, selected, preview, onSelect }: {
  conversation: Conversation; listing: InventoryListing | undefined; selected: boolean; preview: boolean; onSelect: () => void
}) {
  const offers = useOffers(conversation, preview)
  const messages = transcript(offers.data?.items ?? [], price).slice(-2)
  const initials = conversation.counterpartAlias.split(' ')[1] ?? '?'
  return <button type="button" className={styles.lane} aria-pressed={selected} onClick={onSelect}>
    <span className={styles.laneHead}>
      <span className={styles.avatar} aria-hidden="true">{initials.slice(0, 2)}</span>
      <span className={styles.laneWho}><strong>Seller agent {initials}</strong><span>talking to {conversation.counterpartAlias}</span></span>
    </span>
    <span className={styles.laneItem}>{conversation.itemTitle}</span>
    <span><PhaseChip phase={phaseOf(conversation)} /></span>
    <PriceMeter conversation={conversation} listing={listing} />
    {messages.length > 0 && <span className={styles.mini}>{messages.map(message =>
      <span key={message.id} className={styles.miniMsg} data-side={message.side}>{message.headline}</span>)}</span>}
    <span className={styles.turn}>{turnOf(conversation)}</span>
  </button>
}

function initialsOf(conversation: Conversation) {
  return (conversation.counterpartAlias.split(' ')[1] ?? '?').slice(0, 2)
}

function expiry(instant: string) {
  return new Intl.DateTimeFormat('en-MY', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(instant))
}

function ThreadRow({ conversation, selected, unread, preview, onSelect }: {
  conversation: Conversation; selected: boolean; unread: boolean; preview: boolean; onSelect: () => void
}) {
  const offers = useOffers(conversation, preview)
  const last = transcript(offers.data?.items ?? [], price).at(-1)
  const fallback = conversation.lastOffer
    ? `${conversation.lastOffer.actor === 'buyer' ? 'Buyer' : 'Agent'}: ${price(conversation.lastOffer.amountMinor)}` : 'No messages yet'
  return <button type="button" className={styles.thread} aria-pressed={selected} onClick={onSelect}>
    <span className={styles.avatar} aria-hidden="true">{initialsOf(conversation)}</span>
    <span className={styles.threadText}>
      <span className={styles.threadTop}><strong>{conversation.counterpartAlias}</strong>
        {unread && <span className={styles.unread} aria-label="New messages" />}</span>
      <span className={styles.threadItem}>{conversation.itemTitle}</span>
      <span className={styles.threadPreview}>{last ? `${last.side === 'buyer' ? 'Buyer' : 'Agent'}: ${last.headline}` : fallback}</span>
    </span>
    <PhaseChip phase={phaseOf(conversation)} />
  </button>
}

function Thread({ conversation, listing, onBack, onNavigate }: {
  conversation: Conversation; listing: InventoryListing | undefined; onBack: () => void; onNavigate: (section: string) => void
}) {
  const offers = useOffers(conversation)
  const feed = useEvents(conversation.id)
  const phase = phaseOf(conversation)
  const body = useRef<HTMLDivElement>(null)
  const last = offers.data?.items.at(-1)
  const agentTurn = phase === 'negotiating' && conversation.lastOffer?.actor === 'buyer'
  useEffect(() => {
    body.current?.scrollTo({ top: body.current.scrollHeight })
  }, [conversation.id, feed.events?.length, phase])

  return <section className={styles.chatPane} aria-label={`Conversation with ${conversation.counterpartAlias}`}>
    <header className={styles.chatHead}>
      <button type="button" className={styles.backButton} onClick={onBack} aria-label="Back to all conversations">←</button>
      <span className={styles.avatar} aria-hidden="true">{initialsOf(conversation)}</span>
      <div className={styles.chatTitle}>
        <strong>{conversation.counterpartAlias}</strong>
        <span>{conversation.itemTitle} · asking {price(conversation.askingMinor)}{listing && ` · your minimum ${price(listing.floorMinor)}`}</span>
      </div>
      <PhaseChip phase={phase} />
    </header>
    <div className={styles.chatBody} ref={body} role="log" aria-live="polite">
      {!feed.events && !feed.error && <p className="muted" role="status">Loading conversation…</p>}
      {feed.error && <p className="error" role="alert">{feed.error}</p>}
      <p className={styles.systemNote}>Your seller agent is negotiating on your behalf within your price range.</p>
      {feed.events?.length === 0 && <p className={styles.systemNote}>Nothing has been said yet.</p>}
      {feed.events?.map(event => <EventLine key={event.id} event={event} />)}
      {agentTurn && <div className={styles.line} data-side="seller" role="status">
        <small>Your agent</small><div className={styles.bubble}><span className={styles.typing} aria-label="Your agent is writing a reply"><i /><i /><i /></span></div></div>}
      {phase === 'negotiating' && !agentTurn && conversation.lastOffer && <p className={styles.systemNote}>Waiting for the buyer's agent to respond.</p>}
      {phase === 'awaiting-approval' && <p className={styles.systemNote}>Final terms sent. The buyer must approve the exact terms before anything is agreed.
        {last && ` Offer valid until ${expiry(last.expiresAt)}.`}</p>}
      {phase === 'won' && <p className={styles.systemNote} data-tone="green">Deal agreed{last && ` at ${price(last.amountMinor)}`}. Next step: book the handover.{' '}
        <button type="button" className={styles.linkButton} onClick={() => onNavigate('logistics')}>Open logistics</button></p>}
      {phase === 'closed' && <p className={styles.systemNote} data-tone="grey">Conversation closed{conversation.closeReason ? `: ${conversation.closeReason}` : '.'}</p>}
    </div>
    <footer className={styles.chatFoot}>You're watching this conversation. Your agent replies automatically; your minimum price is never shown to the buyer.</footer>
  </section>
}

export function ControlRoom({ desk, live, onLive, onNavigate }: {
  desk: Desk; live: boolean; onLive: (value: boolean) => void; onNavigate: (section: string) => void
}) {
  const [filter, setFilter] = useState<'all' | Phase>('all')
  const [view, setView] = useState<'chat' | 'cards'>('chat')
  const [picked, setPicked] = useState<string | null>(null)
  const [threadOpen, setThreadOpen] = useState(false)
  // How many messages the seller has seen in each thread, to flag new ones.
  const seen = useRef(new Map<string, number>())
  const listings = new Map(desk.listings.map(item => [item.id, item]))
  const counts: Record<Phase, number> = { negotiating: 0, 'awaiting-approval': 0, won: 0, closed: 0 }
  for (const item of desk.conversations) counts[phaseOf(item)]++
  const visible = desk.conversations.filter(item => filter === 'all' || phaseOf(item) === filter)
  const selected = desk.conversations.find(item => item.id === picked) ?? visible[0]
  const active = counts.negotiating + counts['awaiting-approval']
  if (selected && view === 'chat' && (threadOpen || window.matchMedia('(min-width: 901px)').matches)) {
    seen.current.set(selected.id, selected.offerCount)
  }
  const isUnread = (item: Conversation) => item.id !== selected?.id && item.offerCount > (seen.current.get(item.id) ?? item.offerCount)

  return <>
    <div className={styles.pageHead}>
      <div>
        <h2>Buyer conversations</h2>
        <p>{active === 0 ? 'No agents are negotiating right now.' : `${active} seller ${active === 1 ? 'agent is' : 'agents are'} talking to buyers.`} One agent works each buyer conversation.</p>
      </div>
      <div className={styles.row}>
        <div className={styles.row} role="group" aria-label="View">
          <button type="button" className={`button ${view === 'chat' ? '' : 'secondary'}`} aria-pressed={view === 'chat'} onClick={() => setView('chat')}>Chat</button>
          <button type="button" className={`button ${view === 'cards' ? '' : 'secondary'}`} aria-pressed={view === 'cards'} onClick={() => setView('cards')}>Cards</button>
        </div>
        <label className={styles.toggle}><input type="checkbox" checked={live} onChange={event => onLive(event.target.checked)} />
          <span className={styles.liveDot} data-off={!live} aria-hidden="true" />Live updates</label>
      </div>
    </div>
    <div className={styles.toolbar} role="group" aria-label="Filter conversations">
      {(['all', 'negotiating', 'awaiting-approval', 'won', 'closed'] as const).map(key =>
        <button key={key} type="button" className={`button ${filter === key ? '' : 'secondary'}`} aria-pressed={filter === key}
          onClick={() => setFilter(key)}>
          {key === 'all' ? `All (${desk.conversations.length})` : `${phaseLabel[key]} (${counts[key]})`}
        </button>)}
    </div>
    {desk.conversations.length === 0
      ? <p className={styles.empty}>No buyer agents have contacted you yet. When one does, its conversation appears here.</p>
      : view === 'chat'
        ? <div className={styles.messenger} data-thread={threadOpen}>
          <div className={styles.threadList} role="list" aria-label="Conversations">{visible.map((item, index) =>
            <div role="listitem" key={item.id}><ThreadRow conversation={item} selected={selected?.id === item.id} unread={isUnread(item)}
              preview={index < previewLimit} onSelect={() => { setPicked(item.id); setThreadOpen(true) }} /></div>)}
            {visible.length === 0 && <p className={styles.empty} style={{ padding: 14 }}>No conversations in this state.</p>}
          </div>
          {selected ? <Thread conversation={selected} listing={listings.get(selected.listingId)} onBack={() => setThreadOpen(false)} onNavigate={onNavigate} />
            : <p className={styles.empty}>No conversation selected.</p>}
        </div>
        : <div className={styles.lanes}>{visible.map((item, index) =>
          <Lane key={item.id} conversation={item} listing={listings.get(item.listingId)} preview={index < previewLimit}
            selected={false} onSelect={() => { setPicked(item.id); setThreadOpen(true); setView('chat') }} />)}
          {visible.length === 0 && <p className={styles.empty}>No conversations in this state.</p>}
        </div>}
  </>
}
