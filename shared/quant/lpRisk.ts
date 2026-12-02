import { BPS, DAYS_PER_YEAR, requireNumber } from './math.js'

export type LpModel = 'constant_product' | 'clmm' | 'dlmm'
export type LpModelAssumption = 'CONSTANT_PRODUCT' | 'CLMM_CONTINUOUS' | 'DLMM_BINS' | 'DLMM_CLMM_PROXY'

/** Inventory held by this position in a bin. Prices and quote units use spot price normalized to 1. */
export interface DlmmBin {
  priceRatio: number
  baseUnits: number
  quoteUnits: number
}

export interface LpPlanInput {
  model: LpModel
  positionUsd: number
  lowerPriceRatio?: number
  upperPriceRatio?: number
  volume24hUsd: number
  reserveUsd: number
  feeBps: number
  horizonDays?: number
  shocks?: readonly number[]
  bins?: readonly DlmmBin[]
}

export interface LpScenario {
  shock: number
  impermanentLoss: number
  impermanentLossUsd: number
  lpValueUsd: number
  holdValueUsd: number
  feeIncomeUsd: number
  netPnlUsd: number
  netVsHoldUsd: number
  breakevenDays: number | null
  inRange: boolean
}

export interface LpPlanResult {
  modelAssumption: LpModelAssumption
  concentrationMultiplier: number
  historicalFeeApr: number
  feeApr: number
  estimatedFeeIncomeUsd: number
  scenarios: LpScenario[]
}

export const DEFAULT_PRICE_SHOCKS = Object.freeze(
  Array.from({ length: 28 }, (_, index) => (index * 10 - 70) / 100),
)

function validateBins(bins: readonly DlmmBin[], lower: number, upper: number): void {
  for (const bin of bins) {
    requireNumber('bin.priceRatio', bin.priceRatio, lower, upper)
    requireNumber('bin.baseUnits', bin.baseUnits)
    requireNumber('bin.quoteUnits', bin.quoteUnits)
    if ((bin.priceRatio < 1 && bin.baseUnits > 0) || (bin.priceRatio > 1 && bin.quoteUnits > 0)) {
      throw new RangeError('Inactive DLMM bins must hold only the token consistent with their spot side')
    }
  }
}

function valueDlmm(bins: readonly DlmmBin[], priceRatio: number): number {
  return bins.reduce((value, bin) => {
    if (priceRatio < bin.priceRatio) {
      return value + (bin.baseUnits + bin.quoteUnits / bin.priceRatio) * priceRatio
    }
    return value + bin.quoteUnits + bin.baseUnits * bin.priceRatio
  }, 0)
}

/** Static shock from spot with a flat post-shock price. Income uses the current 24h fee run rate. */
export function planLp(input: LpPlanInput): LpPlanResult {
  const {
    model,
    positionUsd,
    lowerPriceRatio = 0.8,
    upperPriceRatio = 1.2,
    volume24hUsd,
    reserveUsd,
    feeBps,
    horizonDays = 30,
    shocks = DEFAULT_PRICE_SHOCKS,
    bins,
  } = input
  if (!['constant_product', 'clmm', 'dlmm'].includes(model)) throw new RangeError('Unsupported LP model')
  requireNumber('positionUsd', positionUsd, Number.EPSILON)
  requireNumber('reserveUsd', reserveUsd)
  requireNumber('volume24hUsd', volume24hUsd)
  requireNumber('feeBps', feeBps, 0, BPS)
  requireNumber('horizonDays', horizonDays)

  const concentrated = model !== 'constant_product'
  if (concentrated) {
    requireNumber('lowerPriceRatio', lowerPriceRatio, Number.MIN_VALUE, 1)
    requireNumber('upperPriceRatio', upperPriceRatio, 1)
    if (lowerPriceRatio === 1 && upperPriceRatio === 1) throw new RangeError('LP range must have positive width')
  }
  const exactBins = model === 'dlmm' && bins?.length ? bins : undefined
  if (exactBins) validateBins(exactBins, lowerPriceRatio, upperPriceRatio)

  const lowerRoot = concentrated ? Math.sqrt(lowerPriceRatio) : 0
  const inverseUpperRoot = concentrated ? 1 / Math.sqrt(upperPriceRatio) : 0
  const base = 1 - inverseUpperRoot
  const quote = 1 - lowerRoot
  const concentrationMultiplier = 2 / (base + quote)
  const initialBase = exactBins?.reduce((sum, bin) => sum + bin.baseUnits, 0) ?? base
  const initialQuote = exactBins?.reduce((sum, bin) => sum + bin.quoteUnits, 0) ?? quote
  const initialValue = initialBase + initialQuote
  requireNumber('initial inventory value', initialValue, Number.MIN_VALUE)
  const allocation = positionUsd / initialValue

  const poolFeesPerDay = volume24hUsd * feeBps / BPS
  const historicalFeeApr = reserveUsd > 0 ? poolFeesPerDay / reserveUsd * DAYS_PER_YEAR : 0
  const feesPerDay = Math.min(poolFeesPerDay, historicalFeeApr / DAYS_PER_YEAR * concentrationMultiplier * positionUsd)
  const feeApr = feesPerDay / positionUsd * DAYS_PER_YEAR
  const estimatedFeeIncomeUsd = feesPerDay * horizonDays

  return {
    modelAssumption: {
      constant_product: 'CONSTANT_PRODUCT',
      clmm: 'CLMM_CONTINUOUS',
      dlmm: exactBins ? 'DLMM_BINS' : 'DLMM_CLMM_PROXY',
    }[model] as LpModelAssumption,
    concentrationMultiplier,
    historicalFeeApr,
    feeApr,
    estimatedFeeIncomeUsd,
    scenarios: shocks.map((shock) => {
      requireNumber('shock', shock, -1 + Number.EPSILON)
      const priceRatio = 1 + shock
      const root = Math.sqrt(priceRatio)
      const inRange = !concentrated || (priceRatio >= lowerPriceRatio && priceRatio < upperPriceRatio)
      const boundedRoot = Math.min(Math.max(root, lowerRoot), 1 / inverseUpperRoot)
      const valuePerLiquidity = (1 / boundedRoot - inverseUpperRoot) * priceRatio + boundedRoot - lowerRoot
      const lpValueUsd = allocation * (exactBins ? valueDlmm(exactBins, priceRatio) : valuePerLiquidity)
      const holdValueUsd = allocation * (initialBase * priceRatio + initialQuote)
      // Remove floating-point residue when LP and hold theoretically coincide.
      const relativeLoss = lpValueUsd / holdValueUsd - 1
      const impermanentLoss = Math.abs(relativeLoss) <= 4 * Number.EPSILON ? 0 : relativeLoss
      const impermanentLossUsd = impermanentLoss * holdValueUsd
      const activeFeePerDay = inRange ? feesPerDay : 0
      const feeIncomeUsd = activeFeePerDay * horizonDays
      let breakevenDays: number | null = 0
      if (impermanentLossUsd < 0) {
        breakevenDays = activeFeePerDay > 0 ? -impermanentLossUsd / activeFeePerDay : null
      }

      return {
        shock,
        impermanentLoss,
        impermanentLossUsd,
        lpValueUsd,
        holdValueUsd,
        feeIncomeUsd,
        netPnlUsd: lpValueUsd - positionUsd + feeIncomeUsd,
        netVsHoldUsd: impermanentLossUsd + feeIncomeUsd,
        breakevenDays,
        inRange,
      }
    }),
  }
}
