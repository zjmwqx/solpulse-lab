import { ChevronsRight, CircleGauge, Droplets, Layers3, Radar, Search } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { Pool, RwaAsset } from '../../shared/market'
import { planLp, type LpPlanResult } from '../../shared/quant/lpRisk'
import type { RwaParityResult } from '../../shared/quant/rwaParity'
import { request, requestError, type ResponseInfo } from './api'
import { chartTooltip, DataFooter, DataNotes, EmptyState, Metric, ModeBadge, Notice, PanelHeading, Slider } from './components'
import { bps, compactUsd, number, pct, price, tone, usd } from './format'

interface Comparison extends ResponseInfo {
  query: string
  pools: { pool: Pool, plan: LpPlanResult | null }[]
}

interface Monitor extends ResponseInfo {
  assets: (RwaAsset & RwaParityResult)[]
}

const models = {
  constant_product: 'Constant product',
  clmm: 'CLMM',
  dlmm: 'DLMM',
  unknown: 'Unverified model',
}

const series = [
  { dataKey: 'feeIncomeUsd', name: 'Fee income', color: '#57dfaf' },
  { dataKey: 'impermanentLossUsd', name: 'Impermanent loss', color: '#f2788b' },
  { dataKey: 'netVsHoldUsd', name: 'Net vs HODL', color: '#8ea5f3' },
]

const shocks = Array.from({ length: 55 }, (_, index) => (index * 5 - 70) / 100)

function ScenarioChart({ plan, shock }: { plan: LpPlanResult, shock: number }) {
  return <div className="chart chart-scenarios">
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={plan.scenarios} margin={{ top: 12, right: 12, bottom: 6, left: 2 }}>
        <CartesianGrid vertical={false} stroke="#24303e" strokeDasharray="3 5" />
        <XAxis type="number" dataKey="shock" domain={[-0.7, 2]} ticks={[-0.7, -0.3, 0, 0.5, 1, 1.5, 2]} tickFormatter={(value) => pct(value, true)} axisLine={false} tickLine={false} tickMargin={8} />
        <YAxis tickFormatter={compactUsd} tickLine={false} axisLine={false} tickMargin={8} width={64} />
        <ReferenceLine y={0} stroke="#435365" />
        <ReferenceLine x={shock} stroke="#8494a6" strokeDasharray="4 4" />
        <Tooltip {...chartTooltip} cursor={{ stroke: '#506072' }} labelFormatter={(value) => `${pct(Number(value), true)} price shock`} formatter={(value, label) => [usd(Number(value)), label]} />
        {series.map(({ dataKey, name, color }) => <Line key={dataKey} type="linear" dataKey={dataKey} name={name} stroke={color} strokeWidth={2} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />)}
      </LineChart>
    </ResponsiveContainer>
  </div>
}

function PoolTable({ items, selected, onSelect }: { items: Comparison['pools'], selected?: Pool, onSelect: (address: string) => void }) {
  if (items.length === 0) return <EmptyState title="No matching pools">Search for a pair such as SOL/USDC or a Solana token mint.</EmptyState>
  return <div className="table-scroll">
    <table>
      <thead><tr><th>Pool</th><th>Model</th><th>Liquidity</th><th>24h volume</th><th>Fee tier</th><th>24h fee APR</th><th>Source</th></tr></thead>
      <tbody>{items.map(({ pool, plan }) => <tr key={pool.address} className={pool.address === selected?.address ? 'selected-row' : ''}>
        <td><button type="button" className="table-pool-button" aria-pressed={pool.address === selected?.address} onClick={() => onSelect(pool.address)}><ChevronsRight size={13} aria-hidden="true" /> <span>{pool.dex}<small>{pool.name}</small></span></button></td>
        <td>{models[pool.kind]}</td><td>{compactUsd(pool.liquidityUsd)}</td><td>{compactUsd(pool.volume24hUsd)}</td><td>{bps(pool.feeBps)}</td><td>{pct(plan?.historicalFeeApr)}</td><td><ModeBadge mode={pool.sourceMode} /></td>
      </tr>)}</tbody>
    </table>
  </div>
}

