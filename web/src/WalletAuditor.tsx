import { ArrowDownToLine, ArrowUpRight, ChevronsRight, Fingerprint, ScanSearch, Wallet } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { SlippageReport } from '../../shared/quant/slippage'
import { downloadFile, request, requestError, type ResponseInfo, type SourceMode } from './api'
import type { PoolCollection } from './Backtester'
import { chartTooltip, DataFooter, DataNotes, EmptyState, Metric, ModeBadge, Notice, PanelHeading } from './components'
import { bps, datetime, isSolanaAddress, price, shortAddress, units, usd } from './format'

interface WalletSummary {
  address: string
  solBalance: number | null
  tokenAccounts: Array<{ mint: string, amount: number, decimals: number, accountCount: number }>
  signatures: Array<{ signature: string, failed: boolean }>
}

interface AuditResult extends ResponseInfo {
  wallet: WalletSummary
  rpcSourceMode: SourceMode
  report: SlippageReport
  csv: string
  observedCount: number
}

const slippageBands = [
  { max: -100, label: '≤ −100', color: '#4ebc9d' },
  { max: -25, label: '−100 to −25', color: '#58cdae' },
  { max: 0, label: '−25 to 0', color: '#6ad7b9' },
  { max: 25, label: '0 to 25', color: '#ddb977' },
  { max: 100, label: '25 to 100', color: '#ec9777' },
  { max: Infinity, label: '> 100', color: '#f77e8f' },
]

function Distribution({ report }: { report: SlippageReport }) {
  const bins = slippageBands.map((band) => ({ ...band, fills: 0 }))
  for (const fill of report.fills) {
    const bin = bins.find(({ max }) => fill.slippageBps <= max)
    if (bin) bin.fills += 1
  }

  return <div className="chart chart-distribution">
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={bins} margin={{ top: 10, right: 8, bottom: 4, left: 0 }}>
        <CartesianGrid vertical={false} stroke="#24303e" strokeDasharray="3 5" />
        <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={9} />
        <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={37} />
        <Tooltip {...chartTooltip} cursor={{ fill: '#26334255' }} formatter={(value) => [value, 'Matched fills']} labelFormatter={(label) => `${label} bps`} />
        <Bar dataKey="fills" radius={[4, 4, 0, 0]} maxBarSize={48} isAnimationActive={false}>
          {bins.map((bin) => <Cell key={bin.label} fill={bin.color} />)}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  </div>
}

function Holdings({ result }: { result: AuditResult }) {
  const { wallet } = result
  return <section className="panel">
    <PanelHeading title="Solana balances"><ModeBadge mode={result.rpcSourceMode} /></PanelHeading>
    <div className="holdings">
      <span className="sol-mark" aria-hidden="true"><i /><i /><i /></span>
      <div><span>SOL balance</span><strong title={wallet.solBalance?.toString()}>{units(wallet.solBalance)} {wallet.solBalance != null && <small>SOL</small>}</strong></div>
    </div>
    <dl className="wallet-counts"><div><dt>SPL token accounts</dt><dd>{wallet.tokenAccounts.length}</dd></div>
      <div><dt>Recent confirmed signatures</dt><dd>{wallet.signatures.length}</dd></div></dl>
    {wallet.tokenAccounts.length > 0 && <details className="signatures">
      <summary>View token balances</summary>
      <ul>{wallet.tokenAccounts.map(({ mint, amount }) => <li key={mint}><a title={mint} href={`https://explorer.solana.com/address/${encodeURIComponent(mint)}`} target="_blank" rel="noreferrer">{shortAddress(mint)} <ArrowUpRight size={12} /></a><span className="token-balance" title={String(amount)}>{units(amount)}</span></li>)}</ul>
    </details>}
    {wallet.signatures.length > 0 && <details className="signatures">
      <summary>View recent signatures</summary>
      <ul>{wallet.signatures.map(({ signature, failed }) => <li key={signature}><a href={`https://explorer.solana.com/tx/${encodeURIComponent(signature)}`} target="_blank" rel="noreferrer">{shortAddress(signature)} <ArrowUpRight size={12} /></a>{failed && <span className="token-balance negative">Failed</span>}</li>)}</ul>
    </details>}
    <a className="explorer-link" href={`https://explorer.solana.com/address/${encodeURIComponent(wallet.address)}`} target="_blank" rel="noreferrer">View wallet on Solana Explorer <ArrowUpRight size={13} /></a>
  </section>
}

