'use client'

import { useEffect, useMemo, useState } from 'react'
import { useQueryState } from 'nuqs'
import { getOSMetricsAPI, OSMetricsHttpError } from '@/api/os'
import { Button } from '@/components/ui/button'
import { useStore } from '@/store'
import { useCapabilities } from '@/hooks/useCapabilities'
import type { DayAggregatedMetrics, MetricsResponse } from '@/types/os'
import { count, dailyRuns, dailySessions, duration, getFailureRateMetric, numeric, records, runColors, tokenColors } from './metricsData'
import MetricsTrends from './MetricsTrends'
import styles from './metrics.module.css'

const names = ['runs', 'sessions', 'tokens', 'models', 'latency', 'users'] as const
const palette = [...runColors, '#3b82f6', '#b22e35']
const latencyFields = [
  { label: 'Average', key: 'avg_duration_ms', color: '#3b82f6' },
  { label: 'P50', key: 'median_duration_ms', color: '#0f766e' },
  { label: 'P95', key: 'p95_duration_ms', color: '#b8731e' },
  { label: 'Max', key: 'max_duration_ms', color: '#b22e35' }
] as const
const ttftFields = [
  { label: 'Avg TTFT', key: 'avg_time_to_first_token_ms' },
  { label: 'P95 TTFT', key: 'p95_time_to_first_token_ms' },
  { label: 'Avg Model Call', key: 'avg_model_call_ms' }
] as const
const DAY_MS = 86_400_000

type Name = (typeof names)[number]
type Operation = {
  loading: boolean
  status: number | null
  error: string | null
  result: Record<string, unknown> | null
}
const pending: Operation = { loading: true, status: null, error: null, result: null }

function useOperational(name: Name, dbId: string | null, start: string, end: string, refreshKey: number) {
  const enabled = useCapabilities().allowed('osMetrics')
  const { selectedEndpoint, authVersion, authToken } = useStore()
  const [retry, setRetry] = useState(0)
  const scope = JSON.stringify([selectedEndpoint, authVersion, dbId, start, end, refreshKey, retry])
  const [state, setState] = useState({ scope: '', ...pending })
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    setState({ scope, ...pending })
    getOSMetricsAPI(selectedEndpoint, name, { dbId: dbId || undefined, startingDate: start, endingDate: end }, authToken, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setState({ scope, loading: false, status: 200, error: null, result })
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return
        setState({
          scope,
          loading: false,
          status: reason instanceof OSMetricsHttpError ? reason.status : null,
          error: reason instanceof Error ? reason.message : 'Request failed',
          result: null
        })
      })
    return () => controller.abort()
  }, [selectedEndpoint, authToken, name, dbId, start, end, scope, enabled])

  return { ...(state.scope === scope ? state : pending), retry: () => setRetry((value) => value + 1) }
}

function Microbar({ values, total, colors }: { values: number[]; total: number; colors: string[] }) {
  return (
    <div className={styles.microbar} aria-hidden="true">
      {values.map((value, index) => (
        <span key={colors[index]} style={{ width: `${total ? Math.min(100, value / total * 100) : 0}%`, background: colors[index] }} />
      ))}
    </div>
  )
}

function Delta({ value }: { value: unknown }) {
  const change = numeric(value)
  if (change === null) return null
  return <span className={styles.badge} title="Change from previous operational period">{change > 0 ? '+' : ''}{count(change)}%</span>
}

