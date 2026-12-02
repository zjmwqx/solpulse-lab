import { describe, expect, it } from 'vitest'
import { calculateImpactBps, runBacktest } from '../shared/quant/index.js'
import type { BacktestConfig, Candle } from '../shared/quant/index.js'

const DAY = 86_400

function candles(prices: readonly number[]): Candle[] {
  return prices.map((price, i) => ({
    timestamp: i * DAY,
    open: price,
    high: price,
    low: price,
    close: price,
  }))
}

const momentum = {
  strategy: 'momentum_breakout',
  initialCapitalUsd: 10_000,
  orderSizeUsd: 1_000,
  feeBps: 0,
  baseSlippageBps: 0,
  impactCoefficientBps: 0,
  poolLiquidityUsd: 10_000,
  lookback: 2,
  stopLossPct: 0,
} satisfies BacktestConfig

describe('spot backtest execution', () => {
  it('executes on the next bar and reconciles fees, impact, and equity to the cent', () => {
    const input = Object.freeze(candles([100, 100, 110, 100, 120]).reverse())
    const result = runBacktest(input, {
      ...momentum,
      feeBps: 100,
      baseSlippageBps: 10,
      impactCoefficientBps: 100,
    })
    expect(input[0].timestamp).toBe(4 * DAY)
    expect(result.trades).toHaveLength(1)
    const trade = result.trades[0]
    expect(trade.entryTimestamp).toBe(3 * DAY)
    expect(trade.exitTimestamp).toBe(4 * DAY)
    expect(trade.exitReason).toBe('signal')
    expect(trade.entryPrice).toBeCloseTo(100.20, 10)
    expect(trade.exitPrice).toBeCloseTo(119.736, 10)
    expect(trade.entryImpactBps).toBe(20)
    expect(trade.exitImpactBps).toBe(22)
    expect(trade.quantity).toBe(10)
    expect(trade.feesUsd).toBeCloseTo(21.9936, 10)
    expect(trade.slippageUsd).toBeCloseTo(4.64, 10)
    expect(trade.pnlUsd).toBeCloseTo(173.3664, 10)
    expect(trade.returnPct).toBeCloseTo(173.3664 / 1012.02, 10)
    expect(result.metrics.totalFeesUsd).toBeCloseTo(trade.feesUsd, 10)
    expect(result.metrics.totalSlippageUsd).toBeCloseTo(trade.slippageUsd, 10)
    expect(result.metrics.endingEquityUsd).toBeCloseTo(10_173.3664, 10)
    expect(result.openPosition).toBe(false)
  })

  it('sizes entries to available cash including quote fees and nonlinear impact', () => {
    const result = runBacktest(candles([100, 100, 110, 100]), {
      ...momentum,
      initialCapitalUsd: 100,
      feeBps: 100,
      baseSlippageBps: 10,
      impactCoefficientBps: 100,
    })
    const trade = result.trades[0]
    expect(trade.quantity).toBeLessThan(1)
    expect(trade.entryPrice * trade.quantity * 1.01).toBeCloseTo(100, 10)
    expect(result.metrics.endingEquityUsd).toBeCloseTo(trade.exitPrice * trade.quantity * 0.99, 10)
  })

  it('exits at the stop when the bar touches the stop intraday', () => {
    const input = candles([100, 100, 110, 110, 95, 95])
    input[4] = { ...input[4], open: 108, high: 109 }
    const result = runBacktest(input, { ...momentum, stopLossPct: 0.1 })
    expect(result.trades[0]).toMatchObject({ exitReason: 'stop_loss', exitMarketPrice: 99 })
    expect(result.trades[0].pnlUsd).toBeCloseTo(-100, 10)
  })

  it('exits at the opening price when the market gaps through the stop', () => {
    const result = runBacktest(candles([100, 100, 110, 110, 70]), { ...momentum, stopLossPct: 0.1 })
    expect(result.trades[0]).toMatchObject({ exitReason: 'stop_loss', exitMarketPrice: 70 })
    expect(result.metrics.totalReturn).toBeCloseTo((70 / 110 - 1) / 10, 10)
  })

  it('prevents trades when liquidity is zero, order size is zero, or impact exceeds the order price', () => {
    const input = candles([100, 100, 110, 120, 90])
    expect(calculateImpactBps(1_000, 0, 5, 5_000)).toBe(Infinity)
    expect(calculateImpactBps(1_000, 25_000, 20, 5_000)).toBe(220)
    for (const config of [{ poolLiquidityUsd: 0 }, { orderSizeUsd: 0 }, { poolLiquidityUsd: 1, impactCoefficientBps: 100 }]) {
      const result = runBacktest(input, { ...momentum, ...config })
      expect(result.trades).toEqual([])
      expect(result.metrics.endingEquityUsd).toBe(10_000)
      expect(result.openPosition).toBe(false)
    }
  })

  it('does not fill a pending buy when the next open is zero', () => {
    expect(runBacktest(candles([100, 100, 110, 0]), momentum).trades).toEqual([])
  })

  it('keeps a rugged pool loss and never invents a liquidation at zero depth', () => {
    const input = candles([100, 100, 110, 110, 0, 1])
    input[4].liquidityUsd = 0
    input[5].liquidityUsd = 0
    const result = runBacktest(input, { ...momentum, orderSizeUsd: 10_000, stopLossPct: 0.1 })
    expect(result.equityCurve[4].equityUsd).toBe(0)
    expect(result.metrics.maxDrawdown).toBe(1)
    expect(result.metrics.sharpe).toBeNull()
    expect(result.metrics.sortino).toBeNull()
    expect(result.openPosition).toBe(true)
    expect(result.trades).toEqual([])
  })

  it('marks an open illiquid position and reports its already-paid fees', () => {
    const input = candles([100, 100, 110, 110, 0])
    input[4].liquidityUsd = 0
    const result = runBacktest(input, { ...momentum, stopLossPct: 0.1, feeBps: 25, baseSlippageBps: 5 })
    expect(result.equityCurve[4].equityUsd).toBeCloseTo(8_996.99875, 10)
    expect(result.metrics.totalFeesUsd).toBeCloseTo(2.50125, 10)
    expect(result.metrics.totalSlippageUsd).toBeCloseTo(0.5, 10)
    expect(result.trades).toEqual([])
    expect(result.openPosition).toBe(true)
  })

  it('keeps an open position if closing impact exceeds the market value', () => {
    const input = candles([100, 100, 110, 110, 120])
    input[4].liquidityUsd = 1
    const result = runBacktest(input, { ...momentum, impactCoefficientBps: 100 })
    expect(result.trades).toHaveLength(0)
    expect(result.openPosition).toBe(true)
    expect(result.metrics.endingEquityUsd).toBeGreaterThan(10_000)
  })

  it('keeps an unsellable position even if an invalid price is paired with positive depth', () => {
    const result = runBacktest(candles([100, 100, 110, 110, 0]), { ...momentum, stopLossPct: 0.1 })
    expect(result.trades).toHaveLength(0)
    expect(result.openPosition).toBe(true)
    expect(result.metrics.endingEquityUsd).toBe(9_000)
  })

  it('uses per-candle liquidity in preference to fallback liquidity', () => {
    const input = candles([100, 100, 110, 110])
    input[3].liquidityUsd = 100_000
    const result = runBacktest(input, { ...momentum, poolLiquidityUsd: 0, impactCoefficientBps: 100 })
    expect(result.trades[0]).toMatchObject({ entryImpactBps: 1, exitReason: 'end_of_test' })
    expect(result.trades[0].exitImpactBps).toBeCloseTo(1, 12)
  })
})

