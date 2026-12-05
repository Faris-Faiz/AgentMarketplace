import { ApiError } from './api'
import type { ImportRow } from './csv'
import { errorMessage, write } from './seller-data'
import { skuOf } from './seller-metrics'
import type { InventoryListing } from './seller-metrics'

export type PlannedRow = { row: ImportRow; existing: InventoryListing | null }
export type RowResult = {
  line: number
  title: string
  outcome: 'created' | 'updated' | 'unchanged' | 'failed'
  published: boolean
  error?: string
}

/** Valid rows only. A row whose SKU matches an unsold listing updates it instead of creating a duplicate. */
export function planImport(rows: ImportRow[], listings: InventoryListing[]): PlannedRow[] {
  const bySku = new Map(listings.filter(item => item.status === 'draft' || item.status === 'published')
    .flatMap(item => skuOf(item) ? [[skuOf(item)!.toLowerCase(), item] as const] : []))
  return rows.filter(row => row.errors.length === 0)
    .map(row => ({ row, existing: row.sku ? bySku.get(row.sku.toLowerCase()) ?? null : null }))
}

type Saved = { id: string; revision: number }

/**
 * Applies one row. Every request has a key derived from the batch and line, so retrying a
 * row that half-finished repeats nothing and carries on from where it stopped.
 */
export async function applyRow({ row, existing }: PlannedRow, batchId: string, agentId: string, publish: boolean): Promise<RowResult> {
  const key = (step: string) => `imp-${batchId}-${row.line}-${step}`
  let published = false
  let outcome: RowResult['outcome'] = 'created'
  try {
    let saved: Saved
    if (!existing) {
      saved = await write<Saved>('/v1/listings', 'POST', {
        agentId, title: row.title, description: row.description, category: row.category, location: row.location,
        askingMinor: row.askingMinor, floorMinor: row.floorMinor, currency: 'MYR',
        attributes: {
          ...row.attributes, ...(row.sku && { sku: row.sku }), stock: row.stock,
          ...(row.reorderLevel !== null && { reorderLevel: row.reorderLevel }),
        },
      }, key('c'))
    } else {
      outcome = 'unchanged'
      saved = existing
      const changes = {
        ...(row.title !== existing.title && { title: row.title }),
        ...(row.description && row.description !== existing.description && { description: row.description }),
        ...(row.category && row.category !== existing.category && { category: row.category }),
        ...(row.location && row.location !== existing.location && { location: row.location }),
        ...(row.askingMinor !== existing.askingMinor && { askingMinor: row.askingMinor }),
        ...(row.floorMinor !== existing.floorMinor && { floorMinor: row.floorMinor }),
      }
      if (Object.keys(changes).length) {
        saved = await write<Saved>(`/v1/listings/${existing.id}`, 'PATCH', { expectedRevision: existing.revision, ...changes }, key('u'))
        outcome = 'updated'
      }
      const stock = typeof existing.attributes.stock === 'number' ? existing.attributes.stock : null
      const reorder = typeof existing.attributes.reorderLevel === 'number' ? existing.attributes.reorderLevel : null
      if (stock !== row.stock || (row.reorderLevel !== null && reorder !== row.reorderLevel)) {
        await write(`/v1/listings/${existing.id}/inventory`, 'PUT', {
          stock: row.stock, ...(row.reorderLevel !== null && { reorderLevel: row.reorderLevel }),
        }, key('s'))
        outcome = 'updated'
      }
    }
    const wasDraft = !existing || existing.status === 'draft'
    if (publish && wasDraft) {
      await write(`/v1/listings/${saved.id}/publish`, 'POST', { expectedRevision: saved.revision }, key('p'))
      published = true
      if (existing) outcome = 'updated'
    }
    return { line: row.line, title: row.title, outcome, published }
  } catch (error) {
    const detail = error instanceof ApiError && error.code === 'VALIDATION_ERROR'
      ? 'The platform rejected this row. Check the values and try again.' : errorMessage(error)
    return { line: row.line, title: row.title, outcome: 'failed', published, error: detail }
  }
}
