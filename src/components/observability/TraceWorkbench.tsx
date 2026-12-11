'use client'

import { useEffect, useMemo, useState } from 'react'
import type { TraceDetail, TraceNode, TracePage, TraceSessionStatsPage, TraceSummary } from '@/types/os'

type Props = {
  page: TracePage | null; loading: boolean; error: string | null
  selectedTraceId: string; onSelectTrace: (id: string) => void
  runFilter: string; onRunFilterChange: (value: string) => void
  sessionFilter: string; onSessionFilterChange: (value: string) => void
  statusFilter: string; onStatusFilterChange: (value: string) => void
  onApplyFilters: () => void; onClearFilters: () => void; onPageChange: (page: number) => void; onRetry: () => void
  sessionStats: TraceSessionStatsPage | null; statsError: string | null; onRetryStats: () => void
  detail: TraceDetail | TraceNode | null; detailLoading: boolean; detailError: string | null; onRetryDetail: () => void
  dbId: string; appliedRun: string; appliedSession: string; appliedStatus: string; onRemoveFilter: (filter: 'run' | 'session' | 'status') => void
}

const button = 'rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-40'
const input = 'min-w-0 rounded-md border border-border bg-background px-3 py-2 text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand'
const value = (v: unknown) => v == null ? 'Not returned' : typeof v === 'string' ? v : JSON.stringify(v, null, 2)
const isDetail = (v: TraceDetail | TraceNode): v is TraceDetail => 'tree' in v && 'trace_id' in v
const failed = (n: TraceNode) => n.status?.toUpperCase() === 'ERROR' || !!n.error
const time = (s: string) => { const n = Date.parse(s); return Number.isFinite(n) ? n : null }
const flatten = (nodes: TraceNode[], depth = 0): { node: TraceNode; depth: number }[] => nodes.flatMap(node => [{ node, depth }, ...flatten(node.spans || [], depth + 1)])
const Badge = ({ status }: { status?: string }) => <span className={`shrink-0 rounded-full px-2 py-1 text-[10px] font-semibold ${status === 'ERROR' ? 'bg-destructive/10 text-destructive' : 'bg-accent text-primary'}`}>{status || 'UNSET'}</span>
const Json = ({ data }: { data: unknown }) => <pre className="max-h-72 min-w-0 overflow-auto whitespace-pre-wrap break-all rounded-md bg-background p-3 font-mono text-[11px]">{value(data)}</pre>

