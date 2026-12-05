'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import styles from './DeliveryAddress.module.css'

export type Address = {
  recipient: string; phone: string; line1: string; line2: string; city: string; state: string; postcode: string
  country: 'MY'; deliverByDefault: boolean
}
const blank: Address = { recipient: '', phone: '', line1: '', line2: '', city: '', state: '', postcode: '', country: 'MY', deliverByDefault: true }
const key = () => Array.from(crypto.getRandomValues(new Uint32Array(4)), part => part.toString(16).padStart(8, '0')).join('')

// The buyer's delivery address, set once. With "deliver automatically" on, approved deals ship here with no further clicks.
export function BuyerAddress() {
  const [saved, setSaved] = useState<Address | null | undefined>(undefined)
  const [form, setForm] = useState<Address>(blank)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)

  const load = useCallback(() => { api<Address | null>('/v1/address').then(setSaved).catch(() => setSaved(null)) }, [])
  useEffect(load, [load])

  const set = (field: keyof Address) => (event: React.ChangeEvent<HTMLInputElement>) =>
    setForm(current => ({ ...current, [field]: field === 'deliverByDefault' ? event.target.checked : event.target.value }))

  function open() {
    setForm(saved ?? blank); setError(''); dialog.current?.showModal()
  }
  async function save(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true); setError('')
    try {
      await api('/v1/address', { method: 'PUT', headers: { 'Idempotency-Key': key() }, body: JSON.stringify(form) })
      setSaved(form); dialog.current?.close()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the address.')
    } finally { setBusy(false) }
  }

  if (saved === undefined) return null
  return <div className={styles.box}>
    <p className="nav-label">Delivery</p>
    {saved
      ? <div className={styles.summary}>
        <span><strong>{saved.recipient}</strong><br />{saved.line1}, {saved.city} {saved.postcode}</span>
        <span className={styles.auto} data-on={saved.deliverByDefault}>{saved.deliverByDefault ? 'Automatic delivery on' : 'Delivery on request'}</span>
        <button type="button" className="linkish" onClick={open}>Edit</button>
      </div>
      : <button type="button" className={styles.add} onClick={open}>＋ Set a delivery address</button>}
    <dialog ref={dialog} className={styles.dialog} aria-labelledby="address-title" onClick={event => { if (event.target === dialog.current) dialog.current?.close() }}>
      <form onSubmit={save} className={styles.form}>
        <h2 id="address-title">Delivery address</h2>
        <p className="muted">Sellers see this only for a deal you ask to have delivered. Malaysia only for now.</p>
        <label>Recipient<input required maxLength={80} value={form.recipient} onChange={set('recipient')} autoComplete="name" /></label>
        <label>Phone<input required maxLength={30} minLength={6} value={form.phone} onChange={set('phone')} autoComplete="tel" inputMode="tel" /></label>
        <label>Address<input required maxLength={120} value={form.line1} onChange={set('line1')} autoComplete="address-line1" /></label>
        <label>Unit, floor or building <span className="muted">(optional)</span><input maxLength={120} value={form.line2} onChange={set('line2')} autoComplete="address-line2" /></label>
        <div className={styles.pair}>
          <label>City<input required maxLength={60} value={form.city} onChange={set('city')} autoComplete="address-level2" /></label>
          <label>Postcode<input required minLength={3} maxLength={12} value={form.postcode} onChange={set('postcode')} autoComplete="postal-code" inputMode="numeric" /></label>
        </div>
        <label>State<input required maxLength={60} value={form.state} onChange={set('state')} autoComplete="address-level1" /></label>
        <label className={styles.check}>
          <input type="checkbox" checked={form.deliverByDefault} onChange={set('deliverByDefault')} />
          <span><strong>Deliver automatically</strong><br /><span className="muted">When you approve a deal, my agent arranges delivery to this address instead of a meetup.</span></span>
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className={styles.actions}>
          <button type="button" className="button secondary" onClick={() => dialog.current?.close()}>Cancel</button>
          <button type="submit" className="button" disabled={busy}>{busy ? 'Saving…' : 'Save address'}</button>
        </div>
      </form>
    </dialog>
  </div>
}
