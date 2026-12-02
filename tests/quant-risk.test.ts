import { describe, expect, it } from 'vitest'
import { analyzeRwaParity, auditSlippage, DEFAULT_PRICE_SHOCKS, planLp } from '../shared/quant/index.js'
import type { ReferenceCandle, LpPlanInput, SwapFill } from '../shared/quant/index.js'

const reference: ReferenceCandle = { timestamp: 100, poolAddress: 'pool-a', close: 10 }
const fill: SwapFill = {
  id: 'a',
  timestamp: 100,
  poolAddress: 'pool-a',
  side: 'buy',
  quantity: 20,
  fillPriceUsd: 10.2,
  feeUsd: 1.25,
}

describe('wallet slippage audit', () => {
  it('signs buy, sell and improved execution against a common price direction', () => {
    const report = auditSlippage([
      fill,
      { ...fill, id: 'b', side: 'sell', quantity: 10, fillPriceUsd: 9.9, feeUsd: 0.3 },
      { ...fill, id: 'c', quantity: 1, fillPriceUsd: 9.5, feeUsd: null },
      { ...fill, id: 'other', poolAddress: 'pool-c', feeUsd: 0.5 },
    ], [reference])
    for (const [i, bps, cost] of [[0, 200, 4], [1, 100, 1], [2, -500, -0.5]]) {
      expect(report.fills[i].slippageBps).toBeCloseTo(bps, 10)
      expect(report.fills[i].slippageCostUsd).toBeCloseTo(cost, 10)
    }
    expect(report.unmatchedFills.map((item) => item.id)).toEqual(['other'])
    expect(report.worstFills.map((item) => item.id)).toEqual(['a', 'b', 'c'])
    expect(report.meanSlippageBps).toBeCloseTo(-200 / 3, 10)
    expect(report.totalSlippageCostUsd).toBeCloseTo(4.5, 10)
    expect(report.weightedSlippageBps).toBeCloseTo(4.5 / 310 * 10_000, 10)
    expect(report.totalFeesUsd).toBeCloseTo(2.05, 10)
    expect(report.fills[2].totalCostUsd).toBe(-0.5)
    expect(report.totalCostUsd).toBeCloseTo(6.55, 10)
    expect(report.unavailableFeeCount).toBe(1)
    expect(report.grade).toBe('E')
  })

  it('uses only the closest observed reference from the same pool, including exact timestamps', () => {
    const report = auditSlippage([
      { ...fill, timestamp: 199 },
      { ...fill, id: 'exact', timestamp: 200 },
      { ...fill, id: 'outside', timestamp: 700 },
      { ...fill, id: 'early', timestamp: 90 },
    ], [
      { ...reference, timestamp: 200, close: 11 },
      { ...reference, poolAddress: 'pool-b', timestamp: 196, close: 5 },
      { ...reference, timestamp: 198, close: 0 },
      { ...reference, timestamp: 195, close: 9 },
      { ...reference, poolAddress: '', timestamp: 190, close: 6 },
      { ...reference, timestamp: -1, close: 6 },
      { ...reference, timestamp: Infinity, close: 6 },
      { ...reference, timestamp: 197, close: NaN },
      reference,
    ], 10)
    expect(report.fills.map(({ id, referenceTimestamp, referencePriceUsd }) =>
      [id, referenceTimestamp, referencePriceUsd])).toEqual([['a', 195, 9], ['exact', 200, 11]])
    expect(report.unmatchedFills.map((item) => item.id)).toEqual(['outside', 'early'])
  })

  it('grades all six bands and ranks the five largest dollar costs', () => {
    const cases = [[0, 'A'], [10, 'A'], [25, 'B'], [50, 'C'], [100, 'D'], [200, 'E'], [200.00001, 'F']] as const
    for (const [bps, grade] of cases) {
      const prices = [{ ...fill, fillPriceUsd: 10 * (1 + bps / 10_000) }]
      expect(auditSlippage(prices, [reference], 0).grade).toBe(grade)
    }
    const fills = Array.from({ length: 10 }, (_, i) => ({ ...fill, id: String(i), quantity: i + 1 }))
    const result = auditSlippage(fills, [reference])
    expect(result.worstFills.map((item) => item.id)).toEqual(['9', '8', '7', '6', '5'])
  })

  it('leaves grades and rates unavailable when no trades can be compared', () => {
    expect(auditSlippage([fill], [])).toMatchObject({
      grade: null,
      meanSlippageBps: null,
      weightedSlippageBps: null,
      totalCostUsd: 1.25,
      totalSlippageCostUsd: 0,
      worstFills: [],
      unmatchedFills: [fill],
    })
  })

  it('rejects invalid fill prices, quantities, sides, timestamps, and fees', () => {
    for (const invalid of [
      { quantity: 0 }, { fillPriceUsd: 0 }, { feeUsd: -1 }, { timestamp: NaN }, { side: 'x' as SwapFill['side'] },
    ]) {
      expect(() => auditSlippage([{ ...fill, ...invalid }], [reference])).toThrow(RangeError)
    }
    expect(() => auditSlippage([], [], -1)).toThrow('maxReferenceAgeSeconds')
  })
})