function AuditPanels({ result }: { result: AuditResult }) {
  const { wallet, report } = result
  const fileBase = `solpulse-audit-${wallet.address}`
  const matched = report.fills.length
  const unmatched = report.unmatchedFills.length

  return <>
    <div className="metrics metrics-audit">
      <Metric label="Execution grade" value={matched ? report.grade : '—'} hint={`${matched} matched · ${result.observedCount} observed`} />
      <Metric label="Weighted slippage" value={bps(report.weightedSlippageBps, true)} hint="Positive means execution cost" valueClass={report.weightedSlippageBps == null ? '' : report.weightedSlippageBps > 0 ? 'negative' : 'positive'} />
      <Metric label="Slippage cost" value={matched ? usd(report.totalSlippageCostUsd) : '—'} hint="Against timestamped reference" valueClass={report.totalSlippageCostUsd > 0 ? 'negative' : ''} />
      <Metric label="Total execution cost" value={matched ? usd(report.totalCostUsd) : '—'} hint={`${usd(report.totalFeesUsd)} in matched fees`} valueClass={report.totalCostUsd > 0 ? 'negative' : ''} />
    </div>
    <DataNotes info={result} />
    <section className="panel chart-panel">
      <PanelHeading title="Slippage distribution" description={`${shortAddress(wallet.address)} · Signed bps · ${unmatched} without a reference`}>
        <ModeBadge mode={result.sourceMode} />
      </PanelHeading>
      {matched ? <Distribution report={report} /> : <EmptyState title="No fills have a matched reference">Try a sample wallet or check the request provenance for upstream coverage.</EmptyState>}
      <DataFooter mode={result.sourceMode} />
    </section>
    <section className="panel">
      <PanelHeading title="Worst fills" description="Largest adverse USD slippage among matched swaps">
        <button className="button button-small" type="button" onClick={() => downloadFile(`${fileBase}.csv`, result.csv, 'text/csv;charset=utf-8')}><ArrowDownToLine size={14} /> CSV</button>
        <button className="button button-small" type="button" onClick={() => downloadFile(`${fileBase}.json`, JSON.stringify(result, null, 2), 'application/json')}><ArrowDownToLine size={14} /> JSON</button>
      </PanelHeading>
      {report.worstFills.length ? <div className="table-scroll">
        <table>
          <thead><tr><th>Time (UTC)</th><th>Side</th><th>Fill price</th><th>Reference</th><th>Slippage</th><th>Cost</th></tr></thead>
          <tbody>{report.worstFills.map((fill) => <tr key={fill.id}>
            <td>{datetime(fill.timestamp)}</td><td><span className={`side-tag side-${fill.side}`}>{fill.side}</span></td>
            <td>{price(fill.fillPriceUsd)}</td><td>{price(fill.referencePriceUsd)}<small>{datetime(fill.referenceTimestamp)}</small></td>
            <td className={fill.slippageBps > 0 ? 'negative' : 'positive'}>{bps(fill.slippageBps, true)}</td><td>{usd(fill.slippageCostUsd)}</td>
          </tr>)}</tbody>
        </table>
      </div> : <EmptyState title="No adverse fills to display" />}
      <DataFooter mode={result.sourceMode} />
    </section>
  </>
}

export function WalletAuditor({ connectedAddress, samples, record }: {
  connectedAddress: string, samples: PoolCollection['sampleWallets'], record: (info: ResponseInfo) => void,
}) {
  const [address, setAddress] = useState(connectedAddress)
  const [result, setResult] = useState<AuditResult>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)

  useEffect(() => {
    setAddress(connectedAddress)
  }, [connectedAddress])

  async function run(value: string) {
    const input = value.trim()
    if (!isSolanaAddress(input)) {
      setError('Enter a valid Solana public address.')
      return
    }

    setAddress(input)
    setPending(true)
    setError('')
    try {
      const response = await request<AuditResult>('/wallet/audit', { address: input })
      setResult(response)
      record(response)
    } catch (error) {
      setError(requestError(error, record))
    } finally {
      setPending(false)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void run(address)
  }

  return <div className="backtest-layout">
    <div className="results-stack">
      <section className="panel">
        <PanelHeading title="Wallet selection" description="Audit public Solana swap activity." />
        <form className="config-form" onSubmit={submit}>
          <label className="field"><span className="field-label">Solana public address</span>
            <input className="mono" type="text" placeholder="Paste a wallet address" value={address} onChange={(event) => setAddress(event.target.value)} autoComplete="off" spellCheck={false} required />
          </label>
          <button className="button button-primary" type="submit" disabled={pending}><ScanSearch size={17} /> {pending ? 'Auditing wallet…' : 'Run wallet audit'}</button>
          {samples.length > 0 && <>
            <hr />
            <span className="field-label">Sample wallets</span>
            <div className="sample-wallets">{samples.map((sample) => <button className="sample-wallet" key={sample.address} type="button" disabled={pending} onClick={() => void run(sample.address)}>
              <Fingerprint size={16} aria-hidden="true" /><span>{sample.label}<small>{shortAddress(sample.address)}</small></span><ChevronsRight size={15} aria-hidden="true" />
            </button>)}</div>
          </>}
        </form>
        <DataFooter />
      </section>
      {result && <Holdings result={result} />}
    </div>
    <div className="results-stack" aria-busy={pending}>
      {error && <Notice danger>{error}</Notice>}
      {result ? <AuditPanels result={result} /> : <section className="panel">
        <PanelHeading title="Execution report" description="Time-matched market references and realized trading costs"><Wallet size={19} /></PanelHeading>
        <EmptyState title={pending ? 'Matching wallet swaps' : 'Select a wallet to audit'} pending={pending}>
          {pending ? 'Reading public transactions and matching available market prices.' : 'Paste a public address, connect a wallet, or select a sample trader.'}
        </EmptyState>
        <DataFooter />
      </section>}
    </div>
  </div>
}
