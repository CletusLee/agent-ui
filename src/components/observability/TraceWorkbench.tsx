'use client'

import { isRbac403Message } from '@/api/os'
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent
} from 'react'
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  X
} from 'lucide-react'
import { toast } from 'sonner'
import { useCapabilities } from '@/hooks/useCapabilities'
import { SourceUnavailable } from '../control/WorkspaceSource'

import type {
  TraceDetail,
  TraceNode,
  TracePage,
  TraceSessionStatsPage
} from '@/types/os'
import styles from './trace.module.css'

type TraceFilter = 'run' | 'session' | 'status'

type Props = {
  page: TracePage | null
  loading: boolean
  error: string | null
  selectedTraceId: string
  onSelectTrace: (id: string) => void
  runFilter: string
  onRunFilterChange: (value: string) => void
  sessionFilter: string
  onSessionFilterChange: (value: string) => void
  statusFilter: string
  onStatusFilterChange: (value: string) => void
  onApplyFilters: () => void
  onClearFilters: () => void
  onPageChange: (page: number) => void
  onRetry: () => void
  sessionStats: TraceSessionStatsPage | null
  statsError: string | null
  onRetryStats: () => void
  detail: TraceDetail | TraceNode | null
  detailLoading: boolean
  detailError: string | null
  onRetryDetail: () => void
  dbId: string
  appliedRun: string
  appliedSession: string
  appliedStatus: string
  onRemoveFilter: (filter: TraceFilter) => void
}

type SpanRow = {
  node: TraceNode
  depth: number
  start: number | null
  end: number | null
  children: SpanRow[]
  hasError: boolean
}

type DetailTab = 'io' | 'metadata' | 'raw'

const button =
  'inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-xs font-medium hover:bg-accent aria-pressed:border-brand aria-pressed:bg-accent aria-pressed:text-brand disabled:opacity-40'
const input =
  'min-h-9 min-w-0 w-full rounded-md border border-border bg-background px-2.5 py-1 text-xs'
const card = 'min-w-0 rounded-xl border border-border bg-card'

const formatValue = (value: unknown) => {
  if (value == null || value === '') return 'Not returned'
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
}

const isDetail = (detail: TraceDetail | TraceNode): detail is TraceDetail =>
  'trace_id' in detail

const normalizedStatus = (status?: string) => status?.toUpperCase() || 'UNSET'
const hasError = (node: TraceNode) =>
  normalizedStatus(node.status) === 'ERROR' || Boolean(node.error)

const time = (stamp?: string | null) => {
  const ms = stamp ? Date.parse(stamp) : NaN
  return Number.isFinite(ms) ? ms : null
}

const durationLabel = (ms: number) =>
  ms >= 1000
    ? `${new Intl.NumberFormat('en', { maximumFractionDigits: 2 }).format(ms / 1000)} s`
    : `${Math.round(ms)} ms`

function spanRows(nodes: TraceNode[], depth = 0): SpanRow[] {
  return nodes.map((node) => {
    const children = spanRows(node.spans || [], depth + 1)
    const start = time(node.start_time)
    const end = time(node.end_time)
    return {
      node,
      depth,
      start,
      end: end !== null && start !== null && end >= start ? end : null,
      children,
      hasError: hasError(node) || children.some((child) => child.hasError)
    }
  })
}

function flatten(
  rows: SpanRow[],
  collapsed?: Set<string>,
  errorsOnly = false
): SpanRow[] {
  return rows.flatMap((row) => {
    if (errorsOnly && !row.hasError) return []
    if (collapsed?.has(row.node.id)) return [row]
    return [row, ...flatten(row.children, collapsed, errorsOnly)]
  })
}

