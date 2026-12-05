'use client'

import { useEffect, useRef, useState } from 'react'
import type { DragEvent, FormEvent, ReactNode } from 'react'
import { csvTemplate, parseListingCsv } from '../../lib/csv'
import type { ParsedCsv } from '../../lib/csv'
import { errorMessage, price, write } from '../../lib/seller-data'
import type { Desk } from '../../lib/seller-data'
import { applyRow, planImport } from '../../lib/seller-import'
import type { PlannedRow, RowResult } from '../../lib/seller-import'
import { findListing, phaseOf, sellerStats, skuOf, stockOf } from '../../lib/seller-metrics'
import styles from '../SellerDesk.module.css'

type ImportJob = {
  fileName: string
  parsed: ParsedCsv
  planned: PlannedRow[]
  batchId: string
  publish: boolean
  phase: 'preview' | 'running' | 'done' | 'cancelled'
  done: number
  results: RowResult[]
}
type PublishJob = { ids: string[]; phase: 'confirm' | 'running' | 'done' | 'cancelled'; done: number; failed: string[] }
type Message =
  | { id: number; from: 'seller'; kind: 'text'; text: string }
  | { id: number; from: 'agent'; kind: 'text'; body: ReactNode }
  | { id: number; from: 'agent'; kind: 'import'; job: ImportJob }
  | { id: number; from: 'agent'; kind: 'publish'; job: PublishJob }

type NewMessage = Message extends infer M ? (M extends { id: number } ? Omit<M, 'id'> : never) : never

const maxFileBytes = 1_000_000
const suggestions = ['How are sales going?', "What's low on stock?", 'Publish my drafts', 'How are my agents doing?']

function downloadTemplate() {
  const url = URL.createObjectURL(new Blob([csvTemplate], { type: 'text/csv' }))
  const link = Object.assign(document.createElement('a'), { href: url, download: 'product-template.csv' })
  link.click()
  URL.revokeObjectURL(url)
}

function Link({ to, onNavigate, children }: { to: string; onNavigate: (section: string) => void; children: ReactNode }) {
  return <button type="button" className={styles.linkButton} onClick={() => onNavigate(to)}>{children}</button>
}

