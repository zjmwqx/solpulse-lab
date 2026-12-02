import { BPS, isPositive, requireNumber } from './math.js'

export interface RwaParityInput {
  tokenPriceUsd: number | null
  benchmarkPriceUsd: number | null
  liquidityUsd: number | null
  volume24hUsd: number | null
  poolPricesUsd?: readonly number[]
  orderSizeUsd?: number
}

export interface RwaParityResult {
  parityBps: number | null
  poolSpreadBps: number | null
  orderDepthPct: number | null
  turnover24h: number | null
  liquidityRisk: 'LOW' | 'MEDIUM' | 'HIGH'
}

/** Pool spread is cross-pool price dispersion. Order depth uses half-reserve as a quote-depth proxy. */
export function analyzeRwaParity({
  tokenPriceUsd,
  benchmarkPriceUsd,
  liquidityUsd,
  volume24hUsd,
  poolPricesUsd = [],
  orderSizeUsd = 1_000,
}: RwaParityInput): RwaParityResult {
  requireNumber('orderSizeUsd', orderSizeUsd)
  if (liquidityUsd !== null) requireNumber('liquidityUsd', liquidityUsd)
  if (volume24hUsd !== null) requireNumber('volume24hUsd', volume24hUsd)
  const parityBps = tokenPriceUsd !== null && benchmarkPriceUsd !== null
    && isPositive(tokenPriceUsd) && isPositive(benchmarkPriceUsd)
    ? (tokenPriceUsd / benchmarkPriceUsd - 1) * BPS
    : null

  const poolPrices = poolPricesUsd.filter(isPositive)
  let poolSpreadBps: number | null = null
  if (poolPrices.length > 1) {
    const low = Math.min(...poolPrices)
    const high = Math.max(...poolPrices)
    poolSpreadBps = (high - low) / ((high + low) / 2) * BPS
  }

  const orderDepthPct = liquidityUsd ? orderSizeUsd / (liquidityUsd / 2) : null
  const turnover24h = liquidityUsd && volume24hUsd !== null ? volume24hUsd / liquidityUsd : null
  const depthForRisk = orderDepthPct ?? Infinity
  let liquidityRisk: RwaParityResult['liquidityRisk'] = 'LOW'
  if (liquidityUsd === null || liquidityUsd < 50_000 || depthForRisk >= 0.02 || (poolSpreadBps ?? 0) >= 300) {
    liquidityRisk = 'HIGH'
  } else if (liquidityUsd < 250_000 || depthForRisk >= 0.005 || (poolSpreadBps ?? 0) >= 100) {
    liquidityRisk = 'MEDIUM'
  }
  return { parityBps, poolSpreadBps, orderDepthPct, turnover24h, liquidityRisk }
}
