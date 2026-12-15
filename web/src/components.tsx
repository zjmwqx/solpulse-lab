import { AlertTriangle, ArrowUpRight, ChevronDown, Database, GitBranch, Info, LoaderCircle, X } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'
import { type Provenance, type ResponseInfo, type SourceMode } from './api'

export const chartTooltip = {
  contentStyle: { background: '#111922', border: '1px solid #283544', borderRadius: '8px', fontSize: 12 },
  labelStyle: { color: '#b0bbcb', paddingBottom: 4 },
  itemStyle: { color: '#e8eef7' },
}

export function Attribution() {
  return <a className="attribution" href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">Data powered by CoinGecko API <ArrowUpRight size={12} aria-hidden="true" /></a>
}

export function ModeBadge({ mode }: { mode?: SourceMode }) {
  return <span className={`mode-badge ${mode === 'SNAPSHOT' ? 'mode-snapshot' : mode ? 'mode-live' : 'mode-pending'}`}>
    <span className="mode-dot" aria-hidden="true" />{mode ?? 'CONNECTING'}
  </span>
}

export function PanelHeading({ title, description, children }: { title: string, description?: string, children?: ReactNode }) {
  return <div className="panel-heading">
    <div><h2>{title}</h2>{description && <p>{description}</p>}</div>
    {children && <div className="panel-meta">{children}</div>}
  </div>
}

export function DataFooter({ mode }: { mode?: SourceMode }) {
  return <div className="data-footer"><Attribution />{mode && <ModeBadge mode={mode} />}</div>
}

export function Notice({ children, danger = false }: { children: ReactNode, danger?: boolean }) {
  return <div className={`notice ${danger ? 'notice-danger' : ''}`} role={danger ? 'alert' : 'status'}>
    <AlertTriangle size={16} aria-hidden="true" /><span>{children}</span>
  </div>
}

export function DataNotes({ info }: { info: ResponseInfo }) {
  if (!info.notes?.length) return null
  const snapshot = info.sourceMode === 'SNAPSHOT'
  const degraded = info.notes.some(note => /offline|fallback|rate[ _-]?limit|error|failed/i.test(note))
    || info.provenance.some(item => ['offline', 'rate_limited', 'error', 'invalid'].includes(item.status))
  return <details className="notes-disclosure">
    <summary>
      <Info size={15} aria-hidden="true" />
      <span>Methodology &amp; data notes ({info.notes.length})</span>
      {(snapshot || degraded) && <span className="notes-status">{snapshot ? 'Snapshot' : 'Partial data'}</span>}
      <ChevronDown size={15} className="notes-chevron" aria-hidden="true" />
    </summary>
    <ul>{info.notes.map((note, index) => <li key={index}>{note}</li>)}</ul>
  </details>
}

export function EmptyState({ title, children, pending = false }: { title: string, children?: ReactNode, pending?: boolean }) {
  return <div className="empty-state" role="status">
    <div className="empty-icon">{pending ? <LoaderCircle size={21} className="animate-spin" /> : <Database size={21} />}</div>
    <strong>{title}</strong>{children && <p>{children}</p>}
  </div>
}

export function Metric({ label, value, hint, valueClass }: { label: string, value: ReactNode, hint?: string, valueClass?: string }) {
  return <div className="metric">
    <span className="metric-label">{label}</span>
    <strong className={valueClass}>{value}</strong>
    {hint && <small>{hint}</small>}
  </div>
}

export function Slider({ label, value, minimum, maximum, step, display, onChange }: {
  label: string, value: number, minimum: number, maximum: number, step: number, display: string, onChange: (value: number) => void,
}) {
  return <label className="field">
    <span className="field-label">{label}<output>{display}</output></span>
    <input type="range" min={minimum} max={maximum} step={step} value={value} onChange={(event) => onChange(event.currentTarget.valueAsNumber)} />
  </label>
}

export function Dialog({ title, onClose, children, drawer = false }: { title: string, onClose: () => void, children: ReactNode, drawer?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])

  return <dialog className={`dialog ${drawer ? 'dialog-drawer' : ''}`} ref={ref} aria-label={title}
    onCancel={(event) => { event.preventDefault(); onClose() }}
    onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
    <div className="dialog-content">
      <div className="dialog-heading">
        <h2>{drawer && <GitBranch size={19} aria-hidden="true" />}{title}</h2>
        <button className="icon-button" type="button" aria-label="Close dialog" onClick={onClose}><X size={19} /></button>
      </div>
      {children}
    </div>
  </dialog>
}

export function ProvenanceDrawer({ items, onClose }: { items: Provenance[], onClose: () => void }) {
  return <Dialog title="API Provenance" onClose={onClose} drawer>
    <p className="dialog-subtitle">Endpoints used by the terminal, with timestamps, source modes, and request latency.</p>
    {items.length === 0 ? <EmptyState title="No requests recorded yet" /> : <ol className="provenance-list">
      {items.map((item, index) => <li key={`${item.fetchedAt}-${index}`}>
        <div className="provenance-top"><ModeBadge mode={item.sourceMode} /><span>{item.status} · {item.latencyMs.toFixed(0)} ms</span></div>
        <code>{item.endpoint}</code>
        <time dateTime={item.fetchedAt}>{item.fetchedAt}</time>
      </li>)}
    </ol>}
    <DataFooter />
  </Dialog>
}