export function Assistant({ desk, onNavigate }: { desk: Desk; onNavigate: (section: string) => void }) {
  const nextId = useRef(1)
  const deskRef = useRef(desk)
  deskRef.current = desk
  const [messages, setMessages] = useState<Message[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const log = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  function push(message: NewMessage): number {
    const id = nextId.current++
    setMessages(list => [...list, { ...message, id } as Message])
    return id
  }
  const say = (body: ReactNode) => push({ from: 'agent', kind: 'text', body })
  function patchImport(id: number, change: Partial<ImportJob>) {
    setMessages(list => list.map(item => item.id === id && item.kind === 'import' ? { ...item, job: { ...item.job, ...change } } : item))
  }
  function patchPublish(id: number, change: Partial<PublishJob>) {
    setMessages(list => list.map(item => item.id === id && item.kind === 'publish' ? { ...item, job: { ...item.job, ...change } } : item))
  }

  const greeted = useRef(false)
  useEffect(() => {
    if (greeted.current) return
    greeted.current = true
    say(<>
      <p>Hi, I'm your store assistant. I can fill your catalogue from a spreadsheet, check stock and sales, and keep an eye on your buyer agents.</p>
      <p>Attach a product CSV with the paperclip, or drop it here. Need a format? Download the template.</p>
      <div className={styles.row}><button type="button" className="button secondary" onClick={downloadTemplate}>Download CSV template</button></div>
    </>)
    // The greeting is added once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight })
  }, [messages])

  async function readFile(file: File) {
    push({ from: 'seller', kind: 'text', text: `Uploaded ${file.name}` })
    if (file.size > maxFileBytes) return say('That file is over 1 MB. Split it into smaller files of up to 500 products each.')
    if (!/\.(csv|txt)$/i.test(file.name) && !file.type.startsWith('text/')) {
      return say('I can only read CSV files. In Excel or Sheets, choose Save as, then CSV.')
    }
    const parsed = parseListingCsv(await file.text())
    if (parsed.fatal) {
      return say(<><p>{parsed.fatal}</p><div className={styles.row}><button type="button" className="button secondary" onClick={downloadTemplate}>Download CSV template</button></div></>)
    }
    const planned = planImport(parsed.rows, deskRef.current.listings)
    push({ from: 'agent', kind: 'import', job: {
      fileName: file.name, parsed, planned, batchId: crypto.randomUUID().slice(0, 8), publish: true,
      phase: planned.length ? 'preview' : 'cancelled', done: 0, results: [],
    } })
  }

  async function runImport(id: number, job: ImportJob, publish: boolean, only?: PlannedRow[]) {
    const agent = deskRef.current.agent
    if (!agent) return say('Your account has no seller agent, so I cannot create listings.')
    const todo = only ?? job.planned
    const carried = only ? job.results.filter(result => result.outcome !== 'failed') : []
    const results: RowResult[] = [...carried]
    setBusy(true)
    patchImport(id, { phase: 'running', publish, done: carried.length, results })
    let streak = 0
    for (const planned of todo) {
      const result = await applyRow(planned, job.batchId, agent.id, publish)
      results.push(result)
      streak = result.outcome === 'failed' ? streak + 1 : 0
      patchImport(id, { done: results.length, results: [...results] })
      if (streak >= 3) break
    }
    const skipped = todo.length - (results.length - carried.length)
    for (const planned of todo.slice(todo.length - skipped)) {
      results.push({ line: planned.row.line, title: planned.row.title, outcome: 'failed', published: false, error: 'Skipped after repeated failures.' })
    }
    patchImport(id, { phase: 'done', done: results.length, results: [...results] })
    setBusy(false)
    deskRef.current.reload()
  }

  async function runPublish(id: number, job: PublishJob) {
    setBusy(true)
    patchPublish(id, { phase: 'running' })
    const failed: string[] = []
    let done = 0
    for (const listingId of job.ids) {
      const listing = deskRef.current.listings.find(item => item.id === listingId)
      try {
        if (!listing) throw new Error('Listing not found.')
        await write(`/v1/listings/${listing.id}/publish`, 'POST', { expectedRevision: listing.revision }, `pub-${listing.id}-${listing.revision}`)
      } catch (error) {
        failed.push(`${listing?.title ?? listingId}: ${errorMessage(error)}`)
      }
      patchPublish(id, { done: ++done })
    }
    patchPublish(id, { phase: 'done', failed })
    setBusy(false)
    deskRef.current.reload()
  }

  async function restock(needle: string, amount: number, mode: 'add' | 'set') {
    const listing = findListing(deskRef.current.listings, needle)
    if (!listing) return say(`I couldn't find an unsold product matching "${needle}". Try its SKU.`)
    const next = mode === 'add' ? stockOf(listing) + amount : amount
    setBusy(true)
    try {
      await write(`/v1/listings/${listing.id}/inventory`, 'PUT', { stock: next })
      say(`Done. ${listing.title}${skuOf(listing) ? ` (${skuOf(listing)})` : ''} now has ${next} in stock.`)
      deskRef.current.reload()
    } catch (error) {
      say(`I couldn't update the stock: ${errorMessage(error)}`)
    } finally {
      setBusy(false)
    }
  }

  function respond(raw: string) {
    const text = raw.trim().toLowerCase()
    const { listings, deals, conversations } = deskRef.current
    const stats = sellerStats(listings, deals, conversations)

    const set = text.match(/set\s+(?:the\s+)?stock\s+(?:of|for)\s+(.+?)\s+to\s+(\d+)/)
    if (set) return void restock(set[1], Number(set[2]), 'set')
    const addFirst = text.match(/(?:restock|add)\s+(\d+)\s*(?:units?\s*)?(?:of|to|for)\s+(.+)/)
    if (addFirst) return void restock(addFirst[2], Number(addFirst[1]), 'add')
    const addLast = text.match(/restock\s+(.+?)\s+(?:by|\+|with)\s*(\d+)/)
    if (addLast) return void restock(addLast[1], Number(addLast[2]), 'add')

    if (/template|sample csv|csv format/.test(text)) {
      return say(<><p>This template has every column I understand. Only the product name and price are required.</p>
        <div className={styles.row}><button type="button" className="button secondary" onClick={downloadTemplate}>Download CSV template</button></div></>)
    }
    if (/publish/.test(text) && /draft|everything|all/.test(text)) {
      const ids = listings.filter(item => item.status === 'draft').map(item => item.id)
      if (!ids.length) return say('You have no drafts. Everything is already live.')
      return push({ from: 'agent', kind: 'publish', job: { ids, phase: 'confirm', done: 0, failed: [] } })
    }
    if (/low|out of stock|reorder|running out|restock/.test(text)) {
      const items = [...stats.outOfStock, ...stats.lowStock]
      if (!items.length) return say('Every product is above its reorder level. Nothing to restock.')
      return say(<><p>{items.length} {items.length === 1 ? 'product needs' : 'products need'} attention:</p>
        <ul>{items.map(item => <li key={item.id}>{item.title}{skuOf(item) && ` (${skuOf(item)})`}: {stockOf(item)} left</li>)}</ul>
        <p>Tell me, for example, "restock {skuOf(items[0]) ?? 'the first one'} by 5".</p></>)
    }
    if (/agent|conversation|negotiat|buyer|offer/.test(text)) {
      const c = stats.conversations
      if (!c.total) return say('No buyer agents have contacted you yet.')
      const waiting = conversations.filter(item => phaseOf(item) === 'negotiating')
      return say(<><p>{c.negotiating + c['awaiting-approval']} active, {c.won} won, {c.closed} closed without a deal.
        {c['awaiting-approval'] > 0 && ` ${c['awaiting-approval']} ${c['awaiting-approval'] === 1 ? 'is' : 'are'} waiting on the buyer's approval.`}</p>
        {waiting.length > 0 && <ul>{waiting.slice(0, 5).map(item => <li key={item.id}>{item.counterpartAlias} on {item.itemTitle}
          {item.lastOffer && `, last offer ${price(item.lastOffer.amountMinor)}`}</li>)}</ul>}
        <div className={styles.row}><Link to="conversations" onNavigate={onNavigate}>Open the control room</Link></div></>)
    }
    if (/logistic|meetup|handover|deliver|shipping|collect/.test(text)) {
      return say(<><p>{stats.deals} deals agreed: {stats.confirmedMeetups} handovers booked and {stats.awaitingMeetup} still need a meetup.</p>
        <div className={styles.row}><Link to="logistics" onNavigate={onNavigate}>Open orders and logistics</Link></div></>)
    }
    if (/sale|stat|summary|revenue|perform|how am i|how are/.test(text)) {
      return say(<><p>Revenue is {price(stats.revenueMinor)} from {stats.deals} {stats.deals === 1 ? 'deal' : 'deals'}
        {stats.averageDiscountPct !== null && `, closing on average ${stats.averageDiscountPct}% under asking`}.
        {stats.winRatePct !== null && ` Your agents win ${stats.winRatePct}% of concluded conversations.`}</p>
        <p>You have {stats.published} live listings and {stats.unitsInStock} units in stock, worth {price(stats.stockValueMinor)} at asking prices.</p>
        <div className={styles.row}><Link to="overview" onNavigate={onNavigate}>Open the dashboard</Link></div></>)
    }
    if (/draft/.test(text)) {
      const drafts = listings.filter(item => item.status === 'draft')
      return say(drafts.length ? `You have ${drafts.length} ${drafts.length === 1 ? 'draft' : 'drafts'}: ${drafts.map(item => item.title).join(', ')}. Say "publish my drafts" to list them.` : 'You have no drafts.')
    }
    say(<><p>I can help with:</p>
      <ul>
        <li>Importing products from a CSV (attach a file)</li>
        <li>"How are sales going?" or "How are my agents doing?"</li>
        <li>"What's low on stock?"</li>
        <li>"Restock LMP-001 by 5" or "Set stock of LMP-001 to 10"</li>
        <li>"Publish my drafts"</li>
      </ul></>)
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    const text = input.trim()
    if (!text || busy) return
    setInput('')
    push({ from: 'seller', kind: 'text', text })
    respond(text)
  }

  function onDrop(event: DragEvent) {
    event.preventDefault()
    setDragging(false)
    const file = event.dataTransfer.files[0]
    if (file && !busy) void readFile(file)
  }

  return <>
    <div className={styles.pageHead}>
      <div><h2>Store assistant</h2><p>Upload a spreadsheet and your listings are created for you.</p></div>
    </div>
    <div className={styles.chatShell} data-drag={dragging}
      onDragOver={event => { event.preventDefault(); setDragging(true) }} onDragLeave={() => setDragging(false)} onDrop={onDrop}>
      <div className={styles.log} ref={log} role="log" aria-live="polite" aria-label="Conversation with your store assistant">
        {messages.map(message => <div key={message.id} className={styles.msg} data-from={message.from}>
          {message.from === 'agent' && <span className={styles.avatar} aria-hidden="true">AI</span>}
          <div className={styles.bubble}>
            {message.kind === 'text' && (message.from === 'seller' ? message.text : message.body)}
            {message.kind === 'import' && <ImportCard job={message.job} busy={busy}
              onRun={publish => void runImport(message.id, message.job, publish)}
              onRetry={() => void runImport(message.id, message.job, message.job.publish,
                message.job.planned.filter(item => message.job.results.some(result => result.line === item.row.line && result.outcome === 'failed')))}
              onCancel={() => patchImport(message.id, { phase: 'cancelled' })} onNavigate={onNavigate} />}
            {message.kind === 'publish' && <PublishCard job={message.job} busy={busy} onNavigate={onNavigate}
              onRun={() => void runPublish(message.id, message.job)} onCancel={() => patchPublish(message.id, { phase: 'cancelled' })} />}
          </div>
        </div>)}
      </div>
      <div>
        <div className={styles.suggestions}>{suggestions.map(text =>
          <button key={text} type="button" className={styles.suggestion} disabled={busy}
            onClick={() => { push({ from: 'seller', kind: 'text', text }); respond(text) }}>{text}</button>)}</div>
        <form className={styles.composer} onSubmit={submit}>
          <input ref={fileInput} type="file" accept=".csv,text/csv,text/plain" className={styles.srOnly} tabIndex={-1}
            onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void readFile(file) }} />
          <button type="button" className={styles.iconButton} disabled={busy} aria-label="Attach a product CSV"
            onClick={() => fileInput.current?.click()}>📎 CSV</button>
          <input type="text" aria-label="Message your store assistant" placeholder="Ask about stock, sales or agents, or attach a CSV"
            value={input} onChange={event => setInput(event.target.value)} />
          <button className={`${styles.iconButton} ${styles.send}`} disabled={busy || !input.trim()}>Send</button>
        </form>
      </div>
    </div>
  </>
}

