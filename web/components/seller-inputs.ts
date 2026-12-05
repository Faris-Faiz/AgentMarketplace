export const sellerTimeZone = 'Asia/Kuala_Lumpur'

export function rmToMinor(input: string): number | null {
  const value = input.trim()
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(value)) return null
  const [ringgit, sen = ''] = value.split('.')
  const minor = Number(ringgit + sen.padEnd(2, '0'))
  return minor > 0 && minor <= 2_147_483_647 ? minor : null
}

export function kualaLumpurInstant(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null
  const wallTime = new Date(`${value}:00Z`)
  if (!Number.isFinite(wallTime.getTime()) || wallTime.toISOString().slice(0, 16) !== value) return null
  // Kuala Lumpur uses UTC+08:00 for current and future slots.
  return `${value}:00+08:00`
}
