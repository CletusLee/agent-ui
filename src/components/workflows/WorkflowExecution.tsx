'use client'

import { createContext, useEffect, useMemo, useRef, useState } from 'react'
import { useQueryState } from 'nuqs'
import { getSessionDatabaseOptionsAPI, getSessionRunAPI, getSessionRunsAPI, getWorkflowSessionsAPI } from '@/api/os'
import { SessionEntry, SessionRunRecord, WorkflowStepDefinition, WorkflowStepResult } from '@/types/os'

interface Node { step: WorkflowStepDefinition; path: string }
interface ResultNode { result: WorkflowStepResult; path: string; depth: number }
interface ResultMapping {
  node?: Node
  method?: 'step ID' | 'unique name'
  ambiguousNodes?: Node[]
}
type WorkflowStepIdentity = WorkflowStepDefinition & { id?: unknown; step_id?: unknown }
const flatten = (steps: WorkflowStepDefinition[], prefix = 'root'): Node[] => steps.flatMap((step, i) => {
  const path = `${prefix}.${i}`
  return [{ step, path }, ...flatten(step.steps || [], `${path}.${step.type === 'parallel' ? 'parallel' : 'then'}`), ...flatten(step.else_steps || [], `${path}.else`)]
})
const resultTimestamp = (result: WorkflowStepResult) => {
  const metrics = result.metrics && typeof result.metrics === 'object' ? result.metrics : null
  const keys = ['event_time', 'timestamp', 'created_at', 'started_at', 'start_time', 'completed_at', 'ended_at']
  for (const key of keys) {
    const value = result[key] ?? metrics?.[key]
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value < 1_000_000_000_000 ? value * 1000 : value
    }
    if (typeof value === 'string' && value.trim()) {
      const numeric = Number(value)
      if (Number.isFinite(numeric)) return numeric < 1_000_000_000_000 ? numeric * 1000 : numeric
      const parsed = Date.parse(value)
      if (!Number.isNaN(parsed)) return parsed
    }
  }
  return null
}
const flattenResults = (steps: WorkflowStepResult[] = []): ResultNode[] => {
  const result: ResultNode[] = []
  const visit = (items: WorkflowStepResult[], parentPath = '', depth = 0, parentType = '') => {
    const sourceItems = items.map((item, sourceIndex) => ({ item, sourceIndex }))
    const orderedItems = parentType === 'parallel'
      ? [...sourceItems].sort((a, b) => {
          const timeA = resultTimestamp(a.item)
          const timeB = resultTimestamp(b.item)
          if (timeA !== null && timeB !== null) return timeA - timeB || a.sourceIndex - b.sourceIndex
          if (timeA !== null) return -1
          if (timeB !== null) return 1
          return a.sourceIndex - b.sourceIndex
        })
      : sourceItems
    orderedItems.forEach(({ item }, index) => {
      const path = parentPath ? `${parentPath}.${index + 1}` : String(index + 1)
      result.push({ result: item, path, depth })
      const nested = Array.isArray(item.steps) ? item.steps as WorkflowStepResult[] : []
      const candidate = item as WorkflowStepResult & { step_type?: string; type?: string }
      visit(nested, path, depth + 1, candidate.step_type || candidate.type || '')
    })
  }
  visit(steps)
  return result
}
const resultName = (result: WorkflowStepResult) => result.step_name || result.executor_name || ''
const stepIdentity = (step: WorkflowStepDefinition) => {
  const candidate = step as WorkflowStepIdentity
  return typeof candidate.step_id === 'string' && candidate.step_id
    ? candidate.step_id
    : typeof candidate.id === 'string' && candidate.id
      ? candidate.id
      : ''
}
export const WorkflowResultContext = createContext<{
  statuses: Record<string, string>
  hasResults: boolean
}>({ statuses: {}, hasResults: false })
const resultStatus = (result: WorkflowStepResult) => {
  if (result.is_paused) return 'Paused'
  if (result.stop) return 'Stopped'
  if (result.success === false || result.error) return 'Failed'
  if (result.success === true) return 'Completed'
  return 'Recorded'
}
const isScalar = (value: unknown): value is string | number =>
  typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))