function SpanWorkbench({ detail, focus, setFocus, dbId }: { detail: TraceDetail | TraceNode; focus: boolean; setFocus: (value: boolean) => void; dbId: string }) {
  const roots = isDetail(detail) ? detail.tree || [] : [detail]
  const all = useMemo(() => flatten(roots), [detail]) // eslint-disable-line react-hooks/exhaustive-deps
  const [selected, setSelected] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [errorsOnly, setErrorsOnly] = useState(false)
  const [mode, setMode] = useState<'waterfall' | 'tree'>('waterfall')
  const [tab, setTab] = useState<'io' | 'metadata' | 'raw'>('io')
  useEffect(() => { setSelected(null); setCollapsed(new Set()); setErrorsOnly(false) }, [detail])
  const visible = useMemo(() => {
    const rows: typeof all = []
    const visit = (nodes: TraceNode[], depth: number) => nodes.forEach(node => {
      const descendants = flatten([node])
      if (errorsOnly && !descendants.some(row => failed(row.node))) return
      rows.push({ node, depth })
      if (!collapsed.has(node.id)) visit(node.spans || [], depth + 1)
    })
    visit(roots, 0)
    return rows
  }, [detail, collapsed, errorsOnly]) // eslint-disable-line react-hooks/exhaustive-deps
  const active = all.find(row => row.node.id === selected)?.node || all[0]?.node
  const errors = all.filter(row => failed(row.node))
  const deepestError = errors.reduce<typeof errors[number] | null>((best, row) => !best || row.depth > best.depth ? row : best, null)
  const validTimes = all.map(({ node }) => [time(node.start_time), time(node.end_time)] as const)
  const starts = validTimes.flatMap(([start]) => start === null ? [] : [start])
  const ends = validTimes.flatMap(([, end]) => end === null ? [] : [end])
  const start = starts.length ? Math.min(...starts) : 0
  const duration = ends.length ? Math.max(...ends) - start : 0
  const leaves = all.filter(({ node }) => !node.spans?.length)
  const leafDurations = leaves.map(({ node }) => { const a = time(node.start_time); const b = time(node.end_time); return a !== null && b !== null && b >= a ? b - a : null })
  const groups: Record<string, number> = {}
  if (leafDurations.every(d => d !== null)) leaves.forEach(({ node }, i) => { groups[node.type || 'Other'] = (groups[node.type || 'Other'] || 0) + (leafDurations[i] || 0) })
  const total = Object.values(groups).reduce((a, b) => a + b, 0)
  const summary = isDetail(detail) ? detail : null
  const component = summary && (summary.workflow_id ? ['workflow', summary.workflow_id] : summary.team_id ? ['team', summary.team_id] : summary.agent_id ? ['agent', summary.agent_id] : null)
  const langfuseProject = process.env.NEXT_PUBLIC_LANGFUSE_PROJECT_URL
  let langfuseUrl: string | null = null
  if (langfuseProject && summary?.trace_id) {
    try {
      const base = new URL(langfuseProject)
      if (base.protocol === 'http:' || base.protocol === 'https:') {
        base.pathname = `${base.pathname.replace(/\/$/, '')}/traces/${encodeURIComponent(summary.trace_id)}`
        base.search = ''
        base.hash = ''
        langfuseUrl = base.toString()
      }
    } catch { /* Invalid configuration does not create a link. */ }
  }
  const runUrl = summary?.run_id && summary.session_id && component ? `/?${new URLSearchParams({ view: 'runs', session_type: component[0], component_id: component[1], session_id: summary.session_id, run_id: summary.run_id, ...(dbId ? { db_id: dbId } : {}) })}` : null
  const keyDown = (event: React.KeyboardEvent) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    const target = event.target as HTMLElement
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
    event.preventDefault()
    const index = Math.max(0, visible.findIndex(row => row.node.id === active?.id))
    const next = visible[Math.max(0, Math.min(visible.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))]
    if (next) setSelected(next.node.id)
  }
  return <section className="min-w-0 space-y-3" onKeyDown={keyDown}>
    <header className="min-w-0 rounded-xl border border-border bg-card p-4">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2"><div className="min-w-0"><h2 className="break-words text-base font-semibold">{summary?.name || detail.name}</h2><p className="break-all font-mono text-[10px] text-muted">{summary?.trace_id || (!isDetail(detail) ? detail.id : '')}</p></div><div className="flex items-center gap-2"><Badge status={detail.status}/><button className={button} onClick={() => setFocus(!focus)}>{focus ? 'Exit focus' : 'Focus Trace'}</button></div></div>
      <div className="mt-2 flex flex-wrap gap-x-4 text-xs text-muted"><span>Duration: {detail.duration || 'Not returned'}</span><span>{all.length} spans</span>{runUrl ? <a className="text-brand underline" href={runUrl}>關聯 Run →</a> : <span>未關聯 Run</span>}{langfuseUrl && <a className="text-brand underline" href={langfuseUrl} target="_blank" rel="noreferrer">Langfuse ↗</a>}</div>
      {deepestError && <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md bg-destructive/10 p-2 text-xs text-destructive"><span>{errors.length} 個失敗 Span</span><button className={button} onClick={() => { setCollapsed(new Set()); setSelected(deepestError.node.id) }}>定位錯誤 Span →</button></div>}
      {total > 0 && <div className="mt-3"><div className="flex h-2 overflow-hidden rounded-full bg-accent">{Object.entries(groups).map(([name, ms], index) => <div key={name} title={`${name}: ${ms} ms`} style={{ width: `${ms / total * 100}%`, backgroundColor: ['#4f6bed', '#15a8a0', '#e8a23a', '#a879c5'][index % 4] }}/>)}</div><p className="mt-1 text-[10px] text-muted">葉節點耗時：{Object.entries(groups).map(([name, ms]) => `${name} ${Math.round(ms)} ms`).join(' · ')}</p></div>}
    </header>
    <div className={focus ? 'grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2' : 'min-w-0 space-y-3'}>
      <section className="min-w-0 rounded-xl border border-border bg-card p-3"><div className="mb-3 flex flex-wrap items-center gap-2"><button className={button} aria-pressed={mode === 'waterfall'} onClick={() => setMode('waterfall')}>瀑布圖 Waterfall</button><button className={button} aria-pressed={mode === 'tree'} onClick={() => setMode('tree')}>階層樹 Tree</button><label className="ml-auto flex items-center gap-1 text-xs"><input type="checkbox" checked={errorsOnly} onChange={e => setErrorsOnly(e.target.checked)}/>只看錯誤</label></div>
        {duration <= 0 && mode === 'waterfall' && <p className="mb-2 text-xs text-muted">時間戳不足，以階層和文字耗時顯示。</p>}
        <div className="min-w-0 space-y-1">{visible.map(({ node, depth }) => { const a = time(node.start_time); const b = time(node.end_time); const valid = duration > 0 && a !== null && b !== null && b >= a; return <div key={node.id} className={`min-w-0 rounded-md border p-2 ${active?.id === node.id ? 'border-brand bg-accent' : 'border-transparent'}`}><div className="flex min-w-0 items-center gap-1" style={{ paddingLeft: `${Math.min(depth, 8) * 12}px` }}>{node.spans?.length ? <button className="shrink-0 text-xs" aria-label={`${collapsed.has(node.id) ? 'Expand' : 'Collapse'} ${node.name}`} onClick={() => setCollapsed(current => { const next = new Set(current); if (next.has(node.id)) next.delete(node.id); else next.add(node.id); return next })}>{collapsed.has(node.id) ? '▸' : '▾'}</button> : <span className="w-3"/>}<button className="min-w-0 flex-1 truncate text-left text-xs font-medium" onClick={() => setSelected(node.id)}>{node.name}</button><span className="shrink-0 text-[10px] text-muted">{node.duration || '—'}</span><Badge status={node.status}/></div>{mode === 'waterfall' && valid && <div className="mt-1 h-1.5 rounded-full bg-accent"><div className="h-full rounded-full bg-brand" style={{ marginLeft: `${Math.max(0, Math.min(100, (a - start) / duration * 100))}%`, width: `${Math.max(0, Math.min(100, (b - a) / duration * 100))}%` }}/></div>}</div> })}{visible.length === 0 && <p className="p-3 text-xs text-muted">沒有符合條件的 Span。</p>}</div>
      </section>
      <section className="min-w-0 rounded-xl border border-border bg-card p-3"><h3 className="mb-2 truncate text-sm font-semibold">{active?.name || 'Span detail'}</h3><div className="mb-3 flex flex-wrap gap-2">{([['io', '輸入 / 輸出'], ['metadata', 'Metadata'], ['raw', 'Raw JSON']] as const).map(([id, label]) => <button key={id} className={button} aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>)}</div>{active && (tab === 'io' ? <div className="space-y-3">{failed(active) && <div className="rounded-md bg-destructive/10 p-3 text-xs text-destructive">{active.error || 'ERROR · error details not returned'}</div>}<div className={focus ? 'space-y-3' : 'grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2'}>{([['Input', active.input], ['Output', active.output]] as const).map(([label, data]) => <div key={label} className="min-w-0"><div className="mb-1 flex justify-between text-xs font-medium">{label}<button className="text-brand" onClick={() => void navigator.clipboard.writeText(value(data))}>複製</button></div><Json data={data}/></div>)}</div></div> : tab === 'metadata' ? <Json data={{ id: active.id, type: active.type, step_type: active.step_type, run_id: summary?.run_id, session_id: summary?.session_id, agent_id: summary?.agent_id, team_id: summary?.team_id, workflow_id: summary?.workflow_id, metadata: active.metadata, extra_data: active.extra_data }}/> : <div className="space-y-3"><Json data={active}/><details><summary className="cursor-pointer text-xs font-medium">完整 Trace JSON</summary><Json data={detail}/></details></div>)}</section>
    </div>
  </section>
}