function traceTiming(rows: SpanRow[]) {
  let first = Infinity
  let last = -Infinity
  const groups = new Map<string, number>()
  let hasUntimedLeaf = false

  for (const { node, start, end, children } of rows) {
    if (start === null || end === null) {
      if (!children.length) hasUntimedLeaf = true
      continue
    }
    first = Math.min(first, start)
    last = Math.max(last, end)
    if (!children.length) {
      const type = node.type || 'Other'
      groups.set(type, (groups.get(type) || 0) + end - start)
    }
  }

  const breakdown = hasUntimedLeaf
    ? []
    : [...groups].sort((a, b) => b[1] - a[1])
  return {
    first,
    duration: last > first ? last - first : 0,
    breakdown,
    leafTotal: breakdown.reduce((total, [, ms]) => total + ms, 0)
  }
}

const spanTone: Record<string, string> = {
  agent: 'var(--span-agent)',
  workflow: 'var(--span-agent)',
  team: 'var(--span-agent)',
  model: 'var(--span-model)',
  tool: 'var(--span-tool)',
  step: 'var(--span-step)'
}

const typeTone = (type: string) => {
  const key = type.toLowerCase()
  return Object.hasOwn(spanTone, key) ? spanTone[key] : 'var(--span-other)'
}

function Badge({ status }: { status?: string }) {
  const normalized = normalizedStatus(status)
  return (
    <span className={styles.badge} data-status={normalized}>
      {normalized === 'OK' ? <Check aria-hidden className="size-3" /> : null}
      {normalized === 'ERROR' ? <X aria-hidden className="size-3" /> : null}
      {normalized}
    </span>
  )
}

function Json({ data }: { data: unknown }) {
  return (
    <pre className="max-h-72 min-w-0 overflow-auto whitespace-pre-wrap break-all rounded-md bg-background p-3 font-mono text-[11px]">
      {formatValue(data)}
    </pre>
  )
}

function CopyButton({ data, label }: { data: unknown; label: string }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(formatValue(data))
      toast.success('Copied')
    } catch {
      toast.error('Copy failed. Select the text and copy it manually.')
    }
  }
  return (
    <button
      type="button"
      className={button}
      aria-label={label}
      onClick={() => void copy()}
    >
      <Copy aria-hidden className="size-3" />
    </button>
  )
}

function LangfuseLink({ traceId }: { traceId: string }) {
  const project = process.env.NEXT_PUBLIC_LANGFUSE_PROJECT_URL
  if (!project) return null

  let url: URL
  try {
    url = new URL(project)
  } catch {
    return null
  }
  if (!['http:', 'https:'].includes(url.protocol)) return null
  url.pathname = `${url.pathname.replace(/\/$/, '')}/traces/${encodeURIComponent(traceId)}`
  url.search = ''
  url.hash = ''
  return (
    <a
      className={button}
      href={url.toString()}
      target="_blank"
      rel="noreferrer"
    >
      Langfuse <ExternalLink aria-hidden className="size-3" />
    </a>
  )
}

function linkedRun(summary: TraceDetail | null, dbId: string) {
  if (!summary?.run_id || !summary.session_id) return null

  const component = summary.workflow_id
    ? ['workflow', summary.workflow_id]
    : summary.team_id
      ? ['team', summary.team_id]
      : summary.agent_id
        ? ['agent', summary.agent_id]
        : null
  if (!component) return null

  return `/?${new URLSearchParams({
    view: 'runs',
    session_type: component[0],
    component_id: component[1],
    session_id: summary.session_id,
    run_id: summary.run_id,
    ...(dbId ? { db_id: dbId } : {})
  })}`
}

const DETAIL_TABS = [
  ['io', 'Input / Output'],
  ['metadata', 'Metadata'],
  ['raw', 'Raw JSON']
] as const