function ImportCard({ job, busy, onRun, onRetry, onCancel, onNavigate }: {
  job: ImportJob; busy: boolean; onRun: (publish: boolean) => void; onRetry: () => void; onCancel: () => void; onNavigate: (section: string) => void
}) {
  const { parsed, planned } = job
  const problems = parsed.rows.filter(row => row.errors.length > 0)
  const updates = planned.filter(item => item.existing).length
  const noFloor = planned.filter(item => item.row.warnings.some(text => text.startsWith('No minimum'))).length
  const failed = job.results.filter(result => result.outcome === 'failed')
  const mapped = Object.entries(parsed.mapping)
  const labels: Record<string, string> = {
    title: 'name', asking: 'price', floor: 'minimum price', sku: 'SKU', stock: 'stock', reorder: 'reorder level',
    category: 'category', location: 'location', description: 'description',
  }

  return <>
    <p>I read <strong>{job.fileName}</strong>: {parsed.rows.length} {parsed.rows.length === 1 ? 'product' : 'products'} found.
      {planned.length > 0 && <> {planned.length - updates} new{updates > 0 && <>, {updates} matching an existing SKU (will update)</>}.</>}</p>
    <p className="muted">Matched columns: {mapped.map(([field, header]) => `${header} → ${labels[field]}`).join(', ')}.
      {Object.keys(planned[0]?.row.attributes ?? {}).length > 0 && ` Other columns are saved as product details.`}
      {parsed.ignored.length > 0 && ` Ignored: ${parsed.ignored.join(', ')}.`}</p>
    {planned.length > 0 && <div className={styles.previewScroll}><table className={styles.previewTable}>
      <thead><tr><th>Line</th><th>Product</th><th className={styles.num}>Price</th><th className={styles.num}>Min</th><th className={styles.num}>Stock</th><th>Action</th></tr></thead>
      <tbody>{planned.slice(0, 50).map(item => <tr key={item.row.line}>
        <td>{item.row.line}</td><td>{item.row.title}{item.row.sku && ` (${item.row.sku})`}</td>
        <td className={styles.num}>{price(item.row.askingMinor)}</td><td className={styles.num}>{price(item.row.floorMinor)}</td>
        <td className={styles.num}>{item.row.stock}</td><td>{item.existing ? 'Update' : 'New'}</td>
      </tr>)}</tbody></table></div>}
    {planned.length > 50 && <p className="muted">Showing the first 50 of {planned.length}.</p>}
    {noFloor > 0 && job.phase === 'preview' && <p className={styles.rowWarn}>{noFloor} {noFloor === 1 ? 'row has' : 'rows have'} no minimum price, so your agent will not negotiate below asking on {noFloor === 1 ? 'it' : 'them'}.</p>}
    {problems.length > 0 && <>
      <p className={styles.rowIssue}><strong>{problems.length} {problems.length === 1 ? 'row has' : 'rows have'} problems and will be skipped:</strong></p>
      <ul className={styles.rowIssue}>{problems.slice(0, 8).map(row => <li key={row.line}>Line {row.line}: {row.errors[0]}</li>)}</ul>
      {problems.length > 8 && <p className="muted">…and {problems.length - 8} more.</p>}
    </>}

    {job.phase === 'preview' && <>
      <p>Buyers can see published listings straight away. Your private minimum prices stay hidden.</p>
      <div className={styles.row}>
        <button type="button" className="button" disabled={busy} onClick={() => onRun(true)}>Import and publish {planned.length}</button>
        <button type="button" className="button secondary" disabled={busy} onClick={() => onRun(false)}>Import as drafts</button>
        <button type="button" className="button secondary" disabled={busy} onClick={onCancel}>Cancel</button>
      </div></>}
    {job.phase === 'running' && <>
      <div className={styles.meter} role="progressbar" aria-valuemin={0} aria-valuemax={planned.length} aria-valuenow={job.done}>
        <div style={{ width: `${Math.round(100 * job.done / Math.max(1, planned.length))}%` }} /></div>
      <p role="status">Importing {job.done} of {planned.length}…</p></>}
    {job.phase === 'done' && <>
      <p role="status"><strong>{job.results.filter(result => result.outcome === 'created').length} created</strong>,
        {' '}{job.results.filter(result => result.outcome === 'updated').length} updated,
        {' '}{job.results.filter(result => result.published).length} published
        {failed.length > 0 && <>, <span className={styles.rowIssue}>{failed.length} failed</span></>}.</p>
      {failed.length > 0 && <ul className={styles.rowIssue}>{failed.slice(0, 8).map(result =>
        <li key={result.line}>Line {result.line} ({result.title}): {result.error}</li>)}</ul>}
      <div className={styles.row}>
        {failed.length > 0 && <button type="button" className="button" disabled={busy} onClick={onRetry}>Retry {failed.length} failed</button>}
        <button type="button" className="button secondary" onClick={() => onNavigate('inventory')}>Open inventory</button>
      </div></>}
    {job.phase === 'cancelled' && <p className="muted">{planned.length ? 'Import cancelled. Nothing was created.' : 'Nothing to import.'}</p>}
  </>
}