function ModelsCard({ operation }: { operation: Operation }) {
  const modelRows = records(operation.result?.models)
    .sort((left, right) => (numeric(right.runs_count) ?? -1) - (numeric(left.runs_count) ?? -1))
  const total = numeric(operation.result?.total_model_runs)
  const windowDays = numeric(operation.result?.window_days)
  const shares = modelRows.map((row) => Math.max(0, Math.min(100, numeric(row.runs_share) ?? 0)))
  let position = 0
  const segments = shares.flatMap((share, index) => {
    const next = Math.min(100, position + share)
    if (next === position) return []
    const segment = `${palette[index % palette.length]} ${position}% ${next}%`
    position = next
    return [segment]
  })
  if (position < 100) segments.push(`#e4ebf0 ${position}% 100%`)
  return (
    <section className={styles.card}>
      <header>
        <div><h2>Model usage</h2><small>GET /os/metrics/models</small></div>
        {windowDays !== null && <span className={styles.badge}>{count(windowDays)} UTC days</span>}
      </header>
      {operation.loading && <p role="status" className={styles.empty}>Loading model usage…</p>}
      {operation.error && <p className={styles.error}>{operationError(operation)}</p>}
      {operation.result && (
        <>
          <div className={styles.donut} style={{ background: total === 0 ? '#e4ebf0' : `conic-gradient(${segments.join(', ')})` }}>
            <div><strong>{count(total)}</strong><small>model runs</small></div>
          </div>
          {total === 0 ? <p className={styles.empty}>0 model runs. Model shares have no denominator.</p>
            : modelRows.length === 0 ? <p className={styles.empty}>No model breakdown returned.</p>
            : modelRows.map((row, index) => (
              <div className={styles.model} key={`${String(row.model_id)}-${String(row.model_provider)}-${index}`}>
                <div>
                  <b>{String(row.model_id || 'Unknown model')} <small>· {String(row.model_provider || 'Provider not returned')}</small></b>
                  <span>{count(row.runs_count)} · {numeric(row.runs_share) === null ? 'Share not returned' : `${count(row.runs_share)}%`}</span>
                </div>
                <i aria-hidden="true"><span style={{ width: `${shares[index]}%`, background: palette[index % palette.length] }} /></i>
              </div>
            ))}
        </>
      )}
    </section>
  )
}

const operationError = (operation: Operation) => [operation.status !== null && `HTTP ${operation.status}`, operation.error].filter(Boolean).join(' · ')

function LatencyCard({ operation, onRetry }: { operation: Operation; onRetry: () => void }) {
  const max = Math.max(1, ...latencyFields.map(({ key }) => numeric(operation.result?.[key]) ?? 0))
  const measured = numeric(operation.result?.runs_count)
  return (
    <section className={styles.card}>
      <header>
        <div><h2>Run latency and time to first token</h2><small>GET /os/metrics/latency</small></div>
        {measured !== null && <span className={styles.badge}>{count(measured)} measured runs</span>}
        <Button size="sm" variant="outline" onClick={onRetry} aria-disabled={operation.loading}>Retry latency</Button>
      </header>
      {operation.loading && <p role="status" className={styles.empty}>Loading latency…</p>}
      {operation.error && <p role="status" className={styles.error}>{operationError(operation)}</p>}
      {measured === 0 && <p className={styles.empty}>No measured runs in this range. Latency is unavailable.</p>}
      {operation.result && measured !== 0 && (
        <>
          {latencyFields.map(({ key, label, color }) => {
            const value = numeric(operation.result?.[key])
            return (
              <div className={styles.latency} key={key}>
                <span>{label}</span>
                <i aria-hidden="true"><span style={{ width: `${Math.max(0, value ?? 0) / max * 100}%`, background: color }} /></i>
                <b>{duration(value)}</b>
              </div>
            )
          })}
          <div className={styles.ttft}>
            {ttftFields.map(({ key, label }) => (
              <div key={key}><small>{label}</small><b>{duration(operation.result?.[key])}</b></div>
            ))}
          </div>
        </>
      )}
    </section>
  )
}

