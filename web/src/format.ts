const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 })
const compactCurrency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 2 })
const decimal = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
const tokenAmount = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 9 })
const shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const longDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short' })

// Intl rounds half away from zero. Leave ties and all nonzero rounding to the formatter.
const normalizeZero = (value: number) => Math.abs(value) < 0.005 ? 0 : value

function signedDecimal(value: number, signed: boolean) {
  const normalized = normalizeZero(value)
  return `${signed && normalized > 0 ? '+' : ''}${decimal.format(normalized)}`
}

export const usd = (value: number | null | undefined) => value == null ? '—' : currency.format(normalizeZero(value))
export const compactUsd = (value: number | null | undefined) => value == null ? '—' : compactCurrency.format(normalizeZero(value))
export const number = (value: number | null | undefined) => value == null ? '—' : decimal.format(normalizeZero(value))
export const units = (value: number | null) => value == null ? '—' : tokenAmount.format(value)
export const pct = (value: number | null | undefined, signed = false) => value == null ? '—' : `${signedDecimal(value * 100, signed)}%`
export const bps = (value: number | null | undefined, signed = false) => value == null ? '—' : `${signedDecimal(value, signed)} bps`
export const price = (value: number | null | undefined) => value == null ? '—' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumSignificantDigits: 6 }).format(value)
export const date = (timestamp: number) => shortDate.format(timestamp * 1000)
export const datetime = (timestamp: number) => longDate.format(timestamp * 1000)
export const shortAddress = (address: string) => `${address.slice(0, 5)}…${address.slice(-5)}`
export function tone(value: number | null | undefined, unit: 'number' | 'percent' = 'number') {
  if (value == null || normalizeZero(unit === 'percent' ? value * 100 : value) === 0) return ''
  return value > 0 ? 'positive' : 'negative'
}

const base58Alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

export function isSolanaAddress(address: string): boolean {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) return false
  let value = 0n
  for (const digit of address) value = value * 58n + BigInt(base58Alphabet.indexOf(digit))
  const leadingZeroes = address.match(/^1+/)?.[0].length ?? 0
  const valueBytes = value === 0n ? 0 : Math.ceil(value.toString(16).length / 2)
  return leadingZeroes + valueBytes === 32
}