function SpanDetail({
  detail,
  active,
  summary,
  tab,
  setTab
}: {
  detail: TraceDetail | TraceNode
  active?: SpanRow
  summary: TraceDetail | null
  tab: DetailTab
  setTab: (tab: DetailTab) => void
}) {
  const node = active?.node
  const onTabKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = DETAIL_TABS.findIndex(([id]) => id === tab)
    const last = DETAIL_TABS.length - 1
    const destinations: Record<string, number | undefined> = {
      ArrowLeft: index <= 0 ? last : index - 1,
      ArrowRight: index === last ? 0 : index + 1,
      Home: 0,
      End: last
    }
    const next = destinations[event.key]
    if (next === undefined) return
    event.preventDefault()
    setTab(DETAIL_TABS[next][0])
    event.currentTarget.querySelectorAll('button')[next]?.focus()
  }

  if (!node)
    return (
      <section className={styles.spanDetail}>
        <p className="p-4 text-xs text-muted">No span details available.</p>
      </section>
    )

  return (
    <section className={styles.spanDetail} aria-label="Span details">
      <div className="px-3 pt-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h3 className="min-w-0 break-words text-sm font-semibold">
            {node.name}
          </h3>
          <Badge status={node.status} />
        </div>
        <p className="mt-1 text-xs text-muted">
          {node.type} · {node.duration || 'Duration unavailable'}
        </p>
        <div
          role="tablist"
          aria-label="Span detail tabs"
          onKeyDown={onTabKey}
          className="mt-2 flex flex-wrap gap-x-3 border-b border-border"
        >
          {DETAIL_TABS.map(([id, label]) => (
            <button
              key={id}
              id={`span-${id}-tab`}
              type="button"
              role="tab"
              aria-selected={tab === id}
              aria-controls="active-span-panel"
              tabIndex={tab === id ? 0 : -1}
              className="min-h-9 border-b-2 border-transparent text-xs font-semibold text-muted hover:text-brand aria-selected:border-brand aria-selected:text-brand"
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div
        role="tabpanel"
        id="active-span-panel"
        aria-labelledby={`span-${tab}-tab`}
        className="min-w-0 space-y-3 p-3"
      >
        {tab === 'io' && (
          <>
            {hasError(node) && (
              <div className="min-w-0 break-words rounded-md bg-destructive/10 p-3 text-xs text-destructive">
                <p className="font-semibold">Span error</p>
                <p className="mt-1 whitespace-pre-wrap font-mono">
                  {node.error || 'ERROR · error details not returned'}
                </p>
              </div>
            )}
            <div className={styles.ioPair}>
              {(
                [
                  ['Input', node.input],
                  ['Output', node.output]
                ] as const
              ).map(([label, data]) => (
                <div
                  key={label}
                  className="min-w-0 rounded-lg border border-border"
                >
                  <div className="flex min-h-10 items-center justify-between gap-2 border-b border-border px-3 text-xs font-semibold">
                    {label}
                    {data != null && data !== '' && (
                      <CopyButton label={`Copy ${label}`} data={data} />
                    )}
                  </div>
                  <Json data={data} />
                </div>
              ))}
            </div>
          </>
        )}
        {tab === 'metadata' && (
          <dl className="min-w-0 divide-y divide-border rounded-md border border-border font-mono text-[11px]">
            {Object.entries({
              'Span ID': node.id,
              Type: node.type,
              'Step type': node.step_type,
              'Run ID': summary?.run_id,
              'Session ID': summary?.session_id,
              'Agent ID': summary?.agent_id,
              'Team ID': summary?.team_id,
              'Workflow ID': summary?.workflow_id,
              Metadata: node.metadata,
              'Extra data': node.extra_data
            }).map(([key, value]) => (
              <div key={key} className={styles.metadataRow}>
                <dt className="font-semibold text-muted">{key}</dt>
                <dd className="min-w-0 whitespace-pre-wrap break-all">
                  {formatValue(value)}
                </dd>
              </div>
            ))}
          </dl>
        )}
        {tab === 'raw' && (
          <>
            <Json data={node} />
            <details>
              <summary className="cursor-pointer text-xs font-medium">
                Full trace JSON
              </summary>
              <Json data={detail} />
            </details>
          </>
        )}
      </div>
    </section>
  )
}

function SpanWorkbench({
  detail,
  traceId,
  focus,
  setFocus,
  dbId
}: {
  detail: TraceDetail | TraceNode
  traceId: string
  focus: boolean
  setFocus: (value: boolean) => void
  dbId: string
}) {
  const summary = isDetail(detail) ? detail : null
  const roots = useMemo(
    () => spanRows(isDetail(detail) ? detail.tree || [] : [detail]),
    [detail]
  )
  const all = useMemo(() => flatten(roots), [roots])
  const timing = useMemo(() => traceTiming(all), [all])
  const errors = all.filter((row) => hasError(row.node))
  const deepestError = errors.reduce<SpanRow | null>(
    (best, row) => (!best || row.depth >= best.depth ? row : best),
    null
  )
  const runUrl = linkedRun(summary, dbId)

  const [selected, setSelected] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [errorsOnly, setErrorsOnly] = useState(false)
  const [mode, setMode] = useState<'waterfall' | 'tree'>('waterfall')
  const [tab, setTab] = useState<DetailTab>('io')
  const rowButtons = useRef(new Map<string, HTMLButtonElement>())
  const pendingFocus = useRef<string | null>(null)
  const visible = flatten(roots, collapsed, errorsOnly)
  const active = visible.find((row) => row.node.id === selected) || visible[0]
  const waterfall = mode === 'waterfall' && timing.duration > 0

  useLayoutEffect(() => {
    const id = pendingFocus.current
    if (!id) return
    pendingFocus.current = null
    rowButtons.current.get(id)?.focus()
  }, [selected, collapsed])

  const moveSpan = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowUp', 'ArrowDown'].includes(event.key) || !visible.length) return
    const target = (event.target as HTMLElement).closest<HTMLButtonElement>(
      'button[data-span-select]'
    )
    if (!target) return

    event.preventDefault()
    const index = visible.findIndex(
      (row) => row.node.id === target.dataset.spanSelect
    )
    const nextIndex = Math.max(
      0,
      Math.min(visible.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1))
    )
    const nextId = visible[nextIndex].node.id
    setSelected(nextId)
    rowButtons.current.get(nextId)?.focus()
  }

  const toggleBranch = (id: string) => {
    const next = new Set(collapsed)
    if (next.has(id)) next.delete(id)
    else {
      next.add(id)
      if (active && !flatten(roots, next, errorsOnly).includes(active))
        setSelected(id)
    }
    setCollapsed(next)
  }

  const locateError = () => {
    if (!deepestError) return
    pendingFocus.current = deepestError.node.id
    setCollapsed(new Set())
    setSelected(deepestError.node.id)
    setTab('io')
  }

  return (
    <section
      className={card}
      data-focus={focus}
      aria-label="Trace details"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && focus) setFocus(false)
      }}
    >
      <header className="min-w-0 space-y-3 border-b border-border p-3 sm:p-4">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-brand">Native trace</span>
            <Badge status={detail.status} />
            <span className="min-w-0 break-all font-mono text-[10px] text-muted">
              {traceId}
            </span>
            <CopyButton label="Copy Trace ID" data={traceId} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {runUrl ? (
              <a className={button} href={runUrl}>
                Linked run →
              </a>
            ) : (
              <span className="text-xs text-muted">No linked run</span>
            )}
            <LangfuseLink traceId={traceId} />
            <button
              type="button"
              aria-pressed={focus}
              className={button}
              onClick={() => setFocus(!focus)}
            >
              {focus ? 'Exit focus' : 'Focus Trace'}
            </button>
          </div>
        </div>
        <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
          <h2 className="min-w-0 break-words text-base font-semibold">
            {detail.name}
          </h2>
          <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-muted">
            {detail.start_time && (
              <time dateTime={detail.start_time}>{detail.start_time}</time>
            )}
            <span>
              Duration{' '}
              <b className="text-primary">
                {detail.duration || 'Not returned'}
              </b>
            </span>
            <span>
              Spans <b className="text-primary">{all.length}</b>
            </span>
          </div>
        </div>
        {deepestError && (
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md bg-destructive/10 p-2 text-xs text-destructive">
            <span className="min-w-0 break-words">
              <b>{errors.length} failed spans</b> · {deepestError.node.name}
            </span>
            <button type="button" className={button} onClick={locateError}>
              Find failed span →
            </button>
          </div>
        )}
        {timing.leafTotal > 0 && (
          <div className={styles.breakdown} aria-label="Leaf duration">
            <div
              className="flex h-2 overflow-hidden rounded-full bg-accent"
              aria-hidden
            >
              {timing.breakdown.map(([name, ms]) => (
                <span
                  key={name}
                  style={{
                    width: `${(ms / timing.leafTotal) * 100}%`,
                    backgroundColor: typeTone(name)
                  }}
                />
              ))}
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-muted">
              <span>Leaf duration</span>
              {timing.breakdown.map(([name, ms]) => (
                <span key={name} className="inline-flex items-center gap-1">
                  <span
                    className="size-2 rounded-sm"
                    style={{ backgroundColor: typeTone(name) }}
                    aria-hidden
                  />
                  {name} {Math.round(ms)} ms
                </span>
              ))}
            </div>
          </div>
        )}
      </header>
      <div className={styles.detailBody} data-focus={focus}>
        <section
          className={styles.spanTree}
          aria-label="Span waterfall and hierarchy"
        >
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-border p-3">
            <div
              className="flex flex-wrap gap-1.5"
              role="group"
              aria-label="Span view"
            >
              <button
                type="button"
                className={button}
                aria-pressed={mode === 'waterfall'}
                onClick={() => setMode('waterfall')}
              >
                Waterfall
              </button>
              <button
                type="button"
                className={button}
                aria-pressed={mode === 'tree'}
                onClick={() => setMode('tree')}
              >
                Tree
              </button>
            </div>
            <label className="inline-flex items-center gap-1.5 text-xs">
              <input
                type="checkbox"
                checked={errorsOnly}
                onChange={(event) => setErrorsOnly(event.target.checked)}
              />
              Errors only
            </label>
          </div>
          {mode === 'waterfall' && !waterfall && (
            <p className="px-3 pt-2 text-xs text-muted">
              Missing timestamps. Showing the hierarchy and durations instead.
            </p>
          )}
          <div
            className={styles.rows}
            aria-label="Spans"
            onKeyDown={moveSpan}
          >
            {visible.length > 0 && (
              <div className={styles.ruler}>
                <span> spans · ↑↓ to navigate</span>
                {waterfall ? (
                  <span className={styles.ticks}>
                    <span>0</span>
                    <span>{durationLabel(timing.duration / 2)}</span>
                    <span>{durationLabel(timing.duration)}</span>
                  </span>
                ) : (
                  <span>Type</span>
                )}
                <span className="text-right">Duration</span>
              </div>
            )}
            {visible.map(({ node, depth, start, end, children }) => {
              const rowHasError = hasError(node)
              const expanded = !collapsed.has(node.id)
              const branch = errorsOnly
                ? children.some((child) => child.hasError)
                : children.length > 0
              const tone = rowHasError
                ? 'var(--span-error)'
                : typeTone(node.type || '')
              return (
                <div
                  key={node.id}
                  className={styles.spanRow}
                  data-selected={active?.node.id === node.id}
                  data-error={rowHasError}
                >
                  <div
                    className={styles.spanLabel}
                    style={{
                      paddingInlineStart: `${Math.min(depth, 8) * 10}px`
                    }}
                  >
                    {branch ? (
                      <button
                        type="button"
                        className="grid size-6 shrink-0 place-items-center rounded text-muted hover:bg-accent"
                        aria-expanded={expanded}
                        aria-label={`${expanded ? 'Collapse' : 'Expand'} ${node.name}`}
                        onClick={() => toggleBranch(node.id)}
                      >
                        {expanded ? (
                          <ChevronDown aria-hidden className="size-4" />
                        ) : (
                          <ChevronRight aria-hidden className="size-4" />
                        )}
                      </button>
                    ) : (
                      <span className="size-6 shrink-0" aria-hidden />
                    )}
                    <span
                      className={styles.spanDot}
                      style={{ backgroundColor: tone }}
                      aria-hidden
                    >
                      {(node.type || 'SP').slice(0, 2).toUpperCase()}
                    </span>
                    <button
                      type="button"
                      className="min-h-8 min-w-0 truncate rounded text-left text-xs font-medium"
                      title={node.name}
                      data-span-select={node.id}
                      aria-pressed={active?.node.id === node.id}
                      onClick={() => setSelected(node.id)}
                      ref={(button) => {
                        if (button) rowButtons.current.set(node.id, button)
                        else rowButtons.current.delete(node.id)
                      }}
                    >
                      {node.name}
                      {rowHasError && <span className="sr-only"> · ERROR</span>}
                    </button>
                  </div>
                  {waterfall ? (
                    start !== null && end !== null ? (
                      <span
                        className={styles.track}
                        title={`Start +${durationLabel(start - timing.first)} · Duration ${durationLabel(end - start)}`}
                      >
                        <span
                          style={{
                            left: `${((start - timing.first) / timing.duration) * 100}%`,
                            width: `${((end - start) / timing.duration) * 100}%`,
                            backgroundColor: tone
                          }}
                        />
                      </span>
                    ) : (
                      <span className="text-[10px] text-muted">
                        Timestamp unavailable
                      </span>
                    )
                  ) : (
                    <span className="truncate text-[10px] text-muted">
                      {node.type || 'Not returned'}
                    </span>
                  )}
                  <span className="text-right font-mono text-[10px] text-muted">
                    {node.duration || '—'}
                  </span>
                </div>
              )
            })}
            {visible.length === 0 && (
              <p className="p-3 text-xs text-muted">No matching spans.</p>
            )}
          </div>
        </section>
        <SpanDetail
          detail={detail}
          active={active}
          summary={summary}
          tab={tab}
          setTab={setTab}
        />
      </div>
    </section>
  )
}