export default function TraceWorkbench(p: Props) {
  const [search, setSearch] = useState('')
  const [focus, setFocus] = useState(false)
  const traces = (p.page?.data || []).filter(t => `${t.name} ${t.trace_id}`.toLowerCase().includes(search.toLowerCase()))
  const currentPage = p.page?.meta.page || 1
  const pages = Math.max(1, p.page?.meta.total_pages || 1)
  const errors = (p.page?.data || []).filter(t => t.status === 'ERROR' || t.error_count > 0).length
  const select = (trace: TraceSummary) => p.onSelectTrace(trace.trace_id)
  return <div className="min-w-0 space-y-3">
    <form className="flex min-w-0 flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3" onSubmit={e => { e.preventDefault(); p.onApplyFilters() }}>
      <select aria-label="Status" className={input} value={p.statusFilter} onChange={e => p.onStatusFilterChange(e.target.value)}><option value="">全部狀態</option><option>OK</option><option>ERROR</option><option>UNSET</option></select>
      <input aria-label="Run ID" className={`${input} flex-1`} placeholder="精確 Run ID" value={p.runFilter} onChange={e => p.onRunFilterChange(e.target.value)}/><input aria-label="Session ID" className={`${input} flex-1`} placeholder="精確 Session ID" value={p.sessionFilter} onChange={e => p.onSessionFilterChange(e.target.value)}/><input aria-label="Search trace" className={`${input} flex-1`} placeholder="搜尋本頁名稱 / Trace ID" value={search} onChange={e => setSearch(e.target.value)}/><button className={button}>篩選</button><button type="button" className={button} onClick={() => { setSearch(''); p.onClearFilters() }}>清除</button>
    </form>
    <div className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-2 rounded-lg border border-border bg-card px-3 py-2 text-xs"><span>Traces <b>{p.page?.meta.total_count ?? '—'}</b></span><span>本頁錯誤 <b>{errors}</b></span><span>Sessions <b>{p.sessionStats?.meta.total_count ?? '—'}</b></span>{p.statsError && <button className="text-destructive underline" onClick={p.onRetryStats}>Session 統計失敗 · Retry</button>}{([['run', p.appliedRun], ['session', p.appliedSession], ['status', p.appliedStatus]] as const).filter(([, v]) => v).map(([key, v]) => <button key={key} className="rounded-full bg-accent px-2 py-1" onClick={() => p.onRemoveFilter(key)}>{key}: {v} ×</button>)}<span className="text-muted">原生 GET /traces 與外部 Langfuse OTel 分開標示</span></div>
    {p.appliedSession && !p.appliedRun && !p.selectedTraceId && (p.page?.meta.total_count ?? p.page?.data.length ?? 0) > 1 && <p className="rounded-md bg-accent p-3 text-xs">此 Session 的相關 Traces，不自動推測對應 Run。請選擇 Trace。</p>}
    <div className={focus ? 'min-w-0' : 'grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-[300px_minmax(0,1fr)]'}>
      {!focus && <section className="min-w-0 rounded-xl border border-border bg-card p-3"><div className="mb-3 flex items-center justify-between"><h2 className="text-sm font-semibold">原生 Traces</h2><button className={button} onClick={p.onRetry}>重新整理</button></div>{p.loading ? <p role="status" className="p-4 text-xs text-muted">載入中…</p> : p.error ? <div className="p-3 text-xs text-destructive">{p.error}<button className={`${button} ml-2`} onClick={p.onRetry}>Retry</button></div> : traces.length === 0 ? <p className="p-4 text-xs text-muted">{p.appliedRun && !p.page?.data.length ? '查無此 Run 的原生 Trace（HTTP 200／0 筆）。' : '沒有符合條件的 Traces。'}</p> : <div className="space-y-1">{traces.map(trace => <button key={trace.trace_id} className={`block w-full min-w-0 rounded-lg border p-2 text-left ${p.selectedTraceId === trace.trace_id ? 'border-brand bg-accent' : 'border-transparent hover:bg-accent'}`} onClick={() => select(trace)}><div className="flex min-w-0 items-center gap-2"><span className="min-w-0 flex-1 truncate text-xs font-medium">{trace.name}</span><span className="shrink-0 text-[10px] text-muted">{trace.duration}</span><Badge status={trace.status}/></div><p className="truncate font-mono text-[10px] text-muted">{trace.trace_id}</p></button>)}</div>}<div className="mt-3 flex items-center justify-between text-[10px]"><button className={button} disabled={currentPage <= 1} onClick={() => p.onPageChange(currentPage - 1)}>Previous</button><span>{currentPage} / {pages}</span><button className={button} disabled={currentPage >= pages} onClick={() => p.onPageChange(currentPage + 1)}>Next</button></div></section>}
      <div className="min-w-0">{p.detailLoading ? <p className="p-6 text-sm text-muted">載入 Trace 詳情…</p> : p.detailError ? <div className="p-4 text-xs text-destructive">{p.detailError}<button className={`${button} ml-2`} onClick={p.onRetryDetail}>Retry</button></div> : p.detail ? <><SpanWorkbench detail={p.detail} focus={focus} setFocus={setFocus} dbId={p.dbId}/></> : <p className="rounded-xl border border-border bg-card p-8 text-center text-sm text-muted">選擇 Trace 查看詳情。</p>}</div>
    </div>
  </div>
}
