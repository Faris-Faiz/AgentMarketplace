'use client'

import { price } from '../../lib/seller-data'
import type { Desk } from '../../lib/seller-data'
import { phaseOf, sellerStats, skuOf } from '../../lib/seller-metrics'
import styles from '../SellerDesk.module.css'
import { PhaseChip } from './ui'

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
  const recent = desk.conversations.slice(0, 6)
  const active = c.negotiating + c['awaiting-approval']
  const reorder = [...stats.outOfStock, ...stats.lowStock].slice(0, 4)
  const categories = stats.byCategory.slice(0, 5)
  const topValue = Math.max(1, ...categories.map(entry => entry.valueMinor))
  // Urgent items first; only the top three stay visible.
  const ordered = [...attention].sort((x, y) => Number(y.tone === 'warn') - Number(x.tone === 'warn'))
  const shown = ordered.slice(0, 3)
  const rest = ordered.slice(3)
  const row = (item: typeof attention[number]) => <li key={item.text} data-tone={item.tone}>
    <span>{item.text}</span>
    <button type="button" className={styles.attnAction} onClick={() => onNavigate(item.to)}>{item.action}</button>
  </li>

  return <>
    <div className={styles.pageHead}>
      <div><h2>{name}</h2><p>Store overview</p></div>
      <div className={styles.row}>
        <button type="button" className="button secondary" onClick={() => onNavigate('assistant')}>Add products</button>
        <button type="button" className="button" onClick={() => onNavigate('conversations')}>Negotiations</button>
      </div>
    </div>

    <dl className={styles.kpis}>
      <div><dt>Revenue</dt><dd>{price(stats.revenueMinor)}</dd>
        <dd className={styles.kpiNote}>{stats.deals ? `${stats.deals} ${stats.deals === 1 ? 'deal' : 'deals'} closed` : 'No deals yet'}</dd></div>
      <div><dt>Active negotiations</dt><dd>{active}</dd>
        <dd className={styles.kpiNote}>{c['awaiting-approval']} awaiting approval</dd></div>
      <div><dt>Win rate</dt><dd>{stats.winRatePct === null ? '-' : `${stats.winRatePct}%`}</dd>
        <dd className={styles.kpiNote}>{stats.averageDiscountPct === null ? 'No concluded deals' : `${stats.averageDiscountPct}% avg. discount`}</dd></div>
      <div><dt>Units in stock</dt><dd>{stats.unitsInStock}</dd>
        <dd className={styles.kpiNote}>{stats.published} listed, {stats.drafts} {stats.drafts === 1 ? 'draft' : 'drafts'}</dd></div>
    </dl>

    <div className={styles.split}>
      <section aria-labelledby="neg">
        <div className={styles.sectionHead}><h3 id="neg">Latest negotiations</h3>
          <button type="button" className={styles.linkButton} onClick={() => onNavigate('conversations')}>View all</button></div>
        <p className={styles.pipeline}>
          <span><b>{c.negotiating}</b> negotiating</span>
          <span><b>{c['awaiting-approval']}</b> awaiting approval</span>
          <span><b>{c.won}</b> agreed</span>
          <span><b>{c.closed}</b> closed</span>
        </p>
        {recent.length === 0 ? <p className={styles.empty}>No buyer has started a conversation yet.</p>
          : <ul className={styles.feed}>{recent.map(item => <li key={item.id}>
            <div><strong>{item.counterpartAlias}</strong><span>{item.itemTitle}</span></div>
            <div className={styles.feedEnd}>
              {item.lastOffer && <span className={styles.feedPrice}>{price(item.lastOffer.amountMinor)}</span>}
              <PhaseChip phase={phaseOf(item)} />
            </div>
          </li>)}</ul>}
      </section>

      <section aria-labelledby="attn">
        <div className={styles.sectionHead}><h3 id="attn">To do</h3>
          {attention.length > 0 && <span className={styles.count}>{attention.length}</span>}</div>
        {attention.length === 0 ? <p className={styles.empty}>Nothing needs you. Your agents are handling it.</p> : <>
          <ul className={styles.todo}>{shown.map(row)}</ul>
          {rest.length > 0 && <details className={styles.more}>
            <summary>{rest.length} more</summary>
            <ul className={styles.todo}>{rest.map(row)}</ul>
          </details>}
        </>}
      </section>
    </div>

    <section aria-labelledby="inv" className={styles.invBlock}>
      <div className={styles.sectionHead}><h3 id="inv">Inventory</h3>
        <button type="button" className={styles.linkButton} onClick={() => onNavigate('inventory')}>Manage</button></div>
      <div className={styles.invGrid}>
        <div>
          <h4 className={styles.subhead}>Stock value by category</h4>
          {categories.length === 0 ? <p className={styles.empty}>Publish products to see stock value.</p>
            : <ul className={styles.cats}>{categories.map(entry => <li key={entry.category}>
              <span className={styles.catName}>{entry.category}</span>
              <span className={styles.catUnits}>{entry.units} units</span>
              <span className={styles.catValue}>{price(entry.valueMinor)}</span>
              <i style={{ width: `${Math.max(2, Math.round(100 * entry.valueMinor / topValue))}%` }} />
            </li>)}</ul>}
        </div>
        <div>
          <h4 className={styles.subhead}>Running low</h4>
          {reorder.length === 0 ? <p className={styles.empty}>Stock levels look healthy.</p>
            : <ul className={styles.feed}>{reorder.map(item => <li key={item.id}>
              <div><strong>{item.title}</strong>{skuOf(item) && <span>{skuOf(item)}</span>}</div>
              <div className={styles.feedEnd}><span className={styles.stockLeft} data-out={(item.attributes.stock ?? 1) === 0}>
                {item.attributes.stock ?? 1} left</span></div>
            </li>)}</ul>}
        </div>
      </div>
    </section>
  </>
}