function AssetRadar({ monitor, error, pending }: { monitor?: Monitor, error: string, pending: boolean }) {
  const assets = monitor?.assets ?? []
  const scale = Math.max(100, ...assets.map((asset) => Math.abs(asset.parityBps ?? 0)))
  return <section className="panel">
    <PanelHeading title="Tokenized equity risk radar" description="Solana pool liquidity, turnover, and observed price divergence">
      {monitor ? <ModeBadge mode={monitor.sourceMode} /> : <Radar size={18} aria-hidden="true" />}
    </PanelHeading>
    {error && <div className="panel-inset"><Notice danger>{error}</Notice></div>}
    {monitor && <div className="panel-inset"><DataNotes info={monitor} /></div>}
    {assets.length ? <div className="table-scroll">
      <table>
        <thead><tr><th>Asset</th><th>Token price</th><th>Reference</th><th>Premium / discount</th><th>Cross-pool spread</th><th>Pool liquidity</th><th>Liquidity risk</th></tr></thead>
        <tbody>{assets.map((asset) => <tr key={asset.tokenMint}>
          <td><strong>{asset.symbol}</strong><small>{asset.name}</small></td>
          <td>{price(asset.tokenPriceUsd)}{asset.tokenPriceAsOf && <small title={asset.tokenPriceAsOf}>{asset.tokenPriceAsOf.slice(0, 10)}</small>}</td>
          <td>{price(asset.referencePriceUsd)}<small>{asset.basis}</small>{asset.referenceAsOf && <small title={asset.referenceAsOf}>{asset.referenceAsOf.slice(0, 10)}</small>}</td>
          <td>{asset.parityBps == null ? '—' : <div className="divergence">
            <span className="divergence-track" aria-hidden="true"><span className={asset.parityBps < 0 ? 'divergence-negative' : ''} style={{ width: `${Math.abs(asset.parityBps) / scale * 50}%` }} /></span>
            <span>{bps(asset.parityBps, true)}</span>
          </div>}</td>
          <td>{bps(asset.poolSpreadBps)}</td><td>{compactUsd(asset.liquidityUsd)}{asset.volume24hUsd != null && <small>{compactUsd(asset.volume24hUsd)} 24h vol.</small>}</td>
          <td><span className={`risk-tag risk-${asset.liquidityRisk.toLowerCase()}`}>{asset.liquidityRisk}</span>{asset.orderDepthPct != null && <small>$1k uses {pct(asset.orderDepthPct)} of depth</small>}</td>
        </tr>)}</tbody>
      </table>
    </div> : <EmptyState title={pending ? 'Loading tokenized assets' : 'No tokenized asset data available'} pending={pending} />}
    <DataFooter mode={monitor?.sourceMode} />
  </section>
}

