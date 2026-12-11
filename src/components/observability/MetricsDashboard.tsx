'use client'

import { useEffect, useMemo, useState } from 'react'
import { useQueryState } from 'nuqs'
import { getOSMetricsAPI } from '@/api/os'
import { Button } from '@/components/ui/button'
import { useStore } from '@/store'
import type { DayAggregatedMetrics, MetricsResponse } from '@/types/os'
import styles from './metrics.module.css'

const names = ['runs', 'sessions', 'tokens', 'models', 'latency', 'users'] as const
type Name = (typeof names)[number]
type State = { scope: string; loading: boolean; error: string | null; result: Record<string, unknown> | null }
const number = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null
const fmt = (value: unknown) => number(value)?.toLocaleString() ?? 'Not returned'
const percent = (value: unknown) => number(value) === null ? 'Not returned' : `${fmt(value)}%`
const duration = (value: unknown) => number(value) === null ? 'Not returned' : `${(number(value)! / 1000).toFixed(2)} s`
const rowRuns = (row: DayAggregatedMetrics) => row.agent_runs_count + row.team_runs_count + row.workflow_runs_count
const rowSessions = (row: DayAggregatedMetrics) => row.agent_sessions_count + row.team_sessions_count + row.workflow_sessions_count
const records = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []

function useOperational(name: Name, active: boolean, dbId: string | null, start: string, end: string) {
  const { selectedEndpoint, authToken } = useStore()
  const [retry, setRetry] = useState(0)
  const scope = JSON.stringify([selectedEndpoint, authToken, name, dbId, start, end])
  const [state, setState] = useState<State>({ scope: '', loading: true, error: null, result: null })
  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    setState({ scope, loading: true, error: null, result: null })
    getOSMetricsAPI(selectedEndpoint, name, { dbId: dbId || undefined, startingDate: start, endingDate: end }, authToken, controller.signal)
      .then((result) => { if (!controller.signal.aborted) setState({ scope, loading: false, error: null, result }) })
      .catch((reason: unknown) => { if (!controller.signal.aborted) setState({ scope, loading: false, error: reason instanceof Error ? reason.message : 'Request failed', result: null }) })
    return () => controller.abort()
  }, [selectedEndpoint, authToken, name, active, dbId, start, end, retry, scope])
  const visible = state.scope === scope ? state : { scope, loading: true, error: null, result: null }
  return { ...visible, retry: () => setRetry((n) => n + 1) }
}

type Props = {
  result: MetricsResponse | null; loading: boolean; error: string | null; rangeError: string | null
  startDate: string; endDate: string; appliedStartDate: string; appliedEndDate: string
  tableInput: string; tableName: string; dbId: string | null; active: boolean
  onStartDateChange: (value: string) => void; onEndDateChange: (value: string) => void
  onTableInputChange: (value: string) => void; onApplyRange: () => void; onRetry: () => void
}