const lp = {
  model: 'constant_product',
  positionUsd: 1_000,
  volume24hUsd: 100_000,
  reserveUsd: 1_000_000,
  feeBps: 30,
} satisfies LpPlanInput

describe('LP price shocks', () => {
  it('matches the exact 50/50 constant-product formula at every default shock', () => {
    const result = planLp(lp)
    expect(result.modelAssumption).toBe('CONSTANT_PRODUCT')
    expect(result.concentrationMultiplier).toBe(1)
    expect(result.historicalFeeApr).toBeCloseTo(0.1095, 12)
    expect(result.feeApr).toBeCloseTo(result.historicalFeeApr, 12)
    expect(result.estimatedFeeIncomeUsd).toBeCloseTo(9, 12)
    expect(DEFAULT_PRICE_SHOCKS).toHaveLength(28)
    expect(result.scenarios[0].shock).toBe(-0.7)
    expect(result.scenarios.at(-1)?.shock).toBe(2)
    for (const point of result.scenarios) {
      const ratio = 1 + point.shock
      expect(point.impermanentLoss).toBeCloseTo(2 * Math.sqrt(ratio) / (1 + ratio) - 1, 12)
      expect(point.lpValueUsd).toBeCloseTo(1_000 * Math.sqrt(ratio), 12)
      expect(point.inRange).toBe(true)
    }
    expect(result.scenarios[7]).toMatchObject({ impermanentLoss: 0, breakevenDays: 0 })
  })

  it('matches CLMM inventory within and beyond its square-root price boundaries', () => {
    const results = planLp({
      ...lp,
      model: 'clmm',
      lowerPriceRatio: 0.25,
      upperPriceRatio: 4,
      shocks: [-0.9, 0, 1.25, 3, 4],
    })
    expect(results.concentrationMultiplier).toBe(2)
    expect(results.feeApr).toBeCloseTo(0.219, 10)
    const [low, flat, inside, upperBoundary, high] = results.scenarios
    expect(low.lpValueUsd).toBeCloseTo(150, 12)
    expect(low.holdValueUsd).toBeCloseTo(550, 12)
    expect(low).toMatchObject({ feeIncomeUsd: 0, inRange: false, breakevenDays: null })
    expect(flat.lpValueUsd).toBe(1_000)
    expect(flat.impermanentLossUsd).toBe(0)
    expect(inside.lpValueUsd).toBeCloseTo(1_375, 10)
    expect(inside.holdValueUsd).toBe(1_625)
    expect(inside.impermanentLoss).toBeCloseTo(-250 / 1_625, 10)
    expect(inside.breakevenDays).toBeCloseTo(250 / 0.6, 10)
    expect(inside.netPnlUsd).toBeCloseTo(393, 10)
    expect(inside.netVsHoldUsd).toBeCloseTo(-232, 10)
    expect(upperBoundary).toMatchObject({ lpValueUsd: 1_500, feeIncomeUsd: 0, breakevenDays: null })
    expect(high.lpValueUsd).toBe(1_500)
    expect(high.holdValueUsd).toBe(3_000)
  })

  it('estimates fee income from observed run rate and caps it at the entire pool fee volume', () => {
    const result = planLp({ ...lp, model: 'clmm', positionUsd: lp.reserveUsd, horizonDays: 2, shocks: [0] })
    expect(result.estimatedFeeIncomeUsd).toBeCloseTo(600, 10)
    expect(result.scenarios[0].netPnlUsd).toBeCloseTo(600, 8)
  })

  it('applies exact discrete DLMM inventory conversion at crossed bin prices', () => {
    const result = planLp({
      ...lp,
      model: 'dlmm',
      lowerPriceRatio: 0.8,
      upperPriceRatio: 1.2,
      shocks: [-0.5, 0, 0.1, 0.4],
      bins: [
        { priceRatio: 0.8, baseUnits: 0, quoteUnits: 20 },
        { priceRatio: 1, baseUnits: 20, quoteUnits: 10 },
        { priceRatio: 1.2, baseUnits: 50, quoteUnits: 0 },
      ],
    })
    expect(result.modelAssumption).toBe('DLMM_BINS')
    const [low, spot, inside, high] = result.scenarios
    expect(low.lpValueUsd).toBeCloseTo(525, 12)
    expect(low.holdValueUsd).toBeCloseTo(650, 12)
    expect(low.impermanentLossUsd).toBeCloseTo(-125, 12)
    expect(spot.impermanentLoss).toBe(0)
    expect(inside.lpValueUsd).toBeCloseTo(1_050, 12)
    expect(inside.holdValueUsd).toBeCloseTo(1_070, 12)
    expect(high.lpValueUsd).toBeCloseTo(1_100, 12)
    expect(high.holdValueUsd).toBeCloseTo(1_280, 12)
  })

  it('labels DLMM estimates without inventory as proxies and handles pools with no depth', () => {
    for (const bins of [undefined, []]) {
      const result = planLp({ ...lp, model: 'dlmm', reserveUsd: 0, shocks: [0, 0.1], bins })
      expect(result.modelAssumption).toBe('DLMM_CLMM_PROXY')
      expect(result.historicalFeeApr).toBe(0)
      expect(result.feeApr).toBe(0)
      expect(result.scenarios[0].breakevenDays).toBe(0)
      expect(result.scenarios[1].breakevenDays).toBeNull()
    }
  })

  it('rejects unsupported models, nonpositive prices, and inconsistent bin inventory', () => {
    for (const input of [
      { model: 'wrong' as LpPlanInput['model'] },
      { positionUsd: 0 },
      { shocks: [-1] },
      { model: 'clmm' as const, lowerPriceRatio: 1, upperPriceRatio: 1 },
      { model: 'clmm' as const, lowerPriceRatio: 1.1 },
      { model: 'dlmm' as const, bins: [{ priceRatio: 0.9, baseUnits: 1, quoteUnits: 0 }] },
      { model: 'dlmm' as const, bins: [{ priceRatio: 1.1, baseUnits: 0, quoteUnits: 1 }] },
      { model: 'dlmm' as const, bins: [{ priceRatio: 1, baseUnits: 0, quoteUnits: 0 }] },
    ]) {
      expect(() => planLp({ ...lp, ...input })).toThrow(RangeError)
    }
  })
})