export function RiskDesk({ record }: { record: (info: ResponseInfo) => void }) {
  const [query, setQuery] = useState('SOL/USDC')
  const [position, setPosition] = useState(5000)
  const [lower, setLower] = useState(80)
  const [upper, setUpper] = useState(125)
  const [horizon, setHorizon] = useState(30)
  const [shock, setShock] = useState(30)
  const [comparison, setComparison] = useState<Comparison>()
  const [monitor, setMonitor] = useState<Monitor>()
  const [poolAddress, setPoolAddress] = useState('')
  const [lpError, setLpError] = useState('')
  const [rwaError, setRwaError] = useState('')
  const [pendingLp, setPendingLp] = useState(false)
  const [pendingRwa, setPendingRwa] = useState(true)
  const started = useRef(false)

  const run = useCallback(async () => {
    setPendingLp(true)
    setLpError('')
    try {
      const response = await request<Comparison>('/lp/plan', {
        query: query.trim(), positionUsd: position, lowerPriceRatio: lower / 100, upperPriceRatio: upper / 100, horizonDays: horizon,
      })
      setComparison(response)
      setPoolAddress(response.pools.find(({ plan }) => plan)?.pool.address ?? response.pools[0]?.pool.address ?? '')
      record(response)
    } catch (error) {
      setLpError(requestError(error, record))
    } finally {
      setPendingLp(false)
    }
  }, [query, position, lower, upper, horizon, record])

  useEffect(() => {
    if (started.current) return
    started.current = true
    void run()
    void request<Monitor>('/rwa/monitor')
      .then((response) => {
        setMonitor(response)
        record(response)
      })
      .catch((error) => setRwaError(requestError(error, record)))
      .finally(() => setPendingRwa(false))
  }, [run, record])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void run()
  }

  const pool = comparison?.pools.find((item) => item.pool.address === poolAddress)?.pool
  const plan = pool && pool.kind !== 'unknown' && pool.feeBps != null && pool.volume24hUsd != null && pool.liquidityUsd != null && pool.liquidityUsd > 0 && position > 0
    ? planLp({ model: pool.kind, positionUsd: position, lowerPriceRatio: lower / 100, upperPriceRatio: upper / 100, volume24hUsd: pool.volume24hUsd, reserveUsd: pool.liquidityUsd, feeBps: pool.feeBps, horizonDays: horizon, shocks })
    : undefined
  const scenario = plan?.scenarios.find((item) => item.shock === shock / 100)

  return <div className="results-stack">
    <div className="backtest-layout">
      <section className="panel config-panel">
        <PanelHeading title="LP scenario setup" description="Compare venues and stress-test the position." />
        <form onSubmit={submit} className="config-form">
          <label className="field"><span className="field-label">Trading pair or token mint</span><input value={query} required maxLength={65} onChange={(event) => setQuery(event.target.value)} placeholder="SOL/USDC" /></label>
          <label className="field"><span className="field-label">Position size (USD)</span><input type="number" min={1} max={10_000_000} step="any" required value={position || ''} onChange={(event) => setPosition(event.target.valueAsNumber || 0)} /></label>
          <hr />
          <Slider label="Lower range" value={lower} minimum={10} maximum={99} step={1} display={pct((lower - 100) / 100, true)} onChange={setLower} />
          <Slider label="Upper range" value={upper} minimum={101} maximum={400} step={1} display={pct((upper - 100) / 100, true)} onChange={setUpper} />
          <Slider label="Fee horizon" value={horizon} minimum={1} maximum={365} step={1} display={`${horizon} days`} onChange={setHorizon} />
          <button className="button button-primary" disabled={pendingLp} type="submit"><Search size={16} /> {pendingLp ? 'Finding pools…' : 'Compare liquidity pools'}</button>
        </form>
        <DataFooter mode={comparison?.sourceMode} />
      </section>
      <div className="results-stack" aria-busy={pendingLp}>
        {lpError && <Notice danger>{lpError}</Notice>}
        {comparison && <DataNotes info={comparison} />}
        <section className="panel">
          <PanelHeading title="Venue comparison" description={comparison ? `${comparison.query} · Raydium, Orca, and Meteora` : 'Raydium, Orca, and Meteora'}><Droplets size={18} aria-hidden="true" /></PanelHeading>
          {comparison ? <PoolTable items={comparison.pools} selected={pool} onSelect={setPoolAddress} /> : <EmptyState title={pendingLp ? 'Finding matching pools' : 'No pool comparison available'} pending={pendingLp} />}
          <DataFooter mode={comparison?.sourceMode} />
        </section>
        <section className="panel chart-panel">
          <PanelHeading title="Fee income vs impermanent loss" description={pool ? `${pool.name} · ${pool.dex} · ${horizon}-day fee estimate` : 'Price shocks from −70% to +200%'}>
            {plan ? <span className="chart-legend-group">{series.map((line) => <span className="chart-legend" key={line.dataKey}><span style={{ background: line.color }} />{line.name}</span>)}</span> : <Layers3 size={18} aria-hidden="true" />}
          </PanelHeading>
          {plan ? <>
            <ScenarioChart plan={plan} shock={shock} />
            <div className="shock-control"><Slider label="Price shock" value={shock} minimum={-70} maximum={200} step={5} display={pct(shock / 100, true)} onChange={setShock} /></div>
            <div className="metrics metrics-scenario">
              <Metric label="Concentration" value={`${number(plan.concentrationMultiplier)}×`} hint="Active-range liquidity" />
              <Metric label="Impermanent loss" value={pct(scenario?.impermanentLoss)} valueClass="negative" />
              <Metric label="Net vs HODL" value={usd(scenario?.netVsHoldUsd)} valueClass={tone(scenario?.netVsHoldUsd)} />
              <Metric label="Net P&L" value={usd(scenario?.netPnlUsd)} hint="Against initial position" valueClass={tone(scenario?.netPnlUsd)} />
              <Metric label="Fee breakeven" value={scenario?.breakevenDays == null ? '—' : `${number(scenario.breakevenDays)} days`} hint={scenario?.inRange ? 'In range at this shock' : 'Out of range at this shock'} />
            </div>
            <div className="panel-inset"><p className="method-note"><CircleGauge size={16} aria-hidden="true" />24h volume and pool fees are extrapolated for the selected horizon. {plan.modelAssumption === 'DLMM_CLMM_PROXY' && 'DLMM uses a continuous range estimate when bin data is unavailable.'}</p></div>
          </> : <EmptyState title={pendingLp ? 'Loading pool inputs' : 'Fee and liquidity inputs required'} pending={pendingLp}>Select a pool with an observed fee tier, volume, and liquidity.</EmptyState>}
          <DataFooter mode={pool?.sourceMode} />
        </section>
      </div>
    </div>
    <AssetRadar monitor={monitor} error={rwaError} pending={pendingRwa} />
  </div>
}
