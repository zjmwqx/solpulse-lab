import { BPS, isPositive, requireNumber } from './math.js'

export interface SwapFill {
  id: string
  timestamp: number
  side: 'buy' | 'sell'
  quantity: number
  fillPriceUsd: number
  feeUsd: number | null
  poolAddress: string
}

/** Timestamp is when the reference became observable, in Unix seconds. */
export interface ReferenceCandle {
  timestamp: number
  close: number
  poolAddress: string
}

export interface AuditedFill extends SwapFill {
  referencePriceUsd: number
  referenceTimestamp: number
  slippageBps: number
  slippageCostUsd: number
  totalCostUsd: number
}

export type ExecutionGrade = 'A' | 'B' | 'C' | 'D' | 'E' | 'F'

export interface SlippageReport {
  fills: AuditedFill[]
  unmatchedFills: SwapFill[]
  worstFills: AuditedFill[]
  meanSlippageBps: number | null
  weightedSlippageBps: number | null
  totalSlippageCostUsd: number
  totalFeesUsd: number
  totalCostUsd: number
  unavailableFeeCount: number
  grade: ExecutionGrade | null
}

function priorReference(references: readonly ReferenceCandle[], timestamp: number): ReferenceCandle | undefined {
  let lower = 0
  let upper = references.length
  while (lower < upper) {
    const index = Math.floor((lower + upper) / 2)
    if (references[index].timestamp <= timestamp) lower = index + 1
    else upper = index
  }
  return references[lower - 1]
}

function gradeExecution(costBps: number): ExecutionGrade {
  const score = Math.round(costBps * 1e6) / 1e6
  if (score <= 10) return 'A'
  if (score <= 25) return 'B'
  if (score <= 50) return 'C'
  if (score <= 100) return 'D'
  if (score <= 200) return 'E'
  return 'F'
}

export function auditSlippage(
  fills: readonly SwapFill[],
  references: readonly ReferenceCandle[],
  maxReferenceAgeSeconds = 3_600,
): SlippageReport {
  requireNumber('maxReferenceAgeSeconds', maxReferenceAgeSeconds)
  const referenceByPool = new Map<string, ReferenceCandle[]>()

  for (const reference of references) {
    // Zero-price, missing, and invalid candles cannot serve as benchmarks.
    if (!reference.poolAddress || !isPositive(reference.close)
      || !Number.isFinite(reference.timestamp) || reference.timestamp < 0) continue
    let poolReferences = referenceByPool.get(reference.poolAddress)
    if (!poolReferences) {
      poolReferences = []
      referenceByPool.set(reference.poolAddress, poolReferences)
    }
    poolReferences.push(reference)
  }

  for (const poolReferences of referenceByPool.values()) {
    poolReferences.sort((a, b) => a.timestamp - b.timestamp)
  }

  const audited: AuditedFill[] = []
  const unmatchedFills: SwapFill[] = []
  let totalReferenceNotionalUsd = 0
  let totalSlippageCostUsd = 0
  let totalSlippageBps = 0
  let totalFeesUsd = 0
  let unavailableFeeCount = 0

  for (const fill of fills) {
    requireNumber('timestamp', fill.timestamp)
    requireNumber('quantity', fill.quantity, Number.MIN_VALUE)
    requireNumber('fillPriceUsd', fill.fillPriceUsd, Number.MIN_VALUE)
    if (fill.side !== 'buy' && fill.side !== 'sell') throw new RangeError('Invalid fill side')
    if (fill.feeUsd === null) unavailableFeeCount++
    else {
      requireNumber('feeUsd', fill.feeUsd)
      totalFeesUsd += fill.feeUsd
    }

    const reference = priorReference(referenceByPool.get(fill.poolAddress) ?? [], fill.timestamp)
    if (!reference || fill.timestamp - reference.timestamp > maxReferenceAgeSeconds) {
      unmatchedFills.push(fill)
      continue
    }

    const direction = fill.side === 'buy' ? 1 : -1
    const difference = (fill.fillPriceUsd - reference.close) * direction
    const slippageBps = difference / reference.close * BPS
    const slippageCostUsd = difference * fill.quantity
    audited.push({
      ...fill,
      referencePriceUsd: reference.close,
      referenceTimestamp: reference.timestamp,
      slippageBps,
      slippageCostUsd,
      totalCostUsd: slippageCostUsd + (fill.feeUsd ?? 0),
    })
    totalReferenceNotionalUsd += reference.close * fill.quantity
    totalSlippageCostUsd += slippageCostUsd
    totalSlippageBps += slippageBps
  }

  const weightedSlippageBps = totalReferenceNotionalUsd > 0
    ? totalSlippageCostUsd / totalReferenceNotionalUsd * BPS
    : null

  return {
    fills: audited,
    unmatchedFills,
    worstFills: [...audited].sort((a, b) => b.slippageCostUsd - a.slippageCostUsd).slice(0, 5),
    meanSlippageBps: audited.length ? totalSlippageBps / audited.length : null,
    weightedSlippageBps,
    totalSlippageCostUsd,
    totalFeesUsd,
    totalCostUsd: totalSlippageCostUsd + totalFeesUsd,
    unavailableFeeCount,
    grade: weightedSlippageBps === null ? null : gradeExecution(weightedSlippageBps),
  }
}
