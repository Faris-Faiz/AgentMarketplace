'use client'

import { apiUrl } from '../../lib/api'
import { price, readPages, useSellerRead } from '../../lib/seller-data'
import type { Desk } from '../../lib/seller-data'
import { skuOf, stockOf, stockState } from '../../lib/seller-metrics'
import type { Deal } from '../../lib/seller-metrics'
import styles from '../SellerDesk.module.css'
import { Chip, Tile } from './ui'

type Meetup = { venue: string; startsAt: string; endsAt: string; timeZone: string; status: 'confirmed' | 'canceled'; cancelReason: string | null }
type Slot = { id: string; startsAt: string }

function when(instant: string, timeZone: string) {
  return new Intl.DateTimeFormat('en-MY', { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(instant))
}

function Handover({ deal, buyer, onNavigate }: { deal: Deal; buyer: string | undefined; onNavigate: (section: string) => void }) {
  const meetup = useSellerRead<Meetup>(deal.meetupId ? `/v1/meetups/${deal.meetupId}` : null, 0)
  return <article className={styles.handover}>
    <div>
      <h4>{deal.itemTitle}</h4>
      <p>{price(deal.amountMinor)}{buyer ? ` · ${buyer}` : ''}</p>
    </div>
    <div>
      {!deal.meetupId && <p>No time chosen yet. The buyer books from the slots you offer.</p>}
      {deal.meetupId && meetup.loading && !meetup.data && <p role="status">Loading meetup…</p>}
      {meetup.error && <p className="error" role="alert">{meetup.error}</p>}
      {meetup.data && <dl><dt>Where</dt><dd>{meetup.data.venue}</dd><dt>When</dt>
        <dd><time dateTime={meetup.data.startsAt}>{when(meetup.data.startsAt, meetup.data.timeZone)}</time></dd></dl>}
    </div>
    <div className={styles.row}>
      {deal.meetupId
        ? <><Chip tone="green">Handover booked</Chip>
          <a className="button secondary" href={apiUrl(`/v1/meetups/${deal.meetupId}/calendar.ics`)}>Add to calendar</a></>
        : <><Chip tone="orange">Needs a meetup</Chip>
          <button type="button" className="button secondary" onClick={() => onNavigate('slots')}>Offer slots</button></>}
    </div>
  </article>
}

export function Logistics({ desk, onNavigate }: { desk: Desk; onNavigate: (section: string) => void }) {
  const slots = useSellerRead(desk.agent ? `/v1/agents/${desk.agent.id}/meetup-slots` : null, 0, readPages<Slot>)
  const upcoming = (slots.data ?? []).filter(slot => Date.parse(slot.startsAt) > Date.now()).length
  const awaiting = desk.deals.filter(deal => !deal.meetupId)
  const buyerFor = new Map(desk.conversations.filter(item => item.dealId).map(item => [item.dealId, item.counterpartAlias]))
  const reorder = desk.listings.filter(item => ['low', 'out'].includes(stockState(item)))
  const ordered = [...desk.deals].sort((a, b) => Number(Boolean(a.meetupId)) - Number(Boolean(b.meetupId)))

  return <>
    <div className={styles.pageHead}>
      <div><h2>Orders &amp; logistics</h2><p>Every agreed deal through to a booked handover.</p></div>
      <button type="button" className="button secondary" onClick={() => onNavigate('slots')}>Manage availability</button>
    </div>
    <div className={styles.steps}>
      <Tile label="Deals agreed" value={desk.deals.length} note="Buyer approved the exact terms" />
      <Tile label="Need a meetup" value={awaiting.length} note={awaiting.length ? 'Waiting on the buyer to pick a slot' : 'All deals have a time'} />
      <Tile label="Handovers booked" value={desk.deals.length - awaiting.length} note="Calendar files available" />
      <Tile label="Open slots" value={slots.data ? upcoming : '–'} note="Upcoming times you offer buyers" />
    </div>
    <section aria-labelledby="handovers" className={styles.panel} style={{ marginBottom: 14 }}>
      <div className={styles.panelHead}><h3 id="handovers">Handovers</h3></div>
      {ordered.length === 0 ? <p className={styles.empty}>No agreed deals yet. When a buyer approves terms, the handover appears here.</p>
        : <div className={styles.handovers}>{ordered.map(deal =>
          <Handover key={deal.id} deal={deal} buyer={buyerFor.get(deal.id)} onNavigate={onNavigate} />)}</div>}
    </section>
    {reorder.length > 0 && <section aria-labelledby="reorder" className={styles.panel}>
      <div className={styles.panelHead}><h3 id="reorder">Inbound stock to arrange</h3>
        <button type="button" className={styles.linkButton} onClick={() => onNavigate('inventory')}>Update stock</button></div>
      <ul className={styles.attention}>{reorder.map(item => <li key={item.id} data-tone="warn">
        <span>{item.title}{skuOf(item) && <> · {skuOf(item)}</>}</span><strong>{stockOf(item)} left</strong></li>)}</ul>
    </section>}
  </>
}
