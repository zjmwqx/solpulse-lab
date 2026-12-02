import { Activity, ArrowUpRight, ChartNoAxesCombined, ChevronDown, GitBranch, Layers3, ScanLine, Wallet } from 'lucide-react'
import { useCallback, useEffect, useState, type KeyboardEvent } from 'react'
import { sampleWallets } from '../../shared/market'
import { request, requestError, type Provenance, type ResponseInfo, type SourceMode } from './api'
import { Backtester, type PoolCollection } from './Backtester'
import { Attribution, ModeBadge, ProvenanceDrawer } from './components'
import { shortAddress } from './format'
import { RiskDesk } from './RiskDesk'
import { WalletAuditor } from './WalletAuditor'
import { WalletConnect } from './WalletConnect'

const modules = [
  { id: 'backtest', label: 'DEX Backtester', title: 'DEX Backtester', description: 'Test Solana DEX strategies against active and dead pools, with explicit fees and liquidity impact.', icon: ChartNoAxesCombined },
  { id: 'audit', label: 'Slippage Auditor', title: 'Execution Slippage Auditor', description: 'Benchmark public Solana wallet swaps against time-matched prices and isolate execution drag.', icon: ScanLine },
  { id: 'risk', label: 'LP & RWA Risk Desk', title: 'LP & RWA Risk Desk', description: 'Compare Solana liquidity venues, stress-test position ranges, and monitor tokenized equity risk.', icon: Layers3 },
] as const

type ModuleId = typeof modules[number]['id']
type Health = { solanaRpcStatus: string; configuredMode: SourceMode } & ResponseInfo

export function App() {
  const [tab, setTab] = useState<ModuleId>('backtest')
  const [visited, setVisited] = useState<ModuleId[]>(['backtest'])
  const [address, setAddress] = useState('')
  const [walletOpen, setWalletOpen] = useState(false)
  const [provenanceOpen, setProvenanceOpen] = useState(false)
  const [provenance, setProvenance] = useState<Provenance[]>([])
  const [panelModes, setPanelModes] = useState<Partial<Record<ModuleId, SourceMode>>>({})
  const [health, setHealth] = useState<Health>()
  const [healthError, setHealthError] = useState('')
  const [pools, setPools] = useState<PoolCollection>()
  const [collectionError, setCollectionError] = useState('')

  const record = useCallback((response: ResponseInfo, area?: ModuleId) => {
    if (response.provenance?.length) setProvenance((previous) => [...response.provenance, ...previous])
    if (area && response.sourceMode) setPanelModes((modes) => ({ ...modes, [area]: response.sourceMode }))
  }, [])

  const recordBacktest = useCallback((response: ResponseInfo) => record(response, 'backtest'), [record])
  const recordAudit = useCallback((response: ResponseInfo) => record(response, 'audit'), [record])
  const recordRisk = useCallback((response: ResponseInfo) => record(response, 'risk'), [record])

  useEffect(() => {
    const abort = new AbortController()
    void request<Health>('/health', undefined, abort.signal).then((response) => {
      setHealth(response)
      record(response)
    }).catch((error) => {
      if (!abort.signal.aborted) setHealthError(requestError(error, record))
    })
    void request<PoolCollection>('/pools/solana', undefined, abort.signal).then((response) => {
      setPools(response)
      record(response)
    }).catch((error) => {
      if (!abort.signal.aborted) setCollectionError(requestError(error, record))
    })
    return () => abort.abort()
  }, [record])

  function selectTab(id: ModuleId) {
    setTab(id)
    setVisited((previous) => previous.includes(id) ? previous : [...previous, id])
  }

  function navigateTabs(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const newIndex = event.key === 'Home' ? 0 : event.key === 'End' ? modules.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + modules.length) % modules.length
    const id = modules[newIndex].id
    selectTab(id)
    document.getElementById(`tab-${id}`)?.focus()
  }

  const module = modules.find((item) => item.id === tab)!
  const mode = panelModes[tab] ?? pools?.sourceMode ?? health?.sourceMode

  return <>
    <header className="site-header">
      <div className="shell header-inner">
        <div className="brand"><span className="brand-mark"><Activity size={23} strokeWidth={2.2} aria-hidden="true" /></span><div><strong>SolPulse<span> Lab</span></strong><small>SOLANA QUANT TERMINAL</small></div></div>
        <div className="header-actions">
          <div className="header-attribution"><Attribution /></div>
          {healthError && collectionError && !mode ? <span className="mode-badge mode-snapshot">API UNAVAILABLE</span> : <ModeBadge mode={mode} />}
          <button className="button connect-button" type="button" onClick={() => setWalletOpen(true)} title={address || 'Select a Solana wallet'}>
            <Wallet size={16} aria-hidden="true" /><span>{address ? shortAddress(address) : 'Connect wallet'}</span><ChevronDown size={14} aria-hidden="true" />
          </button>
        </div>
      </div>
    </header>
    <div className="tab-bar">
      <div className="shell tab-inner">
        <nav aria-label="Analysis modules" className="tab-list" role="tablist">
          {modules.map(({ id, label, icon: Icon }, index) => <button type="button" key={id} id={`tab-${id}`} role="tab" className="module-tab" aria-selected={id === tab} aria-controls={`panel-${id}`} tabIndex={id === tab ? 0 : -1}
            onClick={() => selectTab(id)} onKeyDown={(event) => navigateTabs(event, index)}><Icon size={17} aria-hidden="true" />{label}</button>)}
        </nav>
        <div className="network-indicator" title={health ? `Solana RPC status: ${health.solanaRpcStatus}` : undefined}><span aria-hidden="true" />Solana mainnet</div>
      </div>
    </div>
    <main className="shell page">
      <div className="page-heading">
        <div><h1>{module.title}</h1><p>{module.description}</p></div>
        <button type="button" className="button provenance-button" onClick={() => setProvenanceOpen(true)}><GitBranch size={16} aria-hidden="true" /> API Provenance <ArrowUpRight size={13} aria-hidden="true" /></button>
      </div>
      <div className="module-panel" role="tabpanel" id="panel-backtest" aria-labelledby="tab-backtest" hidden={tab !== 'backtest'}><Backtester collection={pools} collectionError={collectionError} record={recordBacktest} /></div>
      <div className="module-panel" role="tabpanel" id="panel-audit" aria-labelledby="tab-audit" hidden={tab !== 'audit'}>
        {visited.includes('audit') && <WalletAuditor connectedAddress={address} samples={pools?.sampleWallets ?? sampleWallets} record={recordAudit} />}
      </div>
      <div className="module-panel" role="tabpanel" id="panel-risk" aria-labelledby="tab-risk" hidden={tab !== 'risk'}>{visited.includes('risk') && <RiskDesk record={recordRisk} />}</div>
    </main>
    <footer className="site-footer">
      <div className="shell footer-inner"><span>SolPulse Lab</span><Attribution /></div>
    </footer>
    {walletOpen && <WalletConnect current={address} onClose={() => setWalletOpen(false)} onChoose={(value) => {
      setAddress(value)
      setWalletOpen(false)
      if (value) selectTab('audit')
    }} />}
    {provenanceOpen && <ProvenanceDrawer items={provenance} onClose={() => setProvenanceOpen(false)} />}
  </>
}
