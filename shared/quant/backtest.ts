import { BPS, isPositive, mean, requireNumber, SECONDS_PER_YEAR, sumSquaredDeviations } from './math.js'

export type BacktestStrategy = 'momentum_breakout' | 'mean_reversion' | 'vol_target_trend'

export interface Candle {
  timestamp: number
  open: number
  high: number
  low: number
  close: number
  volume?: number
  liquidityUsd?: number
}

export interface BacktestConfig {
  strategy: BacktestStrategy
  initialCapitalUsd?: number
  orderSizeUsd?: number
  feeBps?: number
  baseSlippageBps?: number
  impactCoefficientBps?: number
  poolLiquidityUsd?: number
  lookback?: number
  stopLossPct?: number
  targetVolatility?: number
}

export type ExitReason = 'signal' | 'stop_loss' | 'end_of_test'

export interface BacktestTrade {
  entryTimestamp: number
  exitTimestamp: number
  entryPrice: number
  exitPrice: number
  entryMarketPrice: number
  exitMarketPrice: number
  quantity: number
  pnlUsd: number
  returnPct: number
  feesUsd: number
  slippageUsd: number
  entryImpactBps: number
  exitImpactBps: number
  exitReason: ExitReason
}

export interface BacktestMetrics {
  totalReturn: number
  cagr: number | null
  annualizedReturn: number | null
  sharpe: number | null
  sortino: number | null
  maxDrawdown: number
  profitFactor: number | null
  winRate: number
  endingEquityUsd: number
  tradeCount: number
  totalFeesUsd: number
  totalSlippageUsd: number
}

export interface BacktestResult {
  metrics: BacktestMetrics
  equityCurve: { timestamp: number; equityUsd: number }[]
  drawdownSeries: { timestamp: number; drawdown: number }[]
  trades: BacktestTrade[]
  openPosition: boolean
}

const defaults = {
  initialCapitalUsd: 10_000,
  orderSizeUsd: 2_500,
  feeBps: 30,
  baseSlippageBps: 5,
  impactCoefficientBps: 5_000,
  poolLiquidityUsd: 0,
  lookback: 20,
  stopLossPct: 0.1,
  targetVolatility: 0.25,
}

type Settings = Required<BacktestConfig>

interface Position {
  timestamp: number
  marketPrice: number
  fillPrice: number
  quantity: number
  debitUsd: number
  feeUsd: number
  slippageUsd: number
  impactBps: number
}

interface Signal {
  enter: boolean
  exit: boolean
  sizeMultiplier: number
}

const neutral: Signal = { enter: false, exit: false, sizeMultiplier: 1 }

function validateSettings(settings: Settings): void {
  if (!['momentum_breakout', 'mean_reversion', 'vol_target_trend'].includes(settings.strategy)) {
    throw new RangeError('Unsupported strategy')
  }
  if (!Number.isInteger(settings.lookback)) throw new RangeError('lookback must be an integer')
  requireNumber('lookback', settings.lookback, 2)
  requireNumber('initialCapitalUsd', settings.initialCapitalUsd, Number.EPSILON)
  requireNumber('orderSizeUsd', settings.orderSizeUsd)
  requireNumber('feeBps', settings.feeBps, 0, BPS)
  requireNumber('baseSlippageBps', settings.baseSlippageBps, 0, BPS - 1)
  requireNumber('impactCoefficientBps', settings.impactCoefficientBps)
  requireNumber('poolLiquidityUsd', settings.poolLiquidityUsd)
  requireNumber('stopLossPct', settings.stopLossPct, 0, 1)
  requireNumber('targetVolatility', settings.targetVolatility, Number.EPSILON)
}

function orderCandles(input: readonly Candle[]): Candle[] {
  const candles = [...input].sort((a, b) => a.timestamp - b.timestamp)
  let lastTimestamp = -1

  for (const candle of candles) {
    requireNumber('timestamp', candle.timestamp, 0, Number.MAX_SAFE_INTEGER)
    if (candle.timestamp <= lastTimestamp) throw new RangeError('Candle timestamps must be unique')
    lastTimestamp = candle.timestamp

    requireNumber('open', candle.open)
    requireNumber('close', candle.close)
    requireNumber('low', candle.low, 0, Math.min(candle.open, candle.close))
    requireNumber('high', candle.high, Math.max(candle.open, candle.close))
    if (candle.liquidityUsd !== undefined) requireNumber('liquidityUsd', candle.liquidityUsd)
  }

  return candles
}