const readResultValue = (result: WorkflowStepResult, keys: string[]) => {
  const metrics = result.metrics && typeof result.metrics === 'object' ? result.metrics : null
  for (const key of keys) {
    const value = result[key] ?? metrics?.[key]
    if (isScalar(value) && String(value).trim()) return { key, value }
  }
  return undefined
}
const formatEventTime = (result: WorkflowStepResult) => {
  const returned = readResultValue(result, [
    'event_time', 'timestamp', 'created_at', 'started_at', 'start_time',
    'completed_at', 'ended_at'
  ])
  if (!returned) return 'Time not returned'
  if (typeof returned.value === 'number') {
    const milliseconds = returned.value < 1_000_000_000_000
      ? returned.value * 1000
      : returned.value
    const date = new Date(milliseconds)
    return Number.isNaN(date.getTime()) ? 'Time not returned' : date.toLocaleString()
  }
  const parsed = Date.parse(returned.value)
  return Number.isNaN(parsed) ? returned.value : new Date(parsed).toLocaleString()
}
const formatDuration = (result: WorkflowStepResult) => {
  const returned = readResultValue(result, [
    'duration_ms', 'duration_seconds', 'duration',
    'elapsed_time_ms', 'elapsed_time_seconds', 'elapsed_time'
  ])
  if (!returned) return 'Duration not returned'
  if (typeof returned.value === 'number') {
    const unit = returned.key.endsWith('_ms')
      ? 'ms'
      : returned.key.endsWith('_seconds')
        ? 's'
        : 'unit not specified'
    return unit === 'unit not specified'
      ? `${returned.value.toLocaleString()} (${unit})`
      : `${returned.value.toLocaleString()} ${unit}`
  }
  return returned.value
}
const control = 'max-w-full rounded-lg border border-primary/15 bg-background px-3 py-2 text-xs text-primary'

