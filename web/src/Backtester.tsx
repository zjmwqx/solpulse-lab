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
  const { metrics, trades } = result
  return <>
    <div className="metrics metrics-backtest">
      <Metric label="Total return" value={pct(metrics.totalReturn, true)} hint={`${usd(metrics.endingEquityUsd)} ending equity`} valueClass={tone(metrics.totalReturn)} />
      <Metric label="CAGR" value={pct(metrics.cagr, true)} hint="Compounded annual rate" valueClass={tone(metrics.cagr)} />
      <Metric label="Sharpe" value={number(metrics.sharpe)} hint="Annualized, zero risk-free" />
      <Metric label="Sortino" value={number(metrics.sortino)} hint="Annualized downside risk" />
      <Metric label="Max drawdown" value={pct(-metrics.maxDrawdown)} hint="Peak-to-trough decline" valueClass={metrics.maxDrawdown ? 'negative' : ''} />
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
  const [strategy, setStrategy] = useState<BacktestConfig['strategy']>('momentum_breakout')
  const [timeframe, setTimeframe] = useState<Timeframe>('hour')
  const [capital, setCapital] = useState(10_000)
  const [orderSize, setOrderSize] = useState(500)
  const [fee, setFee] = useState<number | null>(null)
  const [lookback, setLookback] = useState(12)
  const [baseSlippage, setBaseSlippage] = useState(8)
  const [impact, setImpact] = useState(2_000)
  const [stopLoss, setStopLoss] = useState(8)
  const [targetVolatility, setTargetVolatility] = useState(40)
  const [useArchiveDepth, setUseArchiveDepth] = useState(false)
  const [archiveDepth, setArchiveDepth] = useState(5000)
  const [result, setResult] = useState<Result>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const ranInitial = useRef(false)

  const pools = collection?.pools.filter((pool) => showDead || pool.status !== 'dead') ?? []
  const selected = pools.find((pool) => pool.address === address) ?? pools[0]
  const selectedAddress = selected?.address
  const selectedName = selected?.name
  const selectedPoolFee = selected?.feeBps
  const selectedFee = fee ?? selected?.feeBps ?? 30
  const deadPool = selected?.status === 'dead'
  const assumedDepth = deadPool && useArchiveDepth ? archiveDepth : undefined

  const run = useCallback(async () => {
    if (!selectedAddress) return
    setPending(true)
    setError('')
    try {
      const response = await request<BacktestResponse>('/backtest', {
        poolAddress: selectedAddress,
        strategy,
        timeframe,
        initialCapitalUsd: capital,
        orderSizeUsd: orderSize,
        feeBps: fee ?? selectedPoolFee ?? undefined,
        lookback,
        baseSlippageBps: baseSlippage,
        impactCoefficientBps: impact,
        stopLossPct: stopLoss / 100,
        targetVolatility: targetVolatility / 100,
        poolLiquidityUsd: assumedDepth,
        limit: timeframe === 'day' ? 90 : 168,
      })
      setResult({ ...response, poolLabel: response.pool?.name ?? selectedName ?? selectedAddress })
      record(response)
    } catch (error) {
      setError(requestError(error, record))
    } finally {
      setPending(false)
    }
  }, [selectedAddress, selectedName, strategy, timeframe, capital, orderSize, fee, selectedPoolFee, lookback, baseSlippage, impact, stopLoss, targetVolatility, assumedDepth, record])

  useEffect(() => {
    if (selectedAddress && !ranInitial.current) {
      ranInitial.current = true
      void run()
    }
  }, [selectedAddress, run])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void run()
  }

  return <div className="backtest-layout">
    <section className="panel config-panel">
      <PanelHeading title="Strategy setup" description="Define the pool, signal, and execution costs." />
      <form className="config-form" onSubmit={submit}>
        <label className="field"><span className="field-label">Liquidity pool</span>
          <span className="select-wrap"><select value={selectedAddress ?? ''} onChange={(event) => { setAddress(event.target.value); setFee(null) }}>
            {!pools.length && <option value="">{collectionError ? 'Pool catalog unavailable' : 'Loading Solana pools…'}</option>}
            {pools.map((pool) => <option value={pool.address} key={pool.address}>{pool.name} · {pool.dex}{pool.status === 'dead' ? ' · DEAD' : ''}</option>)}
          </select><ChevronsUpDown size={15} aria-hidden="true" /></span>
        </label>
        {selected && <div className="pool-context"><span>Current depth <strong>{compactUsd(selected.liquidityUsd)}</strong></span><ModeBadge mode={selected.sourceMode} /></div>}
        <label className="checkbox-field"><input type="checkbox" checked={showDead} onChange={(event) => { setShowDead(event.target.checked); setFee(null) }} /><span>Include dead / rugged pools</span></label>
        {collectionError && <Notice danger>{collectionError}</Notice>}
        {deadPool && <>
          <Notice>Historical depth is missing before depletion. The final zero-depth stress scenario blocks fills.</Notice>
          <label className="checkbox-field"><input type="checkbox" checked={useArchiveDepth} onChange={(event) => setUseArchiveDepth(event.target.checked)} /><span>Assume depth before depletion</span></label>
          {useArchiveDepth && <Slider label="Assumed historical depth" value={archiveDepth} minimum={500} maximum={100_000} step={500} display={usd(archiveDepth)} onChange={setArchiveDepth} />}
        </>}
        <hr />
        <label className="field"><span className="field-label">Strategy</span>
          <span className="select-wrap"><select value={strategy} onChange={(event) => setStrategy(event.target.value as BacktestConfig['strategy'])}>
            {Object.entries(strategies).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
          </select><ChevronsUpDown size={15} aria-hidden="true" /></span>
          <small className="field-help">{strategyDescriptions[strategy]}</small>
        </label>
        <div className="field-row">
          <label className="field"><span className="field-label">Capital (USD)</span><input type="number" min={25} max={10_000_000} step="any" required value={capital || ''} onChange={(event) => setCapital(event.target.valueAsNumber || 0)} /></label>
          <label className="field"><span className="field-label">Candles</span><span className="select-wrap">
            <select value={timeframe} onChange={(event) => setTimeframe(event.target.value as Timeframe)}><option value="hour">Hourly</option><option value="day">Daily</option></select><ChevronsUpDown size={15} aria-hidden="true" />
          </span></label>
        </div>
        <Slider label="Trade size" value={orderSize} minimum={25} maximum={10_000} step={25} display={usd(orderSize)} onChange={setOrderSize} />
        <Slider label="Pool fee" value={selectedFee} minimum={0} maximum={Math.max(100, selectedFee)} step={0.1} display={bps(selectedFee)} onChange={setFee} />
        <Slider label="Lookback" value={lookback} minimum={2} maximum={60} step={1} display={`${lookback} bars`} onChange={setLookback} />
        <Slider label="Depth impact coefficient" value={impact} minimum={0} maximum={10_000} step={100} display={bps(impact)} onChange={setImpact} />
        <details className="advanced-settings">
          <summary><CircleHelp size={15} aria-hidden="true" />Advanced risk settings</summary>
          <Slider label="Base slippage" value={baseSlippage} minimum={0} maximum={100} step={1} display={bps(baseSlippage)} onChange={setBaseSlippage} />
          <Slider label="Stop loss" value={stopLoss} minimum={1} maximum={70} step={1} display={pct(stopLoss / 100)} onChange={setStopLoss} />
          {strategy === 'vol_target_trend' && <Slider label="Target volatility" value={targetVolatility} minimum={5} maximum={120} step={5} display={pct(targetVolatility / 100)} onChange={setTargetVolatility} />}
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