function createSignal(candles: readonly Candle[], index: number, settings: Settings): Signal {
  if (index < settings.lookback) return neutral
  const current = candles[index]
  const history = candles.slice(index - settings.lookback, index)
  const closes = history.map((candle) => candle.close)
  if (!isPositive(current.close) || closes.some((close) => !isPositive(close))) return neutral

  const average = mean(closes)
  switch (settings.strategy) {
    case 'momentum_breakout':
      return { enter: current.close > Math.max(...closes), exit: current.close < average, sizeMultiplier: 1 }
    case 'mean_reversion': {
      const deviation = Math.sqrt(sumSquaredDeviations(closes, average) / closes.length)
      return { enter: current.close < average - deviation, exit: current.close >= average, sizeMultiplier: 1 }
    }
    case 'vol_target_trend': {
      const returns = closes.slice(1).map((close, i) => close / closes[i] - 1)
      returns.push(current.close / closes[closes.length - 1] - 1)
      const years = (current.timestamp - history[0].timestamp) / SECONDS_PER_YEAR
      const realizedVol = Math.sqrt(sumSquaredDeviations(returns, mean(returns)) / (returns.length - 1))
        * Math.sqrt(returns.length / years)
      const sizeMultiplier = realizedVol > 0 ? Math.min(1, settings.targetVolatility / realizedVol) : 1
      return { enter: current.close > average, exit: current.close <= average, sizeMultiplier }
    }
  }
}

export function calculateImpactBps(
  orderSizeUsd: number,
  poolLiquidityUsd: number,
  baseSlippageBps: number,
  impactCoefficientBps: number,
): number {
  if (!isPositive(poolLiquidityUsd)) return Infinity
  return baseSlippageBps + impactCoefficientBps * (orderSizeUsd / poolLiquidityUsd)
}

function enter(
  candle: Candle,
  cashUsd: number,
  liquidityUsd: number,
  sizeMultiplier: number,
  settings: Settings,
): Position | undefined {
  if (!isPositive(candle.open) || !isPositive(liquidityUsd)) return undefined

  const feeRate = settings.feeBps / BPS
  const cashExcludingFee = cashUsd / (1 + feeRate)
  const linear = 1 + settings.baseSlippageBps / BPS
  const quadratic = settings.impactCoefficientBps / BPS / liquidityUsd
  const affordable = 2 * cashExcludingFee
    / (linear + Math.sqrt(linear ** 2 + 4 * quadratic * cashExcludingFee))
  const marketNotional = Math.min(settings.orderSizeUsd * sizeMultiplier, affordable)
  const impactBps = calculateImpactBps(marketNotional, liquidityUsd, settings.baseSlippageBps, settings.impactCoefficientBps)
  if (!isPositive(marketNotional) || impactBps >= BPS) return undefined

  const quantity = marketNotional / candle.open
  const fillPrice = candle.open * (1 + impactBps / BPS)
  const slippageUsd = marketNotional * impactBps / BPS
  const fillNotional = marketNotional + slippageUsd
  const feeUsd = fillNotional * feeRate

  return {
    timestamp: candle.timestamp,
    marketPrice: candle.open,
    fillPrice,
    quantity,
    debitUsd: fillNotional + feeUsd,
    feeUsd,
    slippageUsd,
    impactBps,
  }
}

function exit(
  position: Position,
  candle: Candle,
  marketPrice: number,
  liquidityUsd: number,
  reason: ExitReason,
  settings: Settings,
): { trade: BacktestTrade; credit: number } | undefined {
  if (!isPositive(marketPrice) || !isPositive(liquidityUsd)) return undefined

  const marketNotional = position.quantity * marketPrice
  const impactBps = calculateImpactBps(marketNotional, liquidityUsd, settings.baseSlippageBps, settings.impactCoefficientBps)
  if (impactBps >= BPS) return undefined

  const fillPrice = marketPrice * (1 - impactBps / BPS)
  const slippageUsd = marketNotional * impactBps / BPS
  const fillNotional = marketNotional - slippageUsd
  const feeUsd = fillNotional * settings.feeBps / BPS
  const credit = fillNotional - feeUsd
  const pnlUsd = credit - position.debitUsd

  return {
    trade: {
      entryTimestamp: position.timestamp,
      exitTimestamp: candle.timestamp,
      entryPrice: position.fillPrice,
      exitPrice: fillPrice,
      entryMarketPrice: position.marketPrice,
      exitMarketPrice: marketPrice,
      quantity: position.quantity,
      pnlUsd,
      returnPct: pnlUsd / position.debitUsd,
      feesUsd: position.feeUsd + feeUsd,
      slippageUsd: position.slippageUsd + slippageUsd,
      entryImpactBps: position.impactBps,
      exitImpactBps: impactBps,
      exitReason: reason,
    },
    credit,
  }
}