export default function TraceWorkbench(p: Props) {
  const caps = useCapabilities()
  const canReadDetail = caps.allowed('traceDetail')
  const canReadStats = caps.allowed('traceStats')
  const [search, setSearch] = useState('')
  const [focusRequested, setFocus] = useState(false)
  const focus = canReadDetail && focusRequested && Boolean(p.selectedTraceId && p.detail)
  const query = search.trim().toLowerCase()
  const allTraces = p.page?.data || []
  const traces = allTraces.filter((trace) =>
    [trace.name, trace.trace_id, trace.run_id, trace.session_id].some((value) =>
      value?.toLowerCase().includes(query)
    )
  )
  const currentPage = p.page?.meta.page || 1
  const pages = Math.max(1, p.page?.meta.total_pages || 1)
  const errors = p.page
    ? allTraces.filter(
        (trace) =>
          normalizedStatus(trace.status) === 'ERROR' || trace.error_count > 0
      ).length
    : '—'
  const durations = traces.map((trace) => {
    const start = time(trace.start_time)
    const end = time(trace.end_time)
    return start !== null && end !== null && end > start ? end - start : 0
  })
  const maxDuration = Math.max(0, ...durations)
  const filters = (
    [
      ['run', p.appliedRun],
      ['session', p.appliedSession],
      ['status', p.appliedStatus]
    ] as const
  ).filter(([, value]) => value)

  useEffect(() => {
    if (!p.selectedTraceId) setFocus(false)
  }, [p.selectedTraceId])

  return (
    <div className="min-w-0 space-y-3">
      <form
        className={`${card} ${styles.filters} p-3`}
        onSubmit={(event) => {
          event.preventDefault()
          p.onApplyFilters()
        }}
      >
        <select
          aria-label="Status"
          className={input}
          value={p.statusFilter}
          onChange={(event) => p.onStatusFilterChange(event.target.value)}
        >
          <option value="">All statuses</option>
          <option>OK</option>
          <option>ERROR</option>
          <option>UNSET</option>
        </select>
        <input
          aria-label="Run ID"
          className={input}
          placeholder="Exact run ID"
          value={p.runFilter}
          onChange={(event) => p.onRunFilterChange(event.target.value)}
        />
        <input
          aria-label="Session ID"
          className={input}
          placeholder="Exact session ID"
          value={p.sessionFilter}
          onChange={(event) => p.onSessionFilterChange(event.target.value)}
        />
        <input
          aria-label="Search trace"
          className={input}
          placeholder="Search this page by name or trace ID"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <div className="flex items-center gap-1.5">
          <button className={button}>Filter</button>
          <button
            type="button"
            className={button}
            onClick={() => {
              setSearch('')
              p.onClearFilters()
            }}
          >
            Clear
          </button>
        </div>
      </form>
      <div
        className={`${card} flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2 text-xs`}
      >
        <span>
          Native traces <b>{p.page?.meta.total_count ?? '—'}</b>
        </span>
        <span>
          Errors on page <b>{errors}</b>
        </span>
        {canReadStats && <span>
          Sessions <b>{p.sessionStats?.meta.total_count ?? '—'}</b>
        </span>}
        {!canReadStats && caps.visible('traceStats') && <span>{caps.reason('traceStats')}</span>}
        {canReadStats && p.statsError && (
          isRbac403Message(p.statsError) ? (
            <span role="status" className="min-w-0 break-words text-amber-800">
              Session statistics require trace.read
            </span>
          ) : (
            <span role="status" className="min-w-0 break-words text-destructive">
              Session statistics failed · {p.statsError}{' '}
              <button
                type="button"
                className="underline"
                onClick={p.onRetryStats}
              >
                Retry session stats
              </button>
            </span>
          )
        )}
        {filters.map(([key, value]) => (
          <button
            key={key}
            type="button"
            className="min-w-0 max-w-full break-all rounded-full bg-accent px-2 py-1"
            onClick={() => p.onRemoveFilter(key)}
          >
            {key}: {value} ×
          </button>
        ))}
        {query && (
          <button
            type="button"
            className="min-w-0 max-w-full break-all rounded-full bg-accent px-2 py-1"
            onClick={() => setSearch('')}
          >
            search: {search.trim()} ×
          </button>
        )}
        <span className="text-muted">
          Native GET /traces and external Langfuse OTel data are labeled separately
        </span>
      </div>
      {p.appliedSession &&
        !p.appliedRun &&
        !p.selectedTraceId &&
        (p.page?.meta.total_count ?? allTraces.length) > 1 && (
          <p className="rounded-md bg-accent p-3 text-xs">
            Select a trace for this session. Run links are never inferred.
          </p>
        )}
      {!canReadDetail && (p.selectedTraceId || caps.visible('traceDetail')) && <SourceUnavailable source="traceDetail" />}
      <div className={styles.workbench} data-focus={focus || !canReadDetail}>
        {!focus && (
          <section className={card} aria-label="Native traces">
            <div className="flex items-center justify-between gap-2 border-b border-border p-3">
              <h2 className="text-sm font-semibold">Native traces</h2>
              <button type="button" className={button} onClick={p.onRetry}>
                Refresh
              </button>
            </div>
            {p.loading ? (
              <p role="status" className="p-4 text-xs text-muted">
                Loading…
              </p>
            ) : p.error ? (
              isRbac403Message(p.error) ? (
                <div
                  role="status"
                  className="m-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900"
                >
                  Ask a platform administrator to grant trace.read for this connection under Control Plane → Accounts & Permissions.
                </div>
              ) : (
                <div
                  role="alert"
                  className="break-words p-3 text-xs text-destructive"
                >
                  {p.error}{' '}
                  <button type="button" className={button} onClick={p.onRetry}>
                    Retry
                  </button>
                </div>
              )
            ) : traces.length ? (
              <ul className="min-w-0 divide-y divide-border">
                {traces.map((trace, index) => {
                  const start = time(trace.start_time)
                  return (
                    <li key={trace.trace_id} className="min-w-0">
                      <button
                        type="button"
                        className={styles.traceItem}
                        disabled={!canReadDetail}
                        aria-pressed={p.selectedTraceId === trace.trace_id}
                        onClick={() => p.onSelectTrace(trace.trace_id)}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <span
                            title={trace.name}
                            className="min-w-0 flex-1 truncate text-xs font-semibold"
                          >
                            {trace.name}
                          </span>
                          <span className="shrink-0 font-mono text-[10px] text-muted">
                            {trace.duration || '—'}
                          </span>
                          <Badge status={trace.status} />
                        </span>
                        <span
                          className="block truncate font-mono text-[10px] text-muted"
                          title={trace.trace_id}
                        >
                          {trace.trace_id}
                        </span>
                        {durations[index] > 0 && (
                          <span className={styles.miniTrack} aria-hidden>
                            <span
                              style={{
                                width: `${(durations[index] / maxDuration) * 100}%`,
                                backgroundColor:
                                  normalizedStatus(trace.status) === 'ERROR'
                                    ? 'var(--span-error)'
                                    : 'var(--span-tool)'
                              }}
                            />
                          </span>
                        )}
                        <span className="flex min-w-0 justify-between gap-2 font-mono text-[10px] text-muted">
                          <span
                            className="min-w-0 truncate"
                            title={trace.run_id || undefined}
                          >
                            {trace.run_id || 'No linked run'}
                          </span>
                          {start !== null && (
                            <time
                              dateTime={trace.start_time}
                              className="shrink-0"
                            >
                              {new Date(start).toISOString().slice(11, 19)} UTC
                            </time>
                          )}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            ) : (
              <p className="p-4 text-xs text-muted">
                {p.appliedRun && p.page?.meta.total_count === 0
                  ? 'No native traces for this run (HTTP 200, 0 results).'
                  : p.page?.meta.total_count === 0 && filters.length === 0
                    ? 'No native traces in this database (HTTP 200, 0 results).'
                    : 'No matching traces.'}
              </p>
            )}
            {pages > 1 && (
              <div className="flex items-center justify-between border-t border-border p-3 text-[10px]">
                <button
                  type="button"
                  className={button}
                  disabled={p.loading || currentPage <= 1}
                  onClick={() => p.onPageChange(currentPage - 1)}
                >
                  Previous
                </button>
                <span>
                  {currentPage} / {pages}
                </span>
                <button
                  type="button"
                  className={button}
                  disabled={p.loading || currentPage >= pages}
                  onClick={() => p.onPageChange(currentPage + 1)}
                >
                  Next
                </button>
              </div>
            )}
          </section>
        )}
        {canReadDetail && <div className="min-w-0">
          {p.detailLoading ? (
            <p role="status" className={`${card} p-6 text-sm text-muted`}>
              Loading trace details…
            </p>
          ) : p.detailError ? (
            <div
              className={`${card} break-words p-4 text-xs text-destructive`}
              role="alert"
            >
              {p.detailError}{' '}
              <button
                type="button"
                className={button}
                onClick={p.onRetryDetail}
              >
                Retry
              </button>
            </div>
          ) : p.detail ? (
            <SpanWorkbench
              key={p.selectedTraceId}
              detail={p.detail}
              traceId={p.selectedTraceId}
              focus={focus}
              setFocus={setFocus}
              dbId={p.dbId}
            />
          ) : (
            <p className={`${card} p-8 text-center text-sm text-muted`}>
              Select a trace to see details.
            </p>
          )}
        </div>}
      </div>
    </div>
  )
}
