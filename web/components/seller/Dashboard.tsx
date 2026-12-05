'use client'

import { price } from '../../lib/seller-data'
import type { Desk } from '../../lib/seller-data'
import { sellerStats, skuOf } from '../../lib/seller-metrics'
import styles from '../SellerDesk.module.css'
import { BarList, Tile } from './ui'

export function Dashboard({ desk, name, onNavigate }: { desk: Desk; name: string; onNavigate: (section: string) => void }) {
  const stats = sellerStats(desk.listings, desk.deals, desk.conversations)
  const c = stats.conversations
  const attention: { tone: 'warn' | 'info' | 'ok'; text: string; to: string; action: string }[] = []
  if (c['awaiting-approval']) attention.push({ tone: 'info', to: 'conversations', action: 'View',
    text: `${c['awaiting-approval']} ${c['awaiting-approval'] === 1 ? 'buyer is' : 'buyers are'} reviewing your final terms` })
  if (stats.awaitingMeetup) attention.push({ tone: 'warn', to: 'logistics', action: 'Arrange',
    text: `${stats.awaitingMeetup} agreed ${stats.awaitingMeetup === 1 ? 'deal needs' : 'deals need'} a meetup booked` })
  if (stats.outOfStock.length) attention.push({ tone: 'warn', to: 'inventory', action: 'Restock',
    text: `${stats.outOfStock.length} published ${stats.outOfStock.length === 1 ? 'product is' : 'products are'} out of stock` })
  if (stats.lowStock.length) attention.push({ tone: 'warn', to: 'inventory', action: 'Review',
    text: `${stats.lowStock.length} ${stats.lowStock.length === 1 ? 'product is' : 'products are'} at or below the reorder level` })
  if (stats.drafts) attention.push({ tone: 'info', to: 'assistant', action: 'Ask the assistant',
    text: `${stats.drafts} ${stats.drafts === 1 ? 'draft is' : 'drafts are'} not visible to buyers yet` })
  const recent = desk.conversations.slice(0, 5)

  return <>
    <div className={styles.pageHead}>
      <div><h2>Welcome back, {name}</h2><p>Your store at a glance. Figures update as your agents trade.</p></div>
      <div className={styles.row}>
        <button type="button" className="button secondary" onClick={() => onNavigate('conversations')}>Open agent control room</button>
        <button type="button" className="button" onClick={() => onNavigate('assistant')}>Import products with CSV</button>
      </div>
    </div>

    <div className={styles.tiles}>
      <Tile accent label="Revenue" value={price(stats.revenueMinor)}
        note={stats.deals ? `${stats.deals} ${stats.deals === 1 ? 'deal' : 'deals'} closed` : 'No deals closed yet'} />
      <Tile label="Win rate" value={stats.winRatePct === null ? '–' : `${stats.winRatePct}%`}
        note={`${c.won} won of ${c.won + c.closed} concluded`} />
      <Tile label="Avg. discount" value={stats.averageDiscountPct === null ? '–' : `${stats.averageDiscountPct}%`}
        note="Final price below asking" />
      <Tile label="Active conversations" value={c.negotiating + c['awaiting-approval']}
        note={`${c.total} ${c.total === 1 ? 'conversation' : 'conversations'} in total`} />
      <Tile label="Units in stock" value={stats.unitsInStock} note={`${price(stats.stockValueMinor)} at asking prices`} />
      <Tile label="Listings" value={stats.published} note={`${stats.drafts} ${stats.drafts === 1 ? 'draft' : 'drafts'} waiting`} />
    </div>

    <div className={styles.grid2}>
      <section className={styles.panel} aria-labelledby="attn">
        <div className={styles.panelHead}><h3 id="attn">Needs your attention</h3></div>
        {attention.length === 0
          ? <p className={styles.empty}>Nothing needs you right now. Your agents are handling it.</p>
          : <ul className={styles.attention}>{attention.map(item => <li key={item.text} data-tone={item.tone === 'warn' ? 'warn' : undefined}>
            <span>{item.text}</span>
            <button type="button" className={styles.linkButton} onClick={() => onNavigate(item.to)}>{item.action}</button>
          </li>)}</ul>}
      </section>

      <section className={styles.panel} aria-labelledby="funnel">
        <div className={styles.panelHead}><h3 id="funnel">Conversation pipeline</h3>
          <button type="button" className={styles.linkButton} onClick={() => onNavigate('conversations')}>Open</button></div>
        <BarList items={[
          { label: 'Negotiating', value: c.negotiating, display: String(c.negotiating) },
          { label: 'Awaiting buyer approval', value: c['awaiting-approval'], display: String(c['awaiting-approval']), tone: 'orange' },
          { label: 'Deal agreed', value: c.won, display: String(c.won), tone: 'green' },
          { label: 'Closed without a deal', value: c.closed, display: String(c.closed), tone: 'grey' },
        ]} />
      </section>
    </div>

    <div className={styles.grid2}>
      <section className={styles.panel} aria-labelledby="cats">
        <div className={styles.panelHead}><h3 id="cats">Stock value by category</h3>
          <button type="button" className={styles.linkButton} onClick={() => onNavigate('inventory')}>Inventory</button></div>
        {stats.byCategory.length === 0 ? <p className={styles.empty}>Publish products to see stock value.</p>
          : <BarList items={stats.byCategory.map(entry => ({
            label: `${entry.category} (${entry.units})`, value: entry.valueMinor, display: price(entry.valueMinor),
          }))} />}
      </section>

      <section className={styles.panel} aria-labelledby="recent">
        <div className={styles.panelHead}><h3 id="recent">Latest agent activity</h3></div>
        {recent.length === 0 ? <p className={styles.empty}>No buyer has started a conversation yet.</p>
          : <ul className={styles.attention}>{recent.map(item => <li key={item.id}>
            <span><strong>{item.counterpartAlias}</strong> · {item.itemTitle}
              {item.lastOffer && <> · {price(item.lastOffer.amountMinor)}</>}</span>
            <button type="button" className={styles.linkButton} onClick={() => onNavigate('conversations')}>View</button>
          </li>)}</ul>}
      </section>
    </div>

    {(stats.lowStock.length > 0 || stats.outOfStock.length > 0) && <section className={styles.panel} aria-labelledby="reorder">
      <div className={styles.panelHead}><h3 id="reorder">Reorder list</h3></div>
      <ul className={styles.attention}>{[...stats.outOfStock, ...stats.lowStock].slice(0, 6).map(item => <li key={item.id} data-tone="warn">
        <span>{item.title}{skuOf(item) && <> · {skuOf(item)}</>}</span>
        <strong>{item.attributes.stock ?? 1} left</strong>
      </li>)}</ul>
    </section>}
  </>
}