describe('strategy signals and portfolio metrics', () => {
  it('buys a mean-reversion deviation and sells the recovery on ensuing opens', () => {
    const result = runBacktest(candles([100, 102, 80, 81, 100, 101]), { ...momentum, strategy: 'mean_reversion' })
    expect(result.trades[0]).toMatchObject({ entryMarketPrice: 81, exitMarketPrice: 101, exitReason: 'signal' })
    expect(result.metrics.winRate).toBe(1)
    expect(result.metrics.profitFactor).toBeNull()
  })

  it('resizes a volatile trend based on returns observable before the entry', () => {
    const result = runBacktest(candles([100, 105, 130, 128, 140]), {
      ...momentum,
      strategy: 'vol_target_trend',
      targetVolatility: 0.25,
    })
    const ratioDifference = (130 / 105 - 1) - (105 / 100 - 1)
    const annualVol = ratioDifference / Math.sqrt(2) * Math.sqrt(365)
    expect(result.trades[0].quantity * 128).toBeCloseTo(1_000 * 0.25 / annualVol, 10)
    expect(result.trades[0].exitReason).toBe('end_of_test')
  })

  it('retains full size for constant returns or a target above realized vol', () => {
    for (const prices of [[1, 2, 4, 8], [100, 101, 103, 104]]) {
      const result = runBacktest(candles(prices), { ...momentum, strategy: 'vol_target_trend', targetVolatility: 2 })
      expect(result.trades[0].quantity * prices[3]).toBeCloseTo(1_000, 10)
    }
  })

  it('computes annualized Sharpe, Sortino, CAGR and signed underwater drawdown', () => {
    const result = runBacktest(candles([100, 100, 110, 110, 88, 121]), { ...momentum, orderSizeUsd: 1_100 })
    const returns = [0, 0, 0, -0.022, 10_110 / 9_780 - 1]
    const avg = returns.reduce((sum, value) => sum + value, 0) / 5
    const sampleDeviation = Math.sqrt(returns.reduce((sum, value) => sum + (value - avg) ** 2, 0) / 4)
    expect(result.metrics.sharpe).toBeCloseTo(avg / sampleDeviation * Math.sqrt(365), 10)
    expect(result.metrics.sortino).toBeCloseTo(avg / (0.022 / Math.sqrt(5)) * Math.sqrt(365), 10)
    expect(result.metrics.cagr).toBeCloseTo(1.011 ** (365 / 5) - 1, 10)
    expect(result.metrics.annualizedReturn).toBe(result.metrics.cagr)
    expect(result.metrics.totalReturn).toBeCloseTo(0.011, 10)
    expect(result.metrics.maxDrawdown).toBeCloseTo(0.022, 10)
    expect(result.drawdownSeries[4].drawdown).toBeCloseTo(-0.022, 10)
    expect(result.drawdownSeries[5].drawdown).toBe(0)
    expect(result.drawdownSeries.every((point) => point.drawdown <= 0)).toBe(true)
  })

  it('measures profit factor and win rate from round trips', () => {
    const result = runBacktest(candles([100, 100, 120, 100, 120, 130, 130, 110, 100]), momentum)
    expect(result.trades).toHaveLength(2)
    expect(result.metrics.profitFactor).toBeCloseTo(200 / (1_000 * (1 - 100 / 130)), 10)
    expect(result.metrics.winRate).toBe(0.5)
  })

  it('reports null risk-adjusted metrics for empty data or zero risk', () => {
    const empty = runBacktest([], { strategy: 'momentum_breakout' })
    expect(empty.metrics).toMatchObject({ sharpe: null, sortino: null, cagr: null, profitFactor: null, maxDrawdown: 0 })
    const flat = runBacktest(candles([3, 3, 3, 3]), momentum)
    expect(flat.metrics).toMatchObject({ sharpe: null, sortino: null, cagr: 0, totalReturn: 0, winRate: 0 })
  })

  it('returns finite annualization data or null rather than an overflow', () => {
    const input = candles([1, 1, 1.01, 1, 500]).map((candle, i) => ({ ...candle, timestamp: i }))
    const result = runBacktest(input, momentum)
    expect(result.metrics.totalReturn).toBeGreaterThan(1)
    expect(result.metrics.cagr).toBeNull()
  })

  it('rejects invalid configuration and malformed candle data', () => {
    expect(() => runBacktest([], { ...momentum, strategy: 'invalid' as BacktestConfig['strategy'] })).toThrow('Unsupported strategy')
    expect(() => runBacktest([], { ...momentum, lookback: 2.5 })).toThrow('integer')
    expect(() => runBacktest([], { ...momentum, lookback: 1 })).toThrow('lookback')
    const input = candles([1, 1])
    expect(() => runBacktest([input[0], input[0]], momentum)).toThrow('unique')
    expect(() => runBacktest([{ ...input[0], low: 2 }], momentum)).toThrow('low')
    expect(() => runBacktest([{ ...input[0], liquidityUsd: -1 }], momentum)).toThrow('liquidityUsd')
  })
})
