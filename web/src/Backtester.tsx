import { Activity, ChartNoAxesCombined, ChevronsUpDown, CircleHelp, FlaskConical, Waves } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { Pool } from '../../shared/market'
import type { BacktestConfig, BacktestResult } from '../../shared/quant/backtest'
import { request, requestError, type ResponseInfo } from './api'
import { chartTooltip, DataFooter, DataNotes, EmptyState, Metric, ModeBadge, Notice, PanelHeading, Slider } from './components'
import { bps, compactUsd, date, datetime, number, pct, price, tone, usd } from './format'

export interface PoolCollection extends ResponseInfo {
  pools: Pool[]
  sampleWallets: readonly { address: string, label: string }[]
}

type Timeframe = 'hour' | 'day'
type BacktestResponse = BacktestResult & ResponseInfo & { pool: Pool | null, timeframe: Timeframe, assumptions: { feeBps: number, poolLiquidityUsd: number } }
type Result = BacktestResponse & { poolLabel: string }

const defaultSetup = {
  strategy: 'momentum_breakout' as BacktestConfig['strategy'],
  timeframe: 'day' as Timeframe,
  capital: 10_000, orderSize: 500, fee: null as number | null, lookback: 5,
  baseSlippage: 8, impact: 2_000, stopLoss: 8, targetVolatility: 40,
  useArchiveDepth: false, archiveDepth: 5_000,
}
type Setup = typeof defaultSetup
const ruggedSetup: Setup = { ...defaultSetup, timeframe: 'hour', lookback: 2, useArchiveDepth: true }

const strategies = {
  momentum_breakout: 'Momentum Breakout',
  mean_reversion: 'Mean Reversion',
  vol_target_trend: 'Volatility-Targeted Trend',
}

const strategyDescriptions = {
  momentum_breakout: 'Follows a break above the recent price range.',
  mean_reversion: 'Enters below the recent mean and exits on recovery.',
  vol_target_trend: 'Follows the trend and adapts position size to realized volatility.',
}

function BacktestChart({ result, drawdown = false }: { result: Result, drawdown?: boolean }) {
  const formatValue = drawdown ? pct : usd
  const gradient = drawdown ? 'underwater-gradient' : 'equity-gradient'
  const color = drawdown ? '#fa778a' : '#5be2b1'

  return <div className={`chart ${drawdown ? 'chart-underwater' : 'chart-equity'}`}>
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={drawdown ? result.drawdownSeries : result.equityCurve} syncId="backtest-chart" margin={{ top: 10, right: 8, left: 0, bottom: 3 }}>
        <defs>
          <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={drawdown ? 0.05 : 0.26} />
            <stop offset="100%" stopColor={color} stopOpacity={drawdown ? 0.36 : 0.015} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke="#24303e" strokeDasharray="3 5" />
        <XAxis dataKey="timestamp" tickFormatter={date} tickLine={false} axisLine={false} minTickGap={35} tickMargin={9} />
        <YAxis domain={drawdown ? ['dataMin', 0] : ['auto', 'auto']} tickFormatter={drawdown ? (value) => pct(value) : compactUsd} tickLine={false} axisLine={false} width={61} tickMargin={8} />
        {drawdown && <ReferenceLine y={0} stroke="#344355" />}
        <Tooltip {...chartTooltip} cursor={{ stroke: '#526174', strokeDasharray: '4 4' }} labelFormatter={(timestamp) => datetime(Number(timestamp))} formatter={(value) => [formatValue(Number(value)), drawdown ? 'Drawdown' : 'Equity']} />
        <Area type="linear" dataKey={drawdown ? 'drawdown' : 'equityUsd'} stroke={color} strokeWidth={2} fill={`url(#${gradient})`} baseValue={drawdown ? 0 : 'dataMin'} dot={false} isAnimationActive={false} />
      </AreaChart>
    </ResponsiveContainer>
  </div>
}

