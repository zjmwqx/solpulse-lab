import { describe, expect, it } from 'vitest'
import { bps, compactUsd, number, pct, tone, usd } from '../web/src/format'

describe('terminal number formatting', () => {
  it.each([-0, 0, -0.00004, -0.000001, 0.00004])('displays %s without a sign or color when rounded to zero', (value) => {
    expect(pct(value)).toBe('0%')
    expect(pct(value, true)).toBe('0%')
    expect(bps(value, true)).toBe('0 bps')
    expect(usd(value)).toBe('$0.00')
    expect(compactUsd(value)).toBe('$0')
    expect(number(value)).toBe('0')
    expect(tone(value)).toBe('')
    expect(tone(value, 'percent')).toBe('')
  })

  it('checks precision after converting ratios to percentages', () => {
    expect(pct(-0.001, true)).toBe('-0.1%')
    expect(tone(-0.001, 'percent')).toBe('negative')
    expect(bps(-0.001, true)).toBe('0 bps')
    expect(bps(0.001, true)).toBe('0 bps')
    expect(tone(-0.001)).toBe('')
  })

  it('preserves half-unit ties on both sides of zero', () => {
    expect(pct(-0.00005, true)).toBe('-0.01%')
    expect(pct(0.00005, true)).toBe('+0.01%')
    expect(bps(-0.005, true)).toBe('-0.01 bps')
    expect(usd(0.005)).toBe('$0.01')
    expect(number(-0.005)).toBe('-0.01')
  })

  it.each([1, -1])('preserves nonzero signs and grouping for direction %i', (direction) => {
    const sign = direction > 0 ? '' : '-'
    const explicit = sign || '+'
    expect(pct(direction * 0.1234)).toBe(`${sign}12.34%`)
    expect(pct(direction * 0.1234, true)).toBe(`${explicit}12.34%`)
    expect(bps(direction * 12.34, true)).toBe(`${explicit}12.34 bps`)
    expect(usd(direction * 1250)).toBe(`${sign}$1,250.00`)
    expect(compactUsd(direction * 1250)).toBe(`${sign}$1.25K`)
    expect(number(direction * 1250.01)).toBe(`${sign}1,250.01`)
    expect(tone(direction)).toBe(direction > 0 ? 'positive' : 'negative')
  })

  it.each([null, undefined])('retains missing data placeholders for %s', (value) => {
    for (const format of [usd, compactUsd, number, pct, bps]) expect(format(value)).toBe('—')
    expect(tone(value)).toBe('')
  })
})