function operationalSummary(name: Name, operation: Operation) {
  if (operation.loading) return 'Loading…'
  if (name === 'users' && operation.status === 503) return 'HTTP 503 · User metrics unavailable. Check the user directory configuration.'
  if (operation.error) return operationError(operation)
  const result = operation.result
  if (!result) return 'No response'
  const summaries = {
    runs: `${count(result.total_runs)} runs · failure ${getFailureRateMetric(result).failure}`,
    sessions: `${count(result.total_sessions)} sessions`,
    tokens: `${count(result.total_tokens)} tokens`,
    models: `${count(result.total_model_runs)} runs`,
    latency: numeric(result.runs_count) === 0 ? '0 measured runs · latency unavailable' : `P50 ${duration(result.median_duration_ms)} · P95 ${duration(result.p95_duration_ms)}`,
    users: 'Aggregates available'
  }
  return `HTTP ${operation.status} · ${summaries[name]}`
}

type Props = {
  result: MetricsResponse | null
  loading: boolean
  error: string | null
  rangeError: string | null
  startDate: string
  endDate: string
  appliedStartDate: string
  appliedEndDate: string
  tableInput: string
  tableName: string
  dbId: string | null
  refreshKey: number
  onStartDateChange: (value: string) => void
  onEndDateChange: (value: string) => void
  onTableInputChange: (value: string) => void
  onApplyRange: (start?: string, end?: string) => void
  onRetry: () => void
}