function Results({ result }: { result: Result }) {
  const { metrics, trades, equityCurve } = result
  const spanDays = equityCurve.length > 1 ? (equityCurve[equityCurve.length - 1].timestamp - equityCurve[0].timestamp) / 86_400 : 0
  const sample = spanDays > 0 ? `${number(spanDays)}d sample` : 'No elapsed time'
  return <>
    <div className="metrics metrics-backtest">
      <Metric label="Total return" value={pct(metrics.totalReturn, true)} hint={`${usd(metrics.endingEquityUsd)} ending equity`} valueClass={tone(metrics.totalReturn, 'percent')} />
      <Metric label="CAGR" value={pct(metrics.cagr, true)} hint={`Annual growth · ${sample}`} valueClass={tone(metrics.cagr, 'percent')} />
      <Metric label="Sharpe" value={number(metrics.sharpe)} hint={`Annualized · ${sample}`} />
      <Metric label="Sortino" value={number(metrics.sortino)} hint="Annualized downside risk" />
      <Metric label="Max drawdown" value={pct(-metrics.maxDrawdown)} hint="Peak-to-trough decline" valueClass={tone(-metrics.maxDrawdown, 'percent')} />
      <Metric label="Win rate" value={pct(metrics.winRate)} hint={`${metrics.tradeCount} closed trades`} />
    </div>
    <DataNotes info={result} />
    {result.openPosition && <Notice>A position remains open at the end of the test. Final equity includes its marked value and the closed-trade statistics exclude it.</Notice>}
    <section className="panel chart-panel">
      <PanelHeading title="Equity curve" description={`${result.poolLabel} · ${result.timeframe === 'day' ? 'Daily' : 'Hourly'} candles · ${bps(result.assumptions.feeBps)} fee · UTC`}>
        <span className="chart-legend"><span />Net equity</span>
        <ModeBadge mode={result.sourceMode} />
      </PanelHeading>
      <BacktestChart result={result} />
      <div className="chart-subheading"><Waves size={16} aria-hidden="true" /><h3>Underwater drawdown</h3><span>From previous equity peak</span></div>
      <BacktestChart result={result} drawdown />
      <DataFooter mode={result.sourceMode} />
    </section>
    <section className="panel">
      <PanelHeading title="Trade ledger" description="Simulated round trips, net of modeled execution costs">
        <span className="ledger-stat">Profit factor <strong>{number(metrics.profitFactor)}</strong></span>
        <span className="ledger-stat">Fees + impact <strong>{usd(metrics.totalFeesUsd + metrics.totalSlippageUsd)}</strong></span>
      </PanelHeading>
      {trades.length ? <div className="table-scroll">
        <table>
          <thead><tr><th>Entry / exit (UTC)</th><th>Entry price</th><th>Exit price</th><th>Fees</th><th>Impact</th><th>Net P&amp;L</th><th>Exit</th></tr></thead>
          <tbody>{trades.map((trade) => <tr key={`${trade.entryTimestamp}-${trade.exitTimestamp}`}>
            <td>{datetime(trade.entryTimestamp)}<small>{datetime(trade.exitTimestamp)}</small></td>
            <td>{price(trade.entryPrice)}</td><td>{price(trade.exitPrice)}</td>
            <td>{usd(trade.feesUsd)}</td><td>{usd(trade.slippageUsd)}</td>
            <td className={tone(trade.pnlUsd)}>{usd(trade.pnlUsd)}<small>{pct(trade.returnPct, true)}</small></td>
            <td>{trade.exitReason.replace(/_/g, ' ')}</td>
          </tr>)}</tbody>
        </table>
      </div> : <EmptyState title="No closed trades" >Check the selected pool, strategy lookback, and liquidity assumptions.</EmptyState>}
      <DataFooter mode={result.sourceMode} />
    </section>
  </>
}