function calculateMetrics(
  equityCurve: BacktestResult['equityCurve'],
  drawdownSeries: BacktestResult['drawdownSeries'],
  trades: readonly BacktestTrade[],
  initialCapitalUsd: number,
  openPosition: Position | undefined,
): BacktestMetrics {
  const first = equityCurve[0]
  const last = equityCurve.at(-1)
  const endingEquityUsd = last?.equityUsd ?? initialCapitalUsd
  const totalReturn = endingEquityUsd / initialCapitalUsd - 1
  const years = first && last ? (last.timestamp - first.timestamp) / SECONDS_PER_YEAR : 0
  const annualized = years > 0 ? (endingEquityUsd / initialCapitalUsd) ** (1 / years) - 1 : NaN
  const cagr = Number.isFinite(annualized) ? annualized : null
  const periodReturns: number[] = []
  for (let i = 1; i < equityCurve.length; i++) {
    const previous = equityCurve[i - 1].equityUsd
    if (previous > 0) periodReturns.push(equityCurve[i].equityUsd / previous - 1)
  }

  let sharpe: number | null = null
  let sortino: number | null = null
  // A subsequent return from zero equity is undefined.
  if (periodReturns.length > 1 && periodReturns.length === equityCurve.length - 1) {
    const average = mean(periodReturns)
    const annualization = Math.sqrt((equityCurve.length - 1) / years)
    const risk = Math.sqrt(sumSquaredDeviations(periodReturns, average) / (periodReturns.length - 1))
    const downside = Math.sqrt(sumSquaredDeviations(periodReturns.map((value) => Math.min(0, value)), 0) / periodReturns.length)
    if (risk > 0) sharpe = average / risk * annualization
    if (downside > 0) sortino = average / downside * annualization
  }

  const winners = trades.filter((trade) => trade.pnlUsd > 0)
  const grossProfit = winners.reduce((total, trade) => total + trade.pnlUsd, 0)
  const grossLoss = trades.reduce((total, trade) => total - Math.min(0, trade.pnlUsd), 0)

  return {
    totalReturn,
    cagr,
    annualizedReturn: cagr,
    sharpe,
    sortino,
    maxDrawdown: drawdownSeries.reduce((maximum, point) => Math.max(maximum, -point.drawdown), 0),
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : null,
    winRate: trades.length ? winners.length / trades.length : 0,
    endingEquityUsd,
    tradeCount: trades.length,
    totalFeesUsd: trades.reduce((sum, trade) => sum + trade.feesUsd, openPosition?.feeUsd ?? 0),
    totalSlippageUsd: trades.reduce((sum, trade) => sum + trade.slippageUsd, openPosition?.slippageUsd ?? 0),
  }
}

/** Long-only spot simulation. Close-based signals take effect at the following open. */
export function runBacktest(input: readonly Candle[], config: BacktestConfig): BacktestResult {
  const settings = { ...defaults, ...config }
  validateSettings(settings)
  const candles = orderCandles(input)
  const equityCurve: BacktestResult['equityCurve'] = []
  const drawdownSeries: BacktestResult['drawdownSeries'] = []
  const trades: BacktestTrade[] = []
  let cashUsd = settings.initialCapitalUsd
  let peakEquity = cashUsd
  let position: Position | undefined
  let signal = neutral

  for (let i = 0; i < candles.length; i++) {
    const candle = candles[i]
    const liquidityUsd = candle.liquidityUsd ?? settings.poolLiquidityUsd
    if (!position && signal.enter) {
      position = enter(candle, cashUsd, liquidityUsd, signal.sizeMultiplier, settings)
      if (position) cashUsd = Math.max(0, cashUsd - position.debitUsd)
    }

    if (position) {
      const stopPrice = position.marketPrice * (1 - settings.stopLossPct)
      const stopEnabled = settings.stopLossPct > 0 && candle.low <= stopPrice
      let closed: ReturnType<typeof exit>
      if (stopEnabled && candle.open <= stopPrice) {
        closed = exit(position, candle, candle.open, liquidityUsd, 'stop_loss', settings)
      } else if (signal.exit) {
        closed = exit(position, candle, candle.open, liquidityUsd, 'signal', settings)
      } else if (stopEnabled) {
        closed = exit(position, candle, stopPrice, liquidityUsd, 'stop_loss', settings)
      }
      if (!closed && i === candles.length - 1) {
        closed = exit(position, candle, candle.close, liquidityUsd, 'end_of_test', settings)
      }
      if (closed) {
        trades.push(closed.trade)
        cashUsd += closed.credit
        position = undefined
      }
    }

    // An illiquid position remains on the ledger at the close's mark, including zero.
    const equityUsd = cashUsd + (position ? position.quantity * candle.close : 0)
    peakEquity = Math.max(peakEquity, equityUsd)
    equityCurve.push({ timestamp: candle.timestamp, equityUsd })
    drawdownSeries.push({ timestamp: candle.timestamp, drawdown: equityUsd / peakEquity - 1 })
    signal = createSignal(candles, i, settings)
  }

  return {
    metrics: calculateMetrics(equityCurve, drawdownSeries, trades, settings.initialCapitalUsd, position),
    equityCurve,
    drawdownSeries,
    trades,
    openPosition: position !== undefined,
  }
}
