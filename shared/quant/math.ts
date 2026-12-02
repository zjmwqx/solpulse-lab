export const BPS = 10_000
export const DAYS_PER_YEAR = 365
export const SECONDS_PER_YEAR = DAYS_PER_YEAR * 86_400

export function requireNumber(name: string, value: number, minimum = 0, maximum = Infinity): void {
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new RangeError(`${name} must be between ${minimum} and ${maximum}`)
  }
}

export function isPositive(value: number): boolean {
  return Number.isFinite(value) && value > 0
}

export function mean(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0) / values.length
}

export function sumSquaredDeviations(values: readonly number[], center: number): number {
  return values.reduce((total, value) => total + (value - center) ** 2, 0)
}
