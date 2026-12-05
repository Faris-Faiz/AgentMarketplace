import assert from 'node:assert/strict'
import test from 'node:test'
import { csvCell, csvTemplate, parseListingCsv, parseRecords } from '../lib/csv.ts'

test('quoted fields, escaped quotes, CRLF, BOM and semicolon delimiters parse', () => {
  assert.deepEqual(parseRecords('﻿a,b\r\n"x, y","say ""hi"""\r\n'), [['a', 'b'], ['x, y', 'say "hi"']])
  assert.deepEqual(parseRecords('a;b\n1;2'), [['a', 'b'], ['1', '2']])
  assert.deepEqual(parseRecords('a,b\n"multi\nline",2'), [['a', 'b'], ['multi\nline', '2']])
})

test('the bundled template imports cleanly and maps its columns', () => {
  const parsed = parseListingCsv(csvTemplate)
  assert.equal(parsed.fatal, null)
  assert.equal(parsed.rows.length, 2)
  assert.deepEqual(parsed.rows.map(row => row.errors), [[], []])
  assert.equal(parsed.rows[0].askingMinor, 8900)
  assert.equal(parsed.rows[0].floorMinor, 7000)
  assert.equal(parsed.rows[0].stock, 4)
  assert.equal(parsed.rows[0].reorderLevel, 2)
  assert.equal(parsed.rows[0].sku, 'LMP-101')
  assert.deepEqual(parsed.rows[0].attributes, { condition: 'new' })
  assert.equal(parsed.mapping.floor, 'min_price')
})

test('headers are matched by common aliases and RM prefixes are accepted', () => {
  const parsed = parseListingCsv('Product Name,Selling Price,Qty\nDesk,"RM 1,250.50",3')
  assert.equal(parsed.fatal, null)
  assert.equal(parsed.rows[0].askingMinor, 125050)
  assert.equal(parsed.rows[0].stock, 3)
  assert.equal(parsed.rows[0].floorMinor, 125050)
  assert.match(parsed.rows[0].warnings[0], /will not negotiate below/)
})

test('bad rows are reported per line without stopping the file', () => {
  const parsed = parseListingCsv('sku,title,price,min_price,stock\nA,Lamp,10,12,1\nB,,5,,1\nC,Chair,abc,,1\nA,Dup,5,,1\nD,Rug,5,4,-2\nE,Ok,5,4,2')
  assert.deepEqual(parsed.rows.map(row => row.errors.length > 0), [true, true, true, true, true, false])
  assert.match(parsed.rows[0].errors[0], /above the asking/)
  assert.match(parsed.rows[1].errors[0], /Missing product name/)
  assert.match(parsed.rows[2].errors[0], /not a valid price/)
  assert.match(parsed.rows[3].errors[0], /already appears on line 2/)
  assert.match(parsed.rows[4].errors[0], /stock quantity/)
})

test('files without the essential columns or with too many rows are refused', () => {
  assert.match(parseListingCsv('foo,bar\n1,2').fatal, /product name/)
  assert.match(parseListingCsv('title,foo\nx,1').fatal, /price column/)
  assert.match(parseListingCsv('title,price').fatal, /header row and at least one/)
  assert.match(parseListingCsv('title,price\n' + 'a,1\n'.repeat(3), 2).fatal, /up to 2/)
})

test('exported cells are quoted and spreadsheet formulas are neutralized', () => {
  assert.equal(csvCell('a,b'), '"a,b"')
  assert.equal(csvCell('say "x"'), '"say ""x"""')
  assert.equal(csvCell('=SUM(A1)'), "'=SUM(A1)")
  assert.equal(csvCell(-5), '-5')
  assert.equal(csvCell(null), '')
})
