import type { ReactNode } from 'react'
import { phaseLabel, stockState } from '../../lib/seller-metrics'
import type { InventoryListing, Phase } from '../../lib/seller-metrics'
import styles from '../SellerDesk.module.css'

export type Tone = 'blue' | 'orange' | 'green' | 'grey' | 'red'

export const phaseTone: Record<Phase, Tone> = {
  negotiating: 'blue', 'awaiting-approval': 'orange', won: 'green', closed: 'grey',
}

export function Chip({ tone = 'blue', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={styles.chip} data-tone={tone}>{children}</span>
}

export function PhaseChip({ phase }: { phase: Phase }) {
  return <Chip tone={phaseTone[phase]}>{phaseLabel[phase]}</Chip>
}

export function StockChip({ listing }: { listing: InventoryListing }) {
  const state = stockState(listing)
  if (state === 'none') return <Chip tone="grey">{listing.status === 'sold' ? 'Sold' : 'Archived'}</Chip>
  if (state === 'out') return <Chip tone="red">Out of stock</Chip>
  if (state === 'low') return <Chip tone="orange">Low stock</Chip>
  return <Chip tone="green">In stock</Chip>
}

export function Tile({ label, value, note, accent }: { label: string; value: ReactNode; note?: ReactNode; accent?: boolean }) {
  return <div className={`${styles.tile} ${accent ? styles.accent : ''}`}>
    <p className={styles.label}>{label}</p>
    <p className={styles.value}>{value}</p>
    {note && <p className={styles.note}>{note}</p>}
  </div>
}

export function BarList({ items }: { items: { label: string; value: number; display: string; tone?: 'blue' | 'orange' | 'green' | 'grey' }[] }) {
  const max = Math.max(1, ...items.map(item => item.value))
  return <ul className={styles.bars}>{items.map(item => <li key={item.label}>
    <div className={styles.barLine}><span>{item.label}</span><span>{item.display}</span></div>
    <div className={styles.track} role="presentation"><div className={styles.fill} data-tone={item.tone}
      style={{ width: `${Math.round(100 * item.value / max)}%`, ...(item.value === 0 ? { width: 0 } : {}) }} /></div>
  </li>)}</ul>
}