function PublishCard({ job, busy, onRun, onCancel, onNavigate }: {
  job: PublishJob; busy: boolean; onRun: () => void; onCancel: () => void; onNavigate: (section: string) => void
}) {
  const count = job.ids.length
  if (job.phase === 'confirm') return <>
    <p>Publish {count} {count === 1 ? 'draft' : 'drafts'}? Buyer agents will be able to see and negotiate on {count === 1 ? 'it' : 'them'} right away.</p>
    <div className={styles.row}>
      <button type="button" className="button" disabled={busy} onClick={onRun}>Publish {count}</button>
      <button type="button" className="button secondary" disabled={busy} onClick={onCancel}>Not now</button>
    </div></>
  if (job.phase === 'running') return <p role="status">Publishing {job.done} of {count}…</p>
  if (job.phase === 'cancelled') return <p className="muted">Okay, your drafts stay private.</p>
  return <>
    <p role="status"><strong>{count - job.failed.length} published</strong>{job.failed.length > 0 && <>, <span className={styles.rowIssue}>{job.failed.length} failed</span></>}.</p>
    {job.failed.length > 0 && <ul className={styles.rowIssue}>{job.failed.map(text => <li key={text}>{text}</li>)}</ul>}
    <div className={styles.row}><button type="button" className="button secondary" onClick={() => onNavigate('inventory')}>Open inventory</button></div></>
}