export function Backtester({ collection, collectionError, record }: {
  collection?: PoolCollection, collectionError: string, record: (result: ResponseInfo) => void,
}) {
  const [address, setAddress] = useState('')
  const [showDead, setShowDead] = useState(false)
  const [setup, setSetup] = useState(defaultSetup)
  const [previous, setPrevious] = useState<{ pool: Pool, setup: Setup }>()
  const { strategy, timeframe, capital, orderSize, fee, lookback, baseSlippage, impact, stopLoss, targetVolatility, useArchiveDepth, archiveDepth } = setup
  function update(changes: Partial<Setup>) {
    setSetup(current => ({ ...current, ...changes }))
  }
  const [result, setResult] = useState<Result>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const ranInitial = useRef(false)

  const pools = collection?.pools.filter((pool) => showDead || pool.status !== 'dead') ?? []
  const selected = pools.find((pool) => pool.address === address) ?? pools[0]
  const selectedAddress = selected?.address
  const selectedFee = fee ?? selected?.feeBps ?? 30
  const deadPool = selected?.status === 'dead'
  const presetPool = deadPool
    ? previous?.pool ?? collection?.pools.find(pool => pool.status === 'active')
    : collection?.pools.find(pool => pool.status === 'dead')

  const run = useCallback(async (pool: Pool, settings: Setup) => {
    setPending(true)
    setError('')
    try {
      const response = await request<BacktestResponse>('/backtest', {
        poolAddress: pool.address,
        strategy: settings.strategy,
        timeframe: settings.timeframe,
        initialCapitalUsd: settings.capital,
        orderSizeUsd: settings.orderSize,
        feeBps: settings.fee ?? pool.feeBps ?? undefined,
        lookback: settings.lookback,
        baseSlippageBps: settings.baseSlippage,
        impactCoefficientBps: settings.impact,
        stopLossPct: settings.stopLoss / 100,
        targetVolatility: settings.targetVolatility / 100,
        poolLiquidityUsd: pool.status === 'dead' && settings.useArchiveDepth ? settings.archiveDepth : undefined,
        replayArchive: pool.status === 'dead' && pool.sourceMode === 'SNAPSHOT' ? true : undefined,
        limit: settings.timeframe === 'day' ? 90 : 168,
      })
      setResult({ ...response, poolLabel: response.pool?.name ?? pool.name })
      record(response)
    } catch (error) {
      setError(requestError(error, record))
    } finally {
      setPending(false)
    }
  }, [record])

  useEffect(() => {
    if (selected && !ranInitial.current) {
      ranInitial.current = true
      void run(selected, setup)
    }
  }, [selected, setup, run])

  function switchPreset() {
    if (!presetPool || pending) return
    if (selected && !deadPool) setPrevious({ pool: selected, setup })
    const next = deadPool ? previous?.setup ?? defaultSetup : ruggedSetup
    setResult(undefined)
    setShowDead(!deadPool)
    setAddress(presetPool.address)
    setSetup(next)
    void run(presetPool, next)
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (selected && !pending) void run(selected, setup)
  }

  return <div className="backtest-layout">
    <section className="panel config-panel">
      <PanelHeading title="Strategy setup" description="Define the pool, signal, and execution costs." />
      <form className="config-form" onSubmit={submit}>
        <label className="field"><span className="field-label">Liquidity pool</span>
          <span className="select-wrap"><select value={selectedAddress ?? ''} onChange={(event) => { setAddress(event.target.value); update({ fee: null }) }}>
            {!pools.length && <option value="">{collectionError ? 'Pool catalog unavailable' : 'Loading Solana pools…'}</option>}
            {pools.map((pool) => <option value={pool.address} key={pool.address}>{pool.name} · {pool.dex}{pool.status === 'dead' ? ' · DEAD' : ''}</option>)}
          </select><ChevronsUpDown size={15} aria-hidden="true" /></span>
        </label>
        {selected && <div className="pool-context"><span>{selected.sourceMode === 'SNAPSHOT' ? 'Recorded' : 'Current'} depth <strong>{compactUsd(selected.liquidityUsd)}</strong></span><ModeBadge mode={selected.sourceMode} /></div>}
        <div className="pool-actions">
          <label className="checkbox-field"><input type="checkbox" checked={showDead} onChange={(event) => { setShowDead(event.target.checked); update({ fee: null }) }} /><span>Include dead / rugged pools</span></label>
          {presetPool && <button className="pool-preset" type="button" onClick={switchPreset} disabled={pending}>
            {deadPool ? (presetPool.sourceMode === 'SNAPSHOT' ? 'Back to active pool' : 'Back to live pool') : 'Try rugged pool'}
          </button>}
        </div>
        {collectionError && <Notice danger>{collectionError}</Notice>}
        {deadPool && <>
          <Notice>Historical depth is missing before depletion. The final zero-depth stress scenario blocks fills.</Notice>
          <label className="checkbox-field"><input type="checkbox" checked={useArchiveDepth} onChange={(event) => update({ useArchiveDepth: event.target.checked })} /><span>Assume depth before depletion</span></label>
          {useArchiveDepth && <Slider label="Assumed historical depth" value={archiveDepth} minimum={500} maximum={100_000} step={500} display={usd(archiveDepth)} onChange={archiveDepth => update({ archiveDepth })} />}
        </>}
        <hr />
        <label className="field"><span className="field-label">Strategy</span>
          <span className="select-wrap"><select value={strategy} onChange={(event) => update({ strategy: event.target.value as BacktestConfig['strategy'] })}>
            {Object.entries(strategies).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
          </select><ChevronsUpDown size={15} aria-hidden="true" /></span>
          <small className="field-help">{strategyDescriptions[strategy]}</small>
        </label>
        <div className="field-row">
          <label className="field"><span className="field-label">Capital (USD)</span><input type="number" min={25} max={10_000_000} step="any" required value={capital || ''} onChange={(event) => update({ capital: event.target.valueAsNumber || 0 })} /></label>
          <label className="field"><span className="field-label">Candles</span><span className="select-wrap">
            <select value={timeframe} onChange={(event) => update({ timeframe: event.target.value as Timeframe })}><option value="hour">Hourly</option><option value="day">Daily</option></select><ChevronsUpDown size={15} aria-hidden="true" />
          </span></label>
        </div>
        <div className={deadPool ? 'backtest-sliders compact-sliders' : 'backtest-sliders'}>
          <Slider label="Trade size" value={orderSize} minimum={25} maximum={10_000} step={25} display={usd(orderSize)} onChange={orderSize => update({ orderSize })} />
          <Slider label="Pool fee" value={selectedFee} minimum={0} maximum={Math.max(100, selectedFee)} step={0.1} display={bps(selectedFee)} onChange={fee => update({ fee })} />
          <Slider label="Lookback" value={lookback} minimum={2} maximum={60} step={1} display={`${lookback} bars`} onChange={lookback => update({ lookback })} />
          <Slider label={deadPool ? 'Impact coeff.' : 'Depth impact coefficient'} value={impact} minimum={0} maximum={10_000} step={100} display={bps(impact)} onChange={impact => update({ impact })} />
        </div>
        <details className="advanced-settings">
          <summary><CircleHelp size={15} aria-hidden="true" />Advanced risk settings</summary>
          <Slider label="Base slippage" value={baseSlippage} minimum={0} maximum={100} step={1} display={bps(baseSlippage)} onChange={baseSlippage => update({ baseSlippage })} />
          <Slider label="Stop loss" value={stopLoss} minimum={1} maximum={70} step={1} display={pct(stopLoss / 100)} onChange={stopLoss => update({ stopLoss })} />
          {strategy === 'vol_target_trend' && <Slider label="Target volatility" value={targetVolatility} minimum={5} maximum={120} step={5} display={pct(targetVolatility / 100)} onChange={targetVolatility => update({ targetVolatility })} />}
          <p className="field-help">Impact bps = base slippage + coefficient × order size / pool depth.</p>
        </details>
        <button className="button button-primary" type="submit" disabled={pending || !selectedAddress}>
          {pending ? <Activity size={17} className="animate-pulse" /> : <FlaskConical size={17} />} {pending ? 'Running simulation…' : 'Run backtest'}
        </button>
      </form>
      <DataFooter mode={collection?.sourceMode} />
    </section>

    <div className="results-stack" aria-busy={pending}>
      {error && <Notice danger>{error}</Notice>}
      {result ? <Results result={result} /> : <section className="panel">
        <PanelHeading title="Simulation results" description="Equity, drawdown, and modeled execution costs"><ChartNoAxesCombined size={19} /></PanelHeading>
        <EmptyState title={pending ? 'Running simulation' : 'No simulation results yet'} pending={pending}>
          {pending ? 'Fetching pool history and applying the strategy to each candle.' : 'Select a pool and run a strategy to inspect its performance.'}
        </EmptyState>
        <DataFooter />
      </section>}
    </div>
  </div>
}