const rwa = {
  tokenPriceUsd: 101,
  benchmarkPriceUsd: 100,
  liquidityUsd: 500_000,
  volume24hUsd: 125_000,
  poolPricesUsd: [100, 101],
}

describe('tokenized asset parity', () => {
  it('measures premium, cross-pool dispersion, turnover and approximate order depth', () => {
    const result = analyzeRwaParity(rwa)
    expect(result.parityBps).toBeCloseTo(100, 12)
    expect(result.poolSpreadBps).toBeCloseTo(1 / 100.5 * 10_000, 12)
    expect(result.orderDepthPct).toBeCloseTo(0.004, 12)
    expect(result.turnover24h).toBe(0.25)
    expect(result.liquidityRisk).toBe('LOW')
    expect(analyzeRwaParity({ ...rwa, tokenPriceUsd: 99 }).parityBps).toBeCloseTo(-100, 12)
  })

  it('leaves unavailable benchmarks and invalid observations unpriced', () => {
    for (const input of [
      { benchmarkPriceUsd: null },
      { tokenPriceUsd: null },
      { tokenPriceUsd: 0 },
      { benchmarkPriceUsd: -2 },
    ]) {
      expect(analyzeRwaParity({ ...rwa, ...input }).parityBps).toBeNull()
    }
    expect(analyzeRwaParity({
      tokenPriceUsd: null, benchmarkPriceUsd: null, liquidityUsd: null, volume24hUsd: null,
    })).toEqual({ parityBps: null, poolSpreadBps: null, orderDepthPct: null, turnover24h: null, liquidityRisk: 'HIGH' })
    const invalid = analyzeRwaParity({ ...rwa, poolPricesUsd: [0, Infinity, NaN, 1], volume24hUsd: null })
    expect(invalid.poolSpreadBps).toBeNull()
    expect(invalid.turnover24h).toBeNull()
  })

  it('raises risk on depth, reserve size and price dispersion independently', () => {
    expect(analyzeRwaParity({ ...rwa, liquidityUsd: 49_999 }).liquidityRisk).toBe('HIGH')
    expect(analyzeRwaParity({ ...rwa, orderSizeUsd: 5_000 }).liquidityRisk).toBe('HIGH')
    expect(analyzeRwaParity({ ...rwa, poolPricesUsd: [10, 20] }).liquidityRisk).toBe('HIGH')
    expect(analyzeRwaParity({ ...rwa, liquidityUsd: 200_000 }).liquidityRisk).toBe('MEDIUM')
    expect(analyzeRwaParity({ ...rwa, orderSizeUsd: 1_500 }).liquidityRisk).toBe('MEDIUM')
    expect(analyzeRwaParity({ ...rwa, poolPricesUsd: [100, 102] }).liquidityRisk).toBe('MEDIUM')
    expect(analyzeRwaParity({ ...rwa, liquidityUsd: 0 }).orderDepthPct).toBeNull()
    expect(() => analyzeRwaParity({ ...rwa, orderSizeUsd: -1 })).toThrow('orderSizeUsd')
  })
})
