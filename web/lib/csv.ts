import { rmToMinor } from '../components/seller-inputs.ts'

export type ImportRow = {
  line: number
  sku: string | null
  title: string
  description: string
  category: string | null
  location: string | null
  askingMinor: number
  floorMinor: number
  stock: number
  reorderLevel: number | null
  attributes: Record<string, string | number>
  errors: string[]
  warnings: string[]
}
export type ParsedCsv = {
  mapping: Record<string, string>
  ignored: string[]
  rows: ImportRow[]
  fatal: string | null
}

const aliases: Record<string, string[]> = {
  title: ['title', 'name', 'product', 'productname', 'productTitle', 'item', 'itemname'],
  asking: ['asking', 'askingprice', 'price', 'pricerm', 'sellingprice', 'listprice', 'rrp', 'priceMYR'],
  floor: ['floor', 'floorprice', 'minprice', 'minimum', 'minimumprice', 'lowestprice', 'minacceptable', 'privateminimum'],
  sku: ['sku', 'code', 'itemcode', 'productcode', 'id'],
  stock: ['stock', 'quantity', 'qty', 'inventory', 'units', 'onhand', 'instock'],
  reorder: ['reorder', 'reorderlevel', 'reorderpoint', 'lowstock', 'lowstockthreshold'],
  category: ['category', 'type', 'department'],
  location: ['location', 'city', 'area'],
  description: ['description', 'details', 'notes', 'desc'],
}
const known = Object.fromEntries(Object.entries(aliases).flatMap(([field, names]) =>
  names.map(name => [name.toLowerCase(), field])))

export const csvTemplate = 'sku,title,category,price,min_price,stock,reorder_level,condition,description\n'
  + 'LMP-101,Ceramic table lamp,lighting,89,70,4,2,new,Hand-glazed base with linen shade\n'
  + 'CHR-102,Teak dining chair,furniture,150,120,6,2,good,Set of one. Minor wear on arms\n'

/** Splits CSV text into records. Handles quoted fields, escaped quotes, CRLF and a BOM. */
export function parseRecords(text: string): string[][] {
  const source = text.replace(/^﻿/, '')
  const firstLine = source.split(/\r?\n/, 1)[0]
  const delimiter = [',', ';', '\t'].map(d => [d, firstLine.split(d).length] as const)
    .sort((a, b) => b[1] - a[1])[0][0]
  const records: string[][] = []
  let record: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < source.length; i++) {
    const char = source[i]
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') { field += '"'; i++ }
      else if (char === '"') quoted = false
      else field += char
    } else if (char === '"' && field === '') quoted = true
    else if (char === delimiter) { record.push(field); field = '' }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i++
      record.push(field); field = ''
      records.push(record); record = []
    } else field += char
  }
  if (field !== '' || record.length) { record.push(field); records.push(record) }
  return records.filter(row => row.some(cell => cell.trim() !== ''))
}

const normalize = (header: string) => header.toLowerCase().replace(/[^a-z0-9]/g, '')
const attributeKey = (header: string) => header.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')

function wholeNumber(value: string): number | null {
  const cleaned = value.trim().replace(/,/g, '')
  return /^\d{1,7}$/.test(cleaned) ? Number(cleaned) : null
}

export function parseListingCsv(text: string, maxRows = 500): ParsedCsv {
  const records = parseRecords(text)
  const empty = { mapping: {}, ignored: [], rows: [] }
  if (records.length < 2) return { ...empty, fatal: 'The file needs a header row and at least one product row.' }
  const [headerRow, ...body] = records
  const mapping: Record<string, string> = {}
  const columns: Record<string, number> = {}
  const extras: [number, string][] = []
  headerRow.forEach((header, index) => {
    const field = known[normalize(header)]
    if (field && !(field in columns)) { columns[field] = index; mapping[field] = header.trim() }
    else if (header.trim()) extras.push([index, header])
  })
  if (!('title' in columns)) return { ...empty, fatal: 'Could not find a product name column. Add a header such as "title" or "name".' }
  if (!('asking' in columns)) return { ...empty, fatal: 'Could not find a price column. Add a header such as "price".' }
  if (body.length > maxRows) return { ...empty, fatal: `Import up to ${maxRows} products at a time. This file has ${body.length}.` }

  const cell = (row: string[], field: string) => field in columns ? (row[columns[field]] ?? '').trim() : ''
  const usedExtras = extras.slice(0, 8)
  const seen = new Map<string, number>()
  const rows = body.map((row, index): ImportRow => {
    const errors: string[] = []
    const warnings: string[] = []
    const title = cell(row, 'title')
    if (!title) errors.push('Missing product name.')
    if (title.length > 120) errors.push('Product name is longer than 120 characters.')
    const askingText = cell(row, 'asking').replace(/^rm\s*/i, '').replace(/,/g, '')
    const askingMinor = rmToMinor(askingText)
    if (askingMinor === null) errors.push(`"${cell(row, 'asking')}" is not a valid price in RM.`)
    let floorMinor = askingMinor ?? 0
    const floorText = cell(row, 'floor').replace(/^rm\s*/i, '').replace(/,/g, '')
    if (floorText) {
      const parsed = rmToMinor(floorText)
      if (parsed === null) errors.push(`"${cell(row, 'floor')}" is not a valid minimum price.`)
      else if (askingMinor !== null && parsed > askingMinor) errors.push('Minimum price is above the asking price.')
      else floorMinor = parsed
    } else if (askingMinor !== null) warnings.push('No minimum price, so your agent will not negotiate below the asking price.')
    let stock = 1
    if (cell(row, 'stock')) {
      const parsed = wholeNumber(cell(row, 'stock'))
      if (parsed === null) errors.push(`"${cell(row, 'stock')}" is not a valid stock quantity.`)
      else stock = parsed
    } else if ('stock' in columns) warnings.push('No stock quantity, assuming 1.')
    let reorderLevel: number | null = null
    if (cell(row, 'reorder')) {
      reorderLevel = wholeNumber(cell(row, 'reorder'))
      if (reorderLevel === null) errors.push(`"${cell(row, 'reorder')}" is not a valid reorder level.`)
    }
    const sku = cell(row, 'sku') || null
    if (sku) {
      if (sku.length > 120) errors.push('SKU is longer than 120 characters.')
      const first = seen.get(sku.toLowerCase())
      if (first) errors.push(`SKU ${sku} already appears on line ${first}.`)
      else seen.set(sku.toLowerCase(), index + 2)
    }
    const attributes: Record<string, string | number> = {}
    for (const [column, header] of usedExtras) {
      const value = (row[column] ?? '').trim()
      const key = attributeKey(header)
      if (value && key && key.length <= 120 && value.length <= 120) attributes[key] = value
    }
    return {
      line: index + 2, sku, title, description: cell(row, 'description').slice(0, 3000),
      category: cell(row, 'category').slice(0, 120) || null, location: cell(row, 'location').slice(0, 120) || null,
      askingMinor: askingMinor ?? 0, floorMinor, stock, reorderLevel, attributes, errors, warnings,
    }
  })
  return { mapping, ignored: extras.slice(8).map(([, header]) => header), rows, fatal: null }
}

/** Quotes a cell when needed and neutralizes spreadsheet formulas. */
export function csvCell(value: string | number | null | undefined): string {
  let text = value == null ? '' : String(value)
  if (/^[=+\-@\t\r]/.test(text) && typeof value === 'string') text = `'${text}`
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}