export default function MetricsDashboard(props: Props) {
  const { active, dbId, appliedStartDate: start, appliedEndDate: end } = props
  const [, setObserveView] = useQueryState('observability_view')
  const [, setMetricsStart] = useQueryState('metrics_start')
  const [, setMetricsEnd] = useQueryState('metrics_end')
  const runs = useOperational('runs', active, dbId, start, end)
  const sessions = useOperational('sessions', active, dbId, start, end)
  const tokens = useOperational('tokens', active, dbId, start, end)
  const models = useOperational('models', active, dbId, start, end)
  const latency = useOperational('latency', active, dbId, start, end)
  const users = useOperational('users', active, dbId, start, end)
  const operations = { runs, sessions, tokens, models, latency, users }
  const rows = useMemo(() => [...(props.result?.metrics || [])].sort((a, b) => a.date.localeCompare(b.date)), [props.result])
  const [chart, setChart] = useState<'runs' | 'tokens' | 'latency'>('runs')
  const [selected, setSelected] = useState<string | null>(null)
  const day = rows.find((row) => row.date === selected) || rows[rows.length - 1]
  const totalRuns = rows.reduce((sum, row) => sum + rowRuns(row), 0)
  const totalSessions = rows.reduce((sum, row) => sum + rowSessions(row), 0)
  const agentTotal = rows.reduce((sum, row) => sum + row.agent_runs_count, 0)
  const teamTotal = rows.reduce((sum, row) => sum + row.team_runs_count, 0)
  const workflowTotal = rows.reduce((sum, row) => sum + row.workflow_runs_count, 0)
  const tokenPartsComplete = rows.length > 0 && rows.every((row) => number(row.token_metrics?.input_tokens) !== null && number(row.token_metrics?.output_tokens) !== null)
  const inputTotal = rows.reduce((sum, row) => sum + (number(row.token_metrics?.input_tokens) || 0), 0)
  const outputTotal = rows.reduce((sum, row) => sum + (number(row.token_metrics?.output_tokens) || 0), 0)
  const complete = rows.length > 0 && rows.every((row) => number(row.token_metrics?.total_tokens) !== null)
  const totalTokens = rows.reduce((sum, row) => sum + (number(row.token_metrics?.total_tokens) || 0), 0)
  const success = number(runs.result?.success_rate)
  const measuredRuns = number(runs.result?.total_runs)
  const validRate = measuredRuns !== null && measuredRuns > 0 && success !== null && success >= 0 && success <= 100
  const failure = measuredRuns === 0 ? 'N/A' : validRate ? `${(100 - success!).toFixed(1)}%` : 'Not available'
  const modelRows = records(models.result?.models)
  const colors = ['#0f766e', '#6d4ec2', '#b8731e', '#3b82f6', '#b22e35']
  let position = 0
  const gradient = modelRows.map((row, index) => { const share = Math.max(0, Math.min(100 - position, number(row.runs_share) || 0)); const segment = `${colors[index % colors.length]} ${position}% ${position + share}%`; position += share; return segment }).join(', ')
  const dailyLatency = records(latency.result?.metrics).filter((item) => number(item.runs_count) !== 0)
  const latByDate = new Map(dailyLatency.map((item) => [item.date, item]))
  const values = rows.map((row) => chart === 'runs' ? rowRuns(row) : chart === 'tokens' ? number(row.token_metrics?.total_tokens) : number(latByDate.get(row.date)?.p95_duration_ms))
  const hasLatency = rows.some((row) => number(latByDate.get(row.date)?.median_duration_ms) !== null || number(latByDate.get(row.date)?.p95_duration_ms) !== null)
  const max = Math.max(1, ...values.map((x) => x ?? 0), ...(chart === 'latency' ? rows.map((row) => number(latByDate.get(row.date)?.median_duration_ms) ?? 0) : []))
  const quick = (days: number) => {
    const endDate = new Date(`${props.endDate || end}T00:00:00Z`)
    if (Number.isNaN(endDate.getTime())) return
    endDate.setUTCDate(endDate.getUTCDate() - days + 1)
    const nextStart = endDate.toISOString().slice(0, 10)
    props.onStartDateChange(nextStart)
    void setMetricsStart(nextStart)
    void setMetricsEnd(props.endDate || end)
  }
  return <div className={styles.dashboard}>
    <form className={styles.filters} onSubmit={(event) => { event.preventDefault(); props.onApplyRange() }}>
      <div className={styles.quick} aria-label="Quick date ranges">{[7, 3, 1].map((n) => <button type="button" key={n} onClick={() => quick(n)}>{n}D</button>)}</div>
      <label>From (UTC)<input type="date" value={props.startDate} onChange={(e) => props.onStartDateChange(e.target.value)} /></label>
      <label>To (UTC)<input type="date" value={props.endDate} onChange={(e) => props.onEndDateChange(e.target.value)} /></label>
      <label>Table (optional)<input value={props.tableInput} placeholder="AgentOS default" onChange={(e) => props.onTableInputChange(e.target.value)} /></label>
      <Button type="submit" variant="outline" size="sm">Load metrics</Button><span className={styles.badge}>Cost: API not provided; not estimated</span>
      {props.rangeError && <p role="alert" className={styles.error}>{props.rangeError}</p>}
    </form>
    {props.loading && <p className={styles.empty}>Loading daily metrics…</p>}
    {props.error && <div role="alert" className={styles.card}><p className={styles.error}>{props.error}</p><Button variant="outline" size="sm" onClick={props.onRetry}>Retry daily metrics</Button></div>}
    <>
      {!complete && rows.length > 0 && <div className={styles.warning}>Some days omit total_tokens. Partial totals are not shown.</div>}
      <div className={styles.kpis}>
        <article className={styles.card}><small>RUNS</small><strong>{rows.length ? fmt(totalRuns) : 'No data'}</strong><div className={styles.microbar}>{[[agentTotal, '#0f766e'], [teamTotal, '#6d4ec2'], [workflowTotal, '#b8731e']].map(([count, color], i) => <span key={i} style={{width: `${totalRuns ? Number(count) / totalRuns * 100 : 0}%`, background: String(color)}} />)}</div><p>Agent {rows.length ? fmt(agentTotal) : 'Not returned'} · Team {rows.length ? fmt(teamTotal) : 'Not returned'} · Workflow {rows.length ? fmt(workflowTotal) : 'Not returned'}</p><p>Previous {fmt(runs.result?.previous_total_runs)} · Change {percent(runs.result?.change_percent)}</p></article>
        <article className={styles.card}><small>SUCCESS / DERIVED FAILURE</small><strong>{validRate ? `${success!.toFixed(1)}%` : measuredRuns === 0 ? 'N/A' : 'Not available'}</strong><p>Failure {failure} · based on API success rate</p></article>
        <article className={styles.card}><small>SESSIONS</small><strong>{rows.length ? fmt(totalSessions) : 'No data'}</strong><p>Across component types · Previous {fmt(sessions.result?.previous_total_sessions)} · Change {percent(sessions.result?.change_percent)}</p></article>
        <article className={styles.card}><small>TOKENS</small><strong>{rows.length === 0 ? 'No data' : complete ? fmt(totalTokens) : 'Incomplete'}</strong>{complete && tokenPartsComplete && totalTokens > 0 && <div className={styles.microbar}><span style={{width: `${Math.min(100, inputTotal / totalTokens * 100)}%`, background: '#224fc4'}} /><span style={{width: `${Math.min(100, outputTotal / totalTokens * 100)}%`, background: '#7aa2f7'}} /></div>}<p>{complete && tokenPartsComplete ? `Input ${fmt(inputTotal)} · Output ${fmt(outputTotal)}` : complete ? 'Input/output not fully returned' : 'Missing totals are never estimated'}</p><p>Previous {fmt(tokens.result?.previous_total_tokens)} · Change {percent(tokens.result?.change_percent)}</p></article>
      </div>
      <div className={styles.grid}>
        <section className={styles.card}><header><div><h2>Daily trends</h2><small>GET /metrics · UTC inclusive</small></div><div className={styles.quick}>{(['runs', 'tokens', 'latency'] as const).map((item) => <button key={item} type="button" aria-pressed={chart === item} onClick={() => setChart(item)}>{item === 'latency' ? 'Latency P50 · P95' : item}</button>)}</div></header>
          {chart === 'latency' ? <p className={styles.legend}>P50 <span>●</span> · P95 <span>●</span> · milliseconds</p> : <p className={styles.legend}>{chart === 'runs' ? 'Agent · Team · Workflow' : 'Input · Output · Unattributed total'} · dashed = total not returned</p>}{rows.length === 0 ? <p className={styles.empty}>No daily metrics returned for this range.</p> : chart === 'latency' && !hasLatency ? <p className={styles.empty}>No daily P50 or P95 latency was returned.</p> : chart === 'latency' ? <svg className={styles.plot} viewBox="0 0 600 190" role="group" aria-label="Daily P50 and P95 latency in milliseconds">{[0, 1, 2].map((n) => <g key={n}><line x1="42" x2="585" y1={20 + n * 70} y2={20 + n * 70} stroke="#e3ebf0" /><text x="39" y={24 + n * 70} textAnchor="end" fontSize="9" fill="#64798a">{duration(max * (2 - n) / 2)}</text></g>)}{rows.map((row, i) => { const x = rows.length === 1 ? 300 : 42 + 543 * i / (rows.length - 1); return <g key={row.date}>{day?.date === row.date && <line x1={x} x2={x} y1="20" y2="160" stroke="#0f766e" strokeDasharray="3 3" />}<text x={x} y="180" textAnchor="middle" fontSize="10" fill="#64798a" role="button" tabIndex={0} aria-label={`Select ${row.date}`} onClick={() => setSelected(row.date)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelected(row.date) } }}>{row.date.slice(5)}</text></g> })}{(['median_duration_ms', 'p95_duration_ms'] as const).map((key, index) => <g key={key}>{rows.map((row, i) => { const val = number(latByDate.get(row.date)?.[key]); const previous = i ? number(latByDate.get(rows[i - 1].date)?.[key]) : null; const x = rows.length === 1 ? 300 : 42 + 543 * i / (rows.length - 1); const prevX = rows.length === 1 ? 300 : 42 + 543 * (i - 1) / (rows.length - 1); const color = index ? '#b8731e' : '#0f766e'; return val === null ? null : <g key={row.date}>{previous !== null && <line x1={prevX} y1={160 - previous / max * 140} x2={x} y2={160 - val / max * 140} stroke={color} strokeWidth="2" />}<circle cx={x} cy={160 - val / max * 140} r="5" fill={color} role="button" tabIndex={0} aria-label={`${row.date} ${index ? 'P95' : 'P50'}: ${duration(val)}`} onClick={() => setSelected(row.date)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelected(row.date) } }}><title>{row.date}: {duration(val)}</title></circle></g> })}</g>)}</svg> : <div className={styles.bars}>{rows.map((row, i) => <button key={row.date} type="button" aria-label={`${row.date}: ${values[i] === null ? 'not returned' : fmt(values[i])}`} aria-pressed={day?.date === row.date} onClick={() => setSelected(row.date)}><span className={values[i] === null ? styles.missing : styles.stack} style={{ height: values[i] === null || values[i] === 0 ? '2px' : `${values[i]! / max * 100}%` }}>{values[i] !== null && (chart === 'runs' ? [[row.agent_runs_count, '#0f766e'], [row.team_runs_count, '#6d4ec2'], [row.workflow_runs_count, '#b8731e']] : [[number(row.token_metrics?.input_tokens), '#224fc4'], [number(row.token_metrics?.output_tokens), '#7aa2f7']]).map(([value, color], j) => <i key={j} style={{height: `${values[i] ? Math.min(100, Number(value || 0) / values[i]! * 100) : 0}%`, background: String(color)}} />)}</span><small>{row.date.slice(5)}</small></button>)}</div>}
          {day && <div className={styles.day}><b>{day.date} UTC</b><span>Runs {fmt(rowRuns(day))} (A {fmt(day.agent_runs_count)} · T {fmt(day.team_runs_count)} · W {fmt(day.workflow_runs_count)})</span><span>Sessions {fmt(rowSessions(day))}</span><span>Tokens {fmt(day.token_metrics?.total_tokens)}</span><button type="button" onClick={() => void setObserveView('traces')}>Open Traces (existing filters)</button></div>}
        </section>
        <section className={styles.card}><header><div><h2>Model usage</h2><small>GET /os/metrics/models</small></div></header>{models.error ? <p className={styles.error}>{models.error}</p> : models.loading ? <p>Loading…</p> : <><div className={styles.donut} style={{ background: gradient ? `conic-gradient(${gradient}${position < 100 ? `, #e4ebf0 ${position}% 100%` : ''})` : '#e4ebf0' }}><div><strong>{fmt(models.result?.total_model_runs)}</strong><small>model runs</small></div></div>{modelRows.length ? modelRows.map((row, i) => <div className={styles.model} key={`${String(row.model_id)}-${i}`}><div><b>{String(row.model_id || 'Unknown model')} <small>· {String(row.model_provider || 'Provider not returned')}</small></b><span>{fmt(row.runs_count)} · {fmt(row.runs_share)}%</span></div><i><span style={{ width: `${Math.max(0, Math.min(100, number(row.runs_share) || 0))}%`, background: colors[i % colors.length] }} /></i></div>) : <p className={styles.empty}>{number(models.result?.total_model_runs) === 0 ? '0 model runs; no denominator for a share.' : 'No model breakdown returned.'}</p>}</>}</section>
      </div>
      <div className={styles.grid}>
        <section className={styles.card}><header><div><h2>Run latency and time to first token</h2><small>GET /os/metrics/latency</small></div><Button size="sm" variant="outline" onClick={latency.retry}>Retry</Button></header>{latency.error ? <p className={styles.error}>{latency.error}</p> : latency.loading ? <p>Loading…</p> : number(latency.result?.runs_count) === 0 ? <p className={styles.empty}>No measured runs in this range; latency is not available.</p> : <>{(['avg_duration_ms', 'median_duration_ms', 'p95_duration_ms', 'max_duration_ms'] as const).map((key, i) => { const value = number(latency.result?.[key]); const scale = Math.max(1, ...['avg_duration_ms', 'median_duration_ms', 'p95_duration_ms', 'max_duration_ms'].map((k) => number(latency.result?.[k]) || 0)); return <div className={styles.latency} key={key}><span>{['Average', 'P50', 'P95', 'Max'][i]}</span><i><span style={{ width: `${value === null ? 0 : value / scale * 100}%`, background: colors[i % colors.length] }} /></i><b>{duration(value)}</b></div> })}<div className={styles.ttft}>{[['Avg TTFT', 'avg_time_to_first_token_ms'], ['P95 TTFT', 'p95_time_to_first_token_ms'], ['Model call', 'avg_model_call_ms']].map(([label, key]) => <div key={key}><small>{label}</small><b>{duration(latency.result?.[key])}</b></div>)}</div></>}</section>
        <section className={styles.card}><header><div><h2>Operational endpoints</h2><small>Independent source status and retry</small></div></header>{names.map((name) => { const op = operations[name]; return <div className={styles.endpoint} key={name}><div><b>/os/metrics/{name}</b><small className={op.error ? styles.error : ''}>{op.loading ? 'Loading…' : op.error || (op.result ? `HTTP 200 · ${name === 'runs' ? `${fmt(op.result.total_runs)} runs · failure ${failure}` : name === 'sessions' ? `${fmt(op.result.total_sessions)} sessions` : name === 'tokens' ? `${fmt(op.result.total_tokens)} tokens` : name === 'models' ? `${modelRows.length} models · ${fmt(op.result.total_model_runs)} runs` : name === 'latency' ? number(op.result.runs_count) === 0 ? '0 measured runs · latency unavailable' : `P50 ${duration(op.result.median_duration_ms)} · P95 ${duration(op.result.p95_duration_ms)}` : 'Loaded'}` : 'No response')}</small></div><Button size="sm" variant="outline" onClick={op.retry} aria-label={`Retry ${name} metrics`}>Retry</Button></div> })}</section>
      </div>
      <details className={styles.card}><summary>Daily records · {rows.length} UTC days · {start} to {end} · {props.tableName || 'default table'}</summary><div className={styles.table}><table><thead><tr>{['Date', 'Agent', 'Team', 'Workflow', 'Runs', 'Sessions', 'Input tokens', 'Output tokens', 'Total tokens'].map((v) => <th key={v}>{v}</th>)}</tr></thead><tbody>{rows.map((row) => <tr key={`${row.date}-${row.id || ''}`} onClick={() => setSelected(row.date)}><td><button type="button" onClick={() => setSelected(row.date)}>{row.date}</button></td><td>{fmt(row.agent_runs_count)}</td><td>{fmt(row.team_runs_count)}</td><td>{fmt(row.workflow_runs_count)}</td><td>{fmt(rowRuns(row))}</td><td>{fmt(rowSessions(row))}</td><td>{fmt(row.token_metrics?.input_tokens)}</td><td>{fmt(row.token_metrics?.output_tokens)}</td><td>{fmt(row.token_metrics?.total_tokens)}</td></tr>)}</tbody></table></div></details>
    </>
  </div>
}
