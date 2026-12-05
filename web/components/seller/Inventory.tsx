'use client'

import { useState } from 'react'
import { csvCell } from '../../lib/csv'
import { api } from '../../lib/api'
import { errorMessage, price, write } from '../../lib/seller-data'
import type { Desk } from '../../lib/seller-data'
import { reorderLevelOf, skuOf, stockOf, stockState } from '../../lib/seller-metrics'
import type { InventoryListing } from '../../lib/seller-metrics'
import styles from '../SellerDesk.module.css'
import { Chip, StockChip } from './ui'

function StockEditor({ listing, onSaved, onError }: { listing: InventoryListing; onSaved: () => void; onError: (message: string) => void }) {
  const current = stockOf(listing)
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const editable = listing.status === 'draft' || listing.status === 'published'
  if (!editable) return <span>{current}</span>
  const shown = draft ?? String(current)
  const parsed = /^\d{1,7}$/.test(shown) ? Number(shown) : null

  async function save(next: number) {
    setSaving(true)
    try {
      await write(`/v1/listings/${listing.id}/inventory`, 'PUT', { stock: next })
      setDraft(null)
      onSaved()
    } catch (error) {
      onError(errorMessage(error))
    } finally {
      setSaving(false)
    }
  }
  return <div className={styles.stepper}>
    <button type="button" aria-label={`Decrease stock of ${listing.title}`} disabled={saving || current === 0 || draft !== null}
      onClick={() => void save(current - 1)}>−</button>
    <input inputMode="numeric" aria-label={`Stock of ${listing.title}`} value={shown} disabled={saving}
      onChange={event => setDraft(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter' && parsed !== null && parsed !== current) void save(parsed) }} />
    <button type="button" aria-label={`Increase stock of ${listing.title}`} disabled={saving || draft !== null}
      onClick={() => void save(current + 1)}>+</button>
    {draft !== null && <button type="button" className={styles.save} disabled={saving || parsed === null || parsed === current}
      onClick={() => parsed !== null && void save(parsed)}>Save</button>}
  </div>
}

export function Inventory({ desk, onNavigate }: { desk: Desk; onNavigate: (section: string) => void }) {
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('all')
  const [lowOnly, setLowOnly] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [publishing, setPublishing] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)

  const shown = desk.listings.filter(item => {
    const text = `${item.title} ${skuOf(item) ?? ''} ${item.category ?? ''}`.toLowerCase()
    if (query && !text.includes(query.trim().toLowerCase())) return false
    if (status !== 'all' && item.status !== status) return false
    if (lowOnly && !['low', 'out'].includes(stockState(item))) return false
    return true
  })

  async function publish(item: InventoryListing) {
    setPublishing(item.id)
    setError('')
    try {
      await write(`/v1/listings/${item.id}/publish`, 'POST', { expectedRevision: item.revision })
      setNotice(`${item.title} is now live for buyers.`)
      desk.reload()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setPublishing(null)
    }
  }

  async function remove(item: InventoryListing) {
    if (!confirm(`Delete “${item.title}”? Buyers will no longer see it.`)) return
    setDeleting(item.id)
    setError('')
    setNotice('')
    try {
      await api(`/v1/listings/${item.id}`, { method: 'DELETE', headers: { 'Idempotency-Key': crypto.randomUUID() } })
      setNotice(`${item.title} was deleted.`)
      desk.reload()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setDeleting(null)
    }
  }

  function exportCsv() {
    const header = 'sku,title,category,location,status,price,min_price,stock,reorder_level,description'
    const lines = desk.listings.map(item => [
      skuOf(item), item.title, item.category, item.location, item.status, item.askingMinor / 100, item.floorMinor / 100,
      stockOf(item), reorderLevelOf(item), item.description,
    ].map(csvCell).join(','))
    const url = URL.createObjectURL(new Blob([[header, ...lines].join('\n') + '\n'], { type: 'text/csv' }))
    const link = Object.assign(document.createElement('a'), { href: url, download: 'inventory.csv' })
    link.click()
    URL.revokeObjectURL(url)
  }

  return <>
    <div className={styles.pageHead}>
      <div><h2>Inventory</h2><p>{desk.listings.length} {desk.listings.length === 1 ? 'product' : 'products'}. Stock changes never reset a buyer's pending approval.</p></div>
      <div className={styles.row}>
        <button type="button" className="button secondary" onClick={exportCsv} disabled={!desk.listings.length}>Export CSV</button>
        <button type="button" className="button secondary" onClick={() => onNavigate('new-listing')}>Add one product</button>
        <button type="button" className="button" onClick={() => onNavigate('assistant')}>Import CSV</button>
      </div>
    </div>
    {error && <p className="error" role="alert">{error}</p>}
    {notice && <p className="status" role="status">{notice}</p>}
    <div className={styles.toolbar}>
      <input type="search" aria-label="Search inventory" placeholder="Search by name, SKU or category" value={query}
        onChange={event => setQuery(event.target.value)} />
      <select aria-label="Filter by status" value={status} onChange={event => setStatus(event.target.value)}>
        <option value="all">All statuses</option><option value="published">Published</option>
        <option value="draft">Drafts</option><option value="sold">Sold</option>
      </select>
      <label className={styles.toggle}><input type="checkbox" checked={lowOnly} onChange={event => setLowOnly(event.target.checked)} />Low or out of stock</label>
    </div>
    {desk.listings.length === 0 ? <p className={styles.empty}>No products yet. Upload a CSV to the assistant to fill your catalogue in one go.</p>
      : <div className={styles.tableWrap}><table className={styles.table}>
        <thead><tr><th>Product</th><th>Status</th><th className={styles.num}>Asking</th><th className={styles.num}>Minimum</th>
          <th className={styles.num}>Stock</th><th>Health</th><th><span className={styles.srOnly}>Actions</span></th></tr></thead>
        <tbody>{shown.map(item => <tr key={item.id}>
          <td className={styles.titleCell}>{item.title}<span className={styles.sku}>{skuOf(item) ?? 'No SKU'}{item.category ? ` · ${item.category}` : ''}</span></td>
          <td data-label="Status"><Chip tone={item.status === 'published' ? 'green' : item.status === 'draft' ? 'orange' : 'grey'}>{item.status}</Chip></td>
          <td className={styles.num} data-label="Asking">{price(item.askingMinor)}</td>
          <td className={styles.num} data-label="Minimum">{price(item.floorMinor)}</td>
          <td className={styles.num} data-label="Stock"><StockEditor listing={item} onSaved={desk.reload} onError={setError} /></td>
          <td data-label="Health"><StockChip listing={item} /></td>
          <td className={styles.actionsCell}><div className={styles.row}>
            {item.status === 'draft' && <button type="button" className="button secondary" disabled={publishing === item.id}
              onClick={() => void publish(item)}>Publish</button>}
            <button type="button" className={styles.quietDanger} disabled={deleting === item.id}
              aria-label={`Delete ${item.title}`} onClick={() => void remove(item)}>Delete</button>
          </div></td>
        </tr>)}</tbody>
      </table>{shown.length === 0 && <p className={styles.empty} style={{ padding: '0 14px' }}>No products match these filters.</p>}</div>}
  </>
}