export function useWorkflowExecution(endpoint: string, token: string | undefined, active: boolean, workflowId: string, steps: WorkflowStepDefinition[]) {
  const [dbId, setDbId] = useQueryState('db_id')
  const [sessionId, setSessionId] = useQueryState('session_id')
  const [runId, setRunId] = useQueryState('run_id')
  const setSessionIdRef = useRef(setSessionId)
  const setRunIdRef = useRef(setRunId)
  setSessionIdRef.current = setSessionId
  setRunIdRef.current = setRunId
  const [databases, setDatabases] = useState<string[]>([])
  const [databaseError, setDatabaseError] = useState('')
  const [allSessions, setAllSessions] = useState<SessionEntry[]>([])
  const [page, setPage] = useState(1)
  const [pages, setPages] = useState(1)
  const [runs, setRuns] = useState<SessionRunRecord[]>([])
  const [run, setRun] = useState<SessionRunRecord | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [sessionRetry, setSessionRetry] = useState(0)
  const [runsRetry, setRunsRetry] = useState(0)
  const [runsLoadedKey, setRunsLoadedKey] = useState('')
  const [runRetry, setRunRetry] = useState(0)
  const nodes = useMemo(() => flatten(steps), [steps])
  const pageSize = 20
  const sessions = useMemo(
    () => allSessions.slice((page - 1) * pageSize, page * pageSize),
    [allSessions, page]
  )
  const scopeKey = `${endpoint}|${workflowId}|${dbId || ''}|${active}`
  const previousScopeKey = useRef(scopeKey)
  const pendingDeepLinkSessionId = useRef<string | null>(sessionId)
  if (previousScopeKey.current !== scopeKey) {
    previousScopeKey.current = scopeKey
    pendingDeepLinkSessionId.current = sessionId
  }
  const selectedSession = sessions.find(item => item.session_id === sessionId)
  const hasSelectedSession = Boolean(selectedSession)
  const sessionType: 'agent' | 'team' | 'workflow' =
    selectedSession?.session_type === 'agent' || selectedSession?.session_type === 'team'
      ? selectedSession.session_type
      : 'workflow'
  const runsKey = `${endpoint}|${workflowId}|${dbId || ''}|${sessionId || ''}|${sessionType}`

  useEffect(() => {
    const controller = new AbortController()
    setDatabases([]); setDatabaseError('')
    if (active) getSessionDatabaseOptionsAPI(endpoint, token, controller.signal).then(items => { if (!controller.signal.aborted) setDatabases(items) }).catch(() => { if (!controller.signal.aborted) setDatabaseError('Database list unavailable; the current database is still selected.') })
    return () => controller.abort()
  }, [endpoint, token, active])
  useEffect(() => { setPage(1) }, [endpoint, token, dbId, workflowId])
  useEffect(() => {
    const controller = new AbortController()
    setAllSessions([]); setRuns([]); setRun(null); setError(''); setLoading(false)
    if (!active || !workflowId) return () => controller.abort()
    setLoading(true)
    const linkedSessionId = pendingDeepLinkSessionId.current
    pendingDeepLinkSessionId.current = null
    getWorkflowSessionsAPI(endpoint, workflowId, dbId || undefined, token, { page: 1, limit: pageSize, signal: controller.signal, selectedSessionId: linkedSessionId, includeAll: true })
      .then(data => {
        if (controller.signal.aborted) return
        const nextSessions = data.data || []
        setAllSessions(nextSessions)
        setPages(data.meta?.total_pages || 1)
        const linkedIndex = linkedSessionId
          ? nextSessions.findIndex(item => item.session_id === linkedSessionId)
          : -1
        if (linkedIndex >= 0) setPage(Math.floor(linkedIndex / pageSize) + 1)
        else setPage(1)
        if (linkedSessionId && linkedIndex < 0) {
          void setSessionIdRef.current(null)
          void setRunIdRef.current(null)
        } else if (!linkedSessionId && nextSessions[0]) {
          void setSessionIdRef.current(nextSessions[0].session_id)
        } else if (!nextSessions.length) {
          void setSessionIdRef.current(null)
          void setRunIdRef.current(null)
        }
      })
      .catch((e: unknown) => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Unable to load sessions') })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [endpoint, token, active, workflowId, dbId, sessionRetry])
  useEffect(() => {
    if (!sessionId && sessions[0]) void setSessionIdRef.current(sessions[0].session_id)
  }, [page, sessions, sessionId])
  useEffect(() => {
    const controller = new AbortController()
    setRuns([]); setRunsLoadedKey(''); setRun(null); setError('')
    if (active && sessionId && hasSelectedSession) {
      setLoading(true)
      getSessionRunsAPI(endpoint, sessionType, sessionId, dbId || undefined, token, controller.signal)
        .then(items => { if (!controller.signal.aborted) { setRuns(items); setRunsLoadedKey(runsKey) } })
        .catch((e: unknown) => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Unable to load runs') })
        .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    }
    return () => controller.abort()
  }, [endpoint, token, active, workflowId, dbId, sessionId, sessionType, hasSelectedSession, runsRetry, runsKey])
  useEffect(() => {
    const controller = new AbortController()
    setRun(null); setError('')
    if (active && sessionId && runId && hasSelectedSession) {
      setLoading(true)
      getSessionRunAPI(endpoint, sessionType, sessionId, runId, dbId || undefined, token, controller.signal)
        .then(item => { if (!controller.signal.aborted) setRun(item) })
        .catch((e: unknown) => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Unable to load run') })
        .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    }
    return () => controller.abort()
  }, [endpoint, token, active, workflowId, dbId, sessionId, sessionType, hasSelectedSession, runId, runRetry])
  const results = useMemo(() => flattenResults(run?.step_results || []), [run?.step_results])
  const mappingForResult = (result: WorkflowStepResult): ResultMapping => {
    const stepId = result.step_id
    if (stepId) {
      const nodeIdMatches = nodes.filter(node => stepIdentity(node.step) === stepId)
      if (nodeIdMatches.length === 1) {
        return { node: nodeIdMatches[0], method: 'step ID' }
      }
      if (nodeIdMatches.length > 1) return { ambiguousNodes: nodeIdMatches }
    }

    const name = resultName(result)
    if (!name) return {}
    const resultNameMatches = results.filter(item => resultName(item.result) === name)
    const nodeNameMatches = nodes.filter(node => node.step.name === name)
    if (resultNameMatches.length === 1 && nodeNameMatches.length === 1) {
      return { node: nodeNameMatches[0], method: 'unique name' }
    }
    return nodeNameMatches.length ? { ambiguousNodes: nodeNameMatches } : {}
  }
  const match = (result: WorkflowStepResult) => mappingForResult(result).node
  const statuses: Record<string, string> = {}
  const resultsByPath = new Map<string, WorkflowStepResult[]>()
  results.forEach(({ result }) => {
    const node = match(result)
    if (node) resultsByPath.set(node.path, [...(resultsByPath.get(node.path) || []), result])
  })
  resultsByPath.forEach((items, path) => {
    const outcomes = [...new Set(items.map(resultStatus))]
    statuses[path] = items.length === 1
      ? outcomes[0]
      : `${items.length} attempts · ${outcomes.join(' / ')}`
  })
  const selectDatabase = (value: string | null) => {
    void setDbId(value)
    void setSessionId(null)
    void setRunId(null)
    setPage(1)
  }
  const selectSession = (value: string | null) => {
    void setSessionId(value)
    void setRunId(null)
  }
  const changePage = (value: number) => {
    void setSessionId(null)
    void setRunId(null)
    setPage(value)
  }
  useEffect(() => {
    if (runsLoadedKey === runsKey && !runId && runs[0]) void setRunIdRef.current(runs[0].run_id)
  }, [runs, runId, runsLoadedKey, runsKey])
  return { statuses, dbId, selectDatabase, databases, databaseError, sessions, page, pages, setPage: changePage, sessionId, selectSession, runs, runId, setRunId, run, results, match, mappingForResult, error, loading, retry: () => { if (runId) setRunRetry(value => value + 1); else if (sessionId) setRunsRetry(value => value + 1); else setSessionRetry(value => value + 1) } }
}

type Execution = ReturnType<typeof useWorkflowExecution>
export function WorkflowRunSelector({ execution: e }: { execution: Execution }) {
  return <section className="mb-5 rounded-xl border border-primary/10 bg-background p-4">
    <div className="mb-3 flex items-center justify-between gap-2"><h3 className="text-sm font-medium text-primary">Inspect a workflow run</h3>{e.loading && <span className="text-xs text-muted">Loading…</span>}</div>
    <div className="flex flex-wrap items-end gap-3">
      <label className="grid gap-1 text-xs text-muted">Database<select className={control} value={e.dbId || ''} onChange={event => e.selectDatabase(event.target.value || null)}><option value="">AgentOS default</option>{e.dbId && !e.databases.includes(e.dbId) && <option value={e.dbId}>{e.dbId}</option>}{e.databases.map(id => <option key={id} value={id}>{id}</option>)}</select></label>
      <label className="grid min-w-0 gap-1 text-xs text-muted">Session<select className={control} value={e.sessionId || ''} onChange={event => e.selectSession(event.target.value || null)}><option value="">Select a session</option>{e.sessions.map(s => <option key={s.session_id} value={s.session_id}>{s.session_name || s.session_id} · {s.session_type || 'workflow'} storage</option>)}</select></label>
      <label className="grid min-w-0 gap-1 text-xs text-muted">Run<select className={control} value={e.runId || ''} onChange={event => e.setRunId(event.target.value || null)} disabled={!e.sessionId}><option value="">Select a run</option>{e.runs.map(r => <option key={r.run_id} value={r.run_id}>{r.run_id} · {r.status || 'Unknown'}</option>)}</select></label>
      {e.pages > 1 && <div className="flex items-center gap-2 text-xs text-muted"><button className={control} disabled={e.page <= 1} onClick={() => e.setPage(e.page - 1)}>Previous</button>{e.page} / {e.pages}<button className={control} disabled={e.page >= e.pages} onClick={() => e.setPage(e.page + 1)}>Next</button></div>}
    </div>
    {e.databaseError && <p className="mt-3 text-xs text-muted">{e.databaseError}</p>}
    {e.error ? <p role="alert" className="mt-3 text-xs text-destructive">{e.error} <button className="underline" onClick={e.retry}>Retry</button></p> : !e.loading && e.sessions.length === 0 ? <p className="mt-3 text-xs text-muted">No sessions for this workflow in the selected database.</p> : e.sessionId && !e.loading && e.runs.length === 0 ? <p className="mt-3 text-xs text-muted">No runs in this session.</p> : null}
  </section>
}
export function WorkflowTimeline({ execution: e, onSelect }: { execution: Execution; onSelect: (step: WorkflowStepDefinition, path: string) => void }) {
  if (!e.run) return null
  return <section className="mt-5 rounded-xl border border-primary/10 bg-background p-4"><div className="flex flex-wrap justify-between gap-2"><h3 className="text-sm font-medium text-primary">Execution timeline</h3><span className="break-all font-mono text-xs text-muted">{e.run.run_id} · {e.run.status || 'Status unavailable'}</span></div>
    <p className="mt-2 text-xs text-muted">Parallel entries use returned event time when available. Entries without time retain AgentOS source order. A unique step ID takes precedence; otherwise, names must be unique in both the definition and this run.</p>
    {e.results.length ? <div className="mt-3 divide-y divide-primary/10">{e.results.map(({ result, path, depth }) => {
      const mapping = e.mappingForResult(result)
      const node = mapping.node
      return <div key={`${result.step_run_id || path}`} className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs" style={{ paddingInlineStart: `${Math.min(depth, 6) * 12}px` }}>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="min-w-0 break-words font-medium text-primary">{path}. {resultName(result) || 'Unnamed step'}</span>
            <span className="shrink-0 text-muted">{resultStatus(result)}</span>
          </div>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted">
            <time>{formatEventTime(result)}</time>
            <span>{formatDuration(result)}</span>
          </div>
        </div>
        {node ? <button className="shrink-0 text-primary underline" onClick={() => onSelect(node.step, node.path)}>Inspect</button> : <span className="shrink-0 text-muted">{mapping.ambiguousNodes?.length ? 'Ambiguous match' : 'Unmapped result'}</span>}
        <details className="basis-full text-[11px] text-muted">
          <summary className="cursor-pointer text-primary">Inspect raw step result</summary>
          <pre className="mt-2 max-h-64 max-w-[min(36rem,75vw)] overflow-auto whitespace-pre-wrap break-words">{JSON.stringify(result, null, 2)}</pre>
        </details>
      </div>
    })}</div> : <p className="mt-3 text-xs text-muted">AgentOS did not return step results for this run.</p>}
  </section>
}
export function WorkflowNodeResult({ execution: e, selectedPath }: { execution: Execution; selectedPath: string }) {
  if (!e.run) return null
  const matches = e.results.filter(({ result }) => e.match(result)?.path === selectedPath)
  const result = matches[0]?.result
  const mapping = result ? e.mappingForResult(result) : undefined
  return <section className="mb-5 rounded-xl border border-primary/10 bg-accent p-3"><h3 className="text-xs font-medium uppercase text-primary">Run evidence</h3>{result ? <><p className="mt-2 text-xs text-primary">{resultStatus(result)} · {result.executor_name || 'Executor not returned'}</p><dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2"><div><dt className="text-muted">Event time</dt><dd className="mt-0.5 break-words text-primary">{formatEventTime(result)}</dd></div><div><dt className="text-muted">Duration</dt><dd className="mt-0.5 break-words text-primary">{formatDuration(result)}</dd></div></dl><p className="mt-2 text-[11px] text-muted">Matched by {mapping?.method || 'available run evidence'}{result.step_id ? ` · Step ID ${result.step_id}` : ''}</p>{result.error && <p className="mt-2 break-words text-xs text-destructive">{result.error}</p>}{result.content !== undefined && <details className="mt-3 text-xs"><summary className="cursor-pointer text-primary">Step output</summary><pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words text-muted">{typeof result.content === 'string' ? result.content : JSON.stringify(result.content, null, 2)}</pre></details>}<details className="mt-3 text-xs"><summary className="cursor-pointer text-primary">Full step evidence</summary><pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words text-muted">{JSON.stringify(result, null, 2)}</pre></details></> : <p className="mt-2 text-xs text-muted">No uniquely matched result. The branch or definition may differ from this run.</p>}</section>
}