export default function MetricsDashboard(props: Props) {
  const caps = useCapabilities()
  const { dbId, refreshKey, appliedStartDate: start, appliedEndDate: end } = props
  const { selectedEndpoint, authVersion } = useStore()
  const [, setObserveView] = useQueryState('observability_view')
  const runs = useOperational('runs', dbId, start, end, refreshKey)
  const sessions = useOperational('sessions', dbId, start, end, refreshKey)
  const tokens = useOperational('tokens', dbId, start, end, refreshKey)
  const models = useOperational('models', dbId, start, end, refreshKey)
  const latency = useOperational('latency', dbId, start, end, refreshKey)
  const users = useOperational('users', dbId, start, end, refreshKey)
  const operations = { runs, sessions, tokens, models, latency, users }
  const rows = useMemo(() => [...(props.result?.metrics ?? [])].sort((a, b) => a.date.localeCompare(b.date)), [props.result])
  const source = JSON.stringify([selectedEndpoint, authVersion, dbId, start, end, props.tableName])
  const [selection, setSelection] = useState<{ source: string; date: string }>()
  const selected = selection?.source === source ? selection.date : null
  const selectDay = (date: string) => setSelection({ source, date })
  const totalRuns = rows.reduce((sum, row) => sum + dailyRuns(row), 0)
  const totalSessions = rows.reduce((sum, row) => sum + dailySessions(row), 0)
  const runBreakdown = [
    rows.reduce((sum, row) => sum + row.agent_runs_count, 0),
    rows.reduce((sum, row) => sum + row.team_runs_count, 0),
    rows.reduce((sum, row) => sum + row.workflow_runs_count, 0)
  ]
  const tokenTotalsComplete = rows.length > 0 && rows.every((row) => numeric(row.token_metrics?.total_tokens) !== null)
  const tokenPartsComplete = tokenTotalsComplete && rows.every((row) => numeric(row.token_metrics?.input_tokens) !== null && numeric(row.token_metrics?.output_tokens) !== null)
  const totalTokens = tokenTotalsComplete ? rows.reduce((sum, row) => sum + (row.token_metrics?.total_tokens ?? 0), 0) : null
  const inputTotal = tokenPartsComplete ? rows.reduce((sum, row) => sum + (row.token_metrics?.input_tokens ?? 0), 0) : null
  const outputTotal = tokenPartsComplete ? rows.reduce((sum, row) => sum + (row.token_metrics?.output_tokens ?? 0), 0) : null
  const rate = getFailureRateMetric(runs.result)
  const rangeDays = (Date.parse(props.endDate) - Date.parse(props.startDate)) / DAY_MS + 1
  const unavailableDaily = props.loading ? 'Loading…' : props.error ? 'Unavailable' : 'No data'

  function quick(days: number) {
    const nextEnd = props.endDate || end
    const ending = Date.parse(nextEnd)
    if (Number.isFinite(ending)) props.onApplyRange(new Date(ending - (days - 1) * DAY_MS).toISOString().slice(0, 10), nextEnd)
  }

  return (
    <div className={styles.dashboard}>
      <form className={styles.filters} onSubmit={(event) => { event.preventDefault(); props.onApplyRange() }}>
        <div className={styles.quick} role="group" aria-label="Quick date ranges">
          {[7, 3, 1].map((days) => (
            <button key={days} type="button" aria-pressed={rangeDays === days} onClick={() => quick(days)}>{days}D</button>
          ))}
        </div>
        <label>From (UTC)<input type="date" value={props.startDate} onChange={(event) => props.onStartDateChange(event.target.value)} /></label>
        <label>To (UTC)<input type="date" value={props.endDate} onChange={(event) => props.onEndDateChange(event.target.value)} /></label>
        <label>Table (optional)<input value={props.tableInput} placeholder="AgentOS default" onChange={(event) => props.onTableInputChange(event.target.value)} /></label>
        <Button type="submit" variant="outline" size="sm">Load metrics</Button>
        <span className={styles.badge}>Cost: API not provided (no estimate)</span>
        {props.rangeError && <p role="alert" className={styles.rangeError}>{props.rangeError}</p>}
      </form>

      {props.loading && <p role="status" className={styles.empty}>Loading daily metrics…</p>}
      {props.error && (
        <div role="status" className={styles.card}>
          <p className={styles.error}>{props.error}</p>
          <Button variant="outline" size="sm" onClick={props.onRetry}>Retry daily metrics</Button>
        </div>
      )}
      {!tokenTotalsComplete && rows.length > 0 && (
        <div className={styles.warning}><strong>Some days omit total_tokens.</strong> Token usage is incomplete. See the missing days in the daily records.</div>
      )}

      <div className={styles.kpis}>
        <article className={`${styles.card} ${styles.primaryKpi}`}>
          <div className={styles.kpiHeading}><span>Runs</span>{!props.tableName && <Delta value={runs.result?.change_percent} />}</div>
          <strong>{rows.length ? count(totalRuns) : unavailableDaily}</strong>
          <Microbar values={runBreakdown} total={totalRuns} colors={runColors} />
          {rows.length > 0 && <p>Agent {count(runBreakdown[0])} · Team {count(runBreakdown[1])} · Workflow {count(runBreakdown[2])}</p>}
          {!props.tableName && <p>Previous operational runs {count(runs.result?.previous_total_runs)}</p>}
        </article>
        <article className={`${styles.card} ${rate.highFailure ? styles.alertKpi : ''}`}>
          <div className={styles.kpiHeading}><span>Success rate</span></div>
          <div className={styles.kpiValue}>
            <strong>{runs.loading ? 'Loading…' : rate.success}</strong>
            {!runs.loading && <span className={styles.badge}>Derived failure {rate.failure}</span>}
          </div>
          {!runs.loading && <p>{rate.detail}</p>}
        </article>
        <article className={styles.card}>
          <div className={styles.kpiHeading}><span>Sessions</span>{!props.tableName && <Delta value={sessions.result?.change_percent} />}</div>
          <strong>{rows.length ? count(totalSessions) : unavailableDaily}</strong>
          <p>Across component types{!props.tableName && ` · Previous operational ${count(sessions.result?.previous_total_sessions)}`}</p>
        </article>
        <article className={`${styles.card} ${rows.length > 0 && !tokenTotalsComplete ? styles.warningKpi : ''}`}>
          <div className={styles.kpiHeading}><span>Tokens</span>{tokenTotalsComplete && !props.tableName && <Delta value={tokens.result?.change_percent} />}</div>
          <strong>{rows.length === 0 ? unavailableDaily : tokenTotalsComplete ? count(totalTokens) : 'Incomplete'}</strong>
          {totalTokens === 0 ? <p>API reported 0 tokens.</p>
            : inputTotal !== null && outputTotal !== null && totalTokens !== null ? (
              <>
                <Microbar values={[inputTotal, outputTotal]} total={totalTokens} colors={tokenColors} />
                <p>Input {count(inputTotal)} · Output {count(outputTotal)}</p>
              </>
            ) : tokenTotalsComplete && <p>Input or output tokens are missing.</p>}
          {tokenTotalsComplete && !props.tableName && <p>Previous operational tokens {count(tokens.result?.previous_total_tokens)}</p>}
        </article>
      </div>

      <div className={styles.grid}>
        <MetricsTrends
          rows={rows}
          latency={latency.result}
          latencyLoading={latency.loading}
          latencyError={latency.error}
          selected={selected}
          onSelect={selectDay}
          onTraces={caps.allowed('traces') ? () => void setObserveView('traces', { history: 'push' }) : undefined}
        />
        <ModelsCard operation={models} />
      </div>
      <div className={styles.grid}>
        <LatencyCard operation={latency} onRetry={() => { if (!latency.loading) latency.retry() }} />
        <section className={styles.card}>
          <header>
            <div><h2>Operational endpoints</h2><small>Independent source status and retry</small></div>
            {props.tableName && <span className={styles.badge}>Database-wide</span>}
          </header>
          {names.map((name) => {
            const operation = operations[name]
            const needsDirectory = name === 'users' && operation.status === 503
            return (
              <div className={styles.endpoint} key={name}>
                <div>
                  <b>/os/metrics/{name}</b>
                  <small role="status" className={needsDirectory ? styles.endpointWarning : operation.error ? styles.error : ''}>
                    {operationalSummary(name, operation)}
                  </small>
                </div>
                <Button size="sm" variant="outline" aria-disabled={operation.loading} onClick={() => { if (!operation.loading) operation.retry() }} aria-label={`Retry ${name} metrics`}>Retry</Button>
              </div>
            )
          })}
        </section>
      </div>
      {props.result && <DailyRecords rows={rows} selected={selected} onSelect={selectDay} start={start} end={end} table={props.tableName} />}
    </div>
  )
}

