import assert from 'node:assert/strict'
import test from 'node:test'
import { kualaLumpurInstant, rmToMinor, sellerTimeZone } from '../components/seller-inputs.ts'

test('RM amounts are converted exactly to supported integer minor units', () => {
  for (const [input, expected] of [
    ['129', 12900], [' 12.30 ', 1230], ['1.01', 101], ['.05', 5], ['21474836.47', 2147483647],
    ['21474836.48', null], ['0', null], ['-1', null], ['1e3', null], ['1.001', null], ['1,000', null], ['', null],
  ]) {
    assert.equal(rmToMinor(input), expected, input)
  }
})

test('Kuala Lumpur slot input uses UTC+08:00 and retains its wall-clock date', () => {
  const slot = kualaLumpurInstant('2028-02-29T00:15')
  assert.equal(slot, '2028-02-29T00:15:00+08:00')
  assert.equal(new Date(slot).toISOString(), '2028-02-28T16:15:00.000Z')
  assert.equal(new Intl.DateTimeFormat('en-GB', { timeZone: sellerTimeZone, timeStyle: 'short' }).format(new Date(slot)), '00:15')
  assert.equal(kualaLumpurInstant('2027-02-29T00:15'), null)
  assert.equal(kualaLumpurInstant('2028-02-29T24:00'), null)
})