function DailyRecords({
  rows, selected, onSelect, start, end, table
}: {
  rows: DayAggregatedMetrics[]
  selected: string | null
  onSelect: (date: string) => void
  start: string
  end: string
  table: string
}) {
  const columns = ['Date', 'Agent', 'Team', 'Workflow', 'Runs', 'Sessions', 'Input tokens', 'Output tokens', 'Total tokens']
  const selectedDate = selected ?? rows.at(-1)?.date
  return (
    <details className={styles.card}>
      <summary className={styles.summary}>Daily records · {rows.length} UTC days · {start} to {end} · {table || 'default table'}</summary>
      {rows.length ? (
        <div className={styles.table} role="region" aria-label="Daily metrics records" tabIndex={0}>
          <table>
            <thead><tr>{columns.map((label) => <th scope="col" key={label}>{label}</th>)}</tr></thead>
            <tbody>
              {rows.map((row) => (
                <tr key={`${row.date}-${row.id || ''}`} data-selected={row.date === selectedDate || undefined}>
                  <th scope="row"><button type="button" aria-pressed={row.date === selectedDate} onClick={() => onSelect(row.date)}>{row.date}</button></th>
                  <td>{count(row.agent_runs_count)}</td><td>{count(row.team_runs_count)}</td><td>{count(row.workflow_runs_count)}</td>
                  <td>{count(dailyRuns(row))}</td><td>{count(dailySessions(row))}</td>
                  <td>{count(row.token_metrics?.input_tokens)}</td><td>{count(row.token_metrics?.output_tokens)}</td>
                  <td className={numeric(row.token_metrics?.total_tokens) === null ? styles.endpointWarning : undefined}>{count(row.token_metrics?.total_tokens)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className={styles.empty}>No daily records to display.</p>}
    </details>
  )
}
