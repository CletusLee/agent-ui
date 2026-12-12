'use client'

import { createContext, useCallback, useEffect, useMemo, useState } from 'react'
import { useCapabilities } from '@/hooks/useCapabilities'
import { ChevronRight, History } from 'lucide-react'
import { parseAsString, useQueryStates } from 'nuqs'
import { getSessionDatabaseOptionsAPI, getSessionRunAPI, getSessionRunsAPI, getWorkflowSessionsAPI } from '@/api/os'
import { WorkflowStepDefinition, WorkflowStepResult } from '@/types/os'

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
    orderedItems.forEach(({ item, sourceIndex }) => {
      const path = parentPath ? `${parentPath}.${sourceIndex + 1}` : String(sourceIndex + 1)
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
  if (result.success === false || result.error) return 'Failed'
  if (result.stop) return 'Stopped'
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
const control = 'min-w-0 max-w-full rounded-lg border border-primary/15 bg-background px-3 py-2 text-xs text-primary'

function useInspectionResource<T>(load: ((signal: AbortSignal) => Promise<T>) | null) {
  const [attempt, setAttempt] = useState(0)
  const [settled, setSettled] = useState<{
    load: typeof load
    attempt: number
    data?: T
    error?: string
  }>()
  useEffect(() => {
    if (!load) return
    const controller = new AbortController()
    load(controller.signal).then(data => {
      if (!controller.signal.aborted) setSettled({ load, attempt, data })
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setSettled({
        load, attempt,
        error: error instanceof Error ? error.message : 'Unable to load workflow history'
      })
    })
    return () => controller.abort()
  }, [load, attempt])
  const current = settled?.load === load && settled.attempt === attempt ? settled : undefined
  return {
    data: current?.data,
    error: current?.error,
    loading: Boolean(load && !current),
    retry: () => setAttempt(previous => previous + 1)
  }
}

const inspectionQuery = {
  db_id: parseAsString,
  session_id: parseAsString,
  run_id: parseAsString
}
const sessionPageSize = 20

export function useWorkflowExecution(endpoint: string, token: string | undefined, active: boolean, workflowId: string, steps: WorkflowStepDefinition[], definitionRevision?: string) {
  const caps = useCapabilities()
  const [{ db_id: dbId, session_id: linkedSessionId, run_id: linkedRunId }, setQuery] =
    useQueryStates(inspectionQuery, { history: 'push' })
  const nodes = useMemo(() => flatten(steps), [steps])
  const loadDatabases = useCallback(
    (signal: AbortSignal) => getSessionDatabaseOptionsAPI(endpoint, token, signal),
    [endpoint, token]
  )
  const databases = useInspectionResource(active ? loadDatabases : null)
  const loadSessions = useCallback(
    (signal: AbortSignal) => getWorkflowSessionsAPI(endpoint, workflowId, dbId || undefined, token, {
      limit: sessionPageSize, signal, includeAll: true
    }),
    [endpoint, workflowId, dbId, token]
  )
  const sessionList = useInspectionResource(active && caps.allowed('sessions') && workflowId ? loadSessions : null)
  const allSessions = sessionList.data?.data ?? []
  const sessionId = linkedSessionId ?? (linkedRunId ? null : allSessions[0]?.session_id ?? null)
  const sessionIndex = allSessions.findIndex(item => item.session_id === sessionId)
  const page = sessionIndex >= 0 ? Math.floor(sessionIndex / sessionPageSize) + 1 : 1
  const sessions = allSessions.slice((page - 1) * sessionPageSize, page * sessionPageSize)
  const directRunLookup = Boolean(linkedSessionId && linkedRunId && sessionIndex < 0 && !sessionList.loading)

  const loadRuns = useCallback(
    async (signal: AbortSignal) => {
      const items = await getSessionRunsAPI(endpoint, 'workflow', sessionId!, dbId || undefined, token, signal)
      return items.filter((item) =>
        (!item.workflow_id || item.workflow_id === workflowId) &&
        (!item.session_id || item.session_id === sessionId)
      )
    },
    [endpoint, sessionId, dbId, token, workflowId]
  )
  const runList = useInspectionResource(active && caps.allowed('history') && sessionIndex >= 0 ? loadRuns : null)
  const runs = runList.data ?? []
  const runId = linkedRunId ?? runs[0]?.run_id ?? null
  const loadRun = useCallback(
    async (signal: AbortSignal) => {
      const item = await getSessionRunAPI(endpoint, 'workflow', sessionId!, runId!, dbId || undefined, token, signal)
      if (item.run_id !== runId || (item.session_id && item.session_id !== sessionId) ||
          (item.workflow_id && item.workflow_id !== workflowId) ||
          (directRunLookup && (item.workflow_id !== workflowId || item.session_id !== sessionId))) {
        throw new Error('The saved run does not belong to this workflow and session.')
      }
      return item
    },
    [endpoint, sessionId, runId, dbId, token, workflowId, directRunLookup]
  )
  const runDetail = useInspectionResource(active && caps.allowed('runDetail') && workflowId && (sessionIndex >= 0 || directRunLookup) && runId ? loadRun : null)
  const run = runDetail.data
  const selectionError = sessionList.data && sessionIndex < 0 && !directRunLookup
    ? linkedSessionId ? 'Session not found for this workflow and database.' :
      linkedRunId ? 'This run link needs a session. Select a session to inspect its runs.' : ''
    : ''
  const savedRevision = typeof run?.workflow_revision === 'string' ? run.workflow_revision : undefined
  const revisionMismatch = Boolean(definitionRevision && savedRevision && definitionRevision !== savedRevision)
  const results = useMemo(() => flattenResults(run?.step_results || []), [run?.step_results])
  const mappingForResult = (result: WorkflowStepResult): ResultMapping => {
    if (revisionMismatch) return {}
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
      if (stepId && stepIdentity(nodeNameMatches[0].step)) return {}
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
  const selectSession = (value: string | null) => void setQuery({ session_id: value, run_id: null })
  return {
    statuses, dbId, databases: databases.data ?? [], databaseError: databases.error,
    sessions, page, pages: sessionList.data?.meta?.total_pages ?? 1, sessionId, selectSession,
    runs, runId, run, results, match, mappingForResult, revisionMismatch, savedRevision, definitionRevision,
    hasLinkedSelection: Boolean(linkedSessionId || linkedRunId),
    loading: sessionList.loading || runList.loading || runDetail.loading,
    error: runDetail.error || (!run ? sessionList.error || selectionError || runList.error : ''),
    retry: runDetail.error ? runDetail.retry : sessionList.error || selectionError ? sessionList.retry : runList.error ? runList.retry : runDetail.retry,
    selectDatabase: (value: string | null) => void setQuery({ db_id: value, session_id: null, run_id: null }),
    setPage: (value: number) => selectSession(allSessions[(value - 1) * sessionPageSize]?.session_id ?? null),
    setRunId: (value: string) => void setQuery({ session_id: sessionId, run_id: value }),
    inspectLaunchedRun: (sessionId: string, runId: string, databaseId: string | null) => {
      void setQuery({ db_id: databaseId, session_id: sessionId, run_id: runId })
      sessionList.retry()
      runList.retry()
      runDetail.retry()
    },
    clearSelection: () => selectSession(null)
  }
}

type Execution = ReturnType<typeof useWorkflowExecution>
export function WorkflowRunSelector({ execution: e }: { execution: Execution }) {
  return <section aria-label="Saved workflow runs" className="mb-4 rounded-xl border border-primary/10 bg-background p-4">
    <div className="mb-3 flex items-center justify-between gap-2">
      <h3 className="text-sm font-medium text-primary">Inspect a workflow run</h3>
      {e.loading && <span role="status" className="text-xs text-muted">Loading history…</span>}
    </div>
    <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1.35fr)]">
      <label className="grid min-w-0 gap-1 text-xs text-muted">
        Database
        <select className={control} value={e.dbId || ''} onChange={event => e.selectDatabase(event.target.value || null)}>
          <option value="">AgentOS default</option>
          {e.dbId && !e.databases.includes(e.dbId) && <option value={e.dbId}>{e.dbId}</option>}
          {e.databases.map(id => <option key={id} value={id}>{id}</option>)}
        </select>
      </label>
      <label className="grid min-w-0 gap-1 text-xs text-muted">
        Session
        <select className={control} value={e.sessionId || ''} onChange={event => e.selectSession(event.target.value)}>
          {!e.sessionId && <option value="" disabled>Select a session</option>}
          {e.sessionId && !e.sessions.some(s => s.session_id === e.sessionId) && <option value={e.sessionId} disabled>{e.sessionId}</option>}
          {e.sessions.map(s => <option key={s.session_id} value={s.session_id}>{s.session_name || s.session_id} · {s.session_type || 'workflow'} storage</option>)}
        </select>
      </label>
      <label className="grid min-w-0 gap-1 text-xs text-muted">
        Run
        <select className={control} value={e.runId || ''} onChange={event => e.setRunId(event.target.value)} disabled={!e.sessionId || (!e.runId && !e.runs.length)}>
          {!e.runId && <option value="" disabled>Select a run</option>}
          {e.runId && !e.runs.some(r => r.run_id === e.runId) && <option value={e.runId} disabled>{e.runId}</option>}
          {e.runs.map(r => <option key={r.run_id} value={r.run_id}>{r.run_id} · {r.status || 'Unknown'}</option>)}
        </select>
      </label>
    </div>
    {e.pages > 1 && <div className="mt-3 flex items-center gap-2 text-xs text-muted">
      <button className={control} disabled={e.page <= 1} onClick={() => e.setPage(e.page - 1)}>Previous sessions</button>
      <span>Page {e.page} of {e.pages}</span>
      <button className={control} disabled={e.page >= e.pages} onClick={() => e.setPage(e.page + 1)}>Next sessions</button>
    </div>}
    {e.databaseError && <p className="mt-3 text-xs text-muted">Database list unavailable. The current scope is preserved.</p>}
    {e.error ? <div className="mt-3 rounded-lg border border-destructive/20 bg-destructive/5 p-3 text-xs text-destructive">
      <p role="alert">{e.error}</p>
      <div className="mt-2 flex gap-4">
        <button className="underline" onClick={e.retry}>Retry</button>
        {e.hasLinkedSelection && <button className="underline" onClick={e.clearSelection}>Return to available runs</button>}
      </div>
    </div> : !e.loading && !e.run && e.sessions.length === 0 ? <p className="mt-3 text-xs text-muted">No sessions for this workflow in the selected database.</p> : e.sessionId && !e.loading && e.runs.length === 0 && !e.run ? <p className="mt-3 text-xs text-muted">No runs in this session.</p> : null}
  </section>
}

const outcomeTone = (status: string) => {
  switch (status.toLowerCase()) {
    case 'completed': return 'bg-positive/10 text-positive'
    case 'failed':
    case 'error': return 'bg-destructive/10 text-destructive'
    case 'paused':
    case 'stopped':
    case 'cancelled': return 'bg-amber-100 text-amber-800'
    case 'running':
    case 'pending': return 'bg-accent text-brand'
    default: return 'bg-accent text-muted'
  }
}

export function WorkflowOutcome({ status }: { status: string }) {
  return <span className={'inline-flex max-w-full break-words rounded-md px-2 py-0.5 text-[11px] font-semibold ' + outcomeTone(status)}>{status}</span>
}

function EvidenceValue({ label, value }: { label: string; value: unknown }) {
  return <details className="mt-2 text-xs text-primary">
    <summary className="cursor-pointer font-medium">{label}</summary>
    <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words leading-5 text-muted">{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</pre>
  </details>
}

export function WorkflowRunContext({ execution: e, stepCount, onOpenRun }: { execution: Execution; stepCount: number; onOpenRun: () => void }) {
  const run = e.run
  if (!run) return null
  const workId = run.work_id ?? run.session_state?.work_id
  const error = run.error ?? run.error_message
  return <div className="bg-[#fbfcfe] px-4 py-3 text-xs">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <WorkflowOutcome status={run.status || 'Status unavailable'} />
      <span className="break-all font-mono font-medium text-primary">{run.run_id}</span>
      {isScalar(workId) && <span className="text-muted">Work item <strong className="text-primary">{workId}</strong></span>}
      <span className="text-muted">{Object.keys(e.statuses).length} / {stepCount} matched steps</span>
      <button type="button" className="font-medium text-brand underline underline-offset-2" onClick={onOpenRun}>Open run details</button>
    </div>
    {e.revisionMismatch
      ? <p className="mt-2 text-muted">Saved revision {e.savedRevision} differs from the displayed definition. Step results and events remain available below.</p>
      : <p className="mt-2 text-muted">{e.savedRevision && e.savedRevision === e.definitionRevision ? `Workflow revision ${e.savedRevision}.` : 'Showing the current workflow definition.'} Unique-name matches are inferred.</p>}
    {typeof error === 'string' && error && <p className="mt-2 break-words text-destructive">{error}</p>}
    {error != null && typeof error !== 'string' && <EvidenceValue label="Run error" value={error} />}
    {run.paused_step_name && <p className="mt-2 text-muted">Paused at {run.paused_step_name}</p>}
  </div>
}

export function WorkflowTimeline({ execution: e, selectedPath, onSelect }: {
  execution: Execution
  selectedPath: string
  onSelect: (step: WorkflowStepDefinition, path: string) => void
}) {
  if (!e.run) return null
  return (
    <section className="mt-4 overflow-hidden rounded-xl border border-primary/10 bg-card">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-primary/10 px-4 py-3">
        <h3 className="text-sm font-semibold text-primary">Execution timeline</h3>
        <span className="inline-flex items-center gap-1.5 text-xs text-muted">
          <History aria-hidden="true" className="size-3.5" />
          {e.results.length} {e.results.length === 1 ? 'step result' : 'step results'}
        </span>
      </header>
      {e.results.length ? (
        <ol className="divide-y divide-primary/10">
          {e.results.map(({ result, path, depth }) => {
            const mapping = e.mappingForResult(result)
            const node = mapping.node
            const selected = node?.path === selectedPath
            const rowClass = 'grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 pb-1.5 pt-2.5 text-left sm:grid-cols-[minmax(6.5rem,8rem)_minmax(0,1fr)_auto]'
            const rowContents = <>
              <span className="min-w-0 text-[11px] text-muted [overflow-wrap:anywhere]">
                <span className="block font-mono">{formatEventTime(result)}</span>
                <span className="block">{formatDuration(result)}</span>
              </span>
              <span className="col-span-2 row-start-2 min-w-0 break-words text-xs font-semibold text-primary [overflow-wrap:anywhere] sm:col-span-1 sm:row-start-auto" style={{ paddingInlineStart: `${Math.min(depth, 4) * 8}px` }}>
                {resultName(result) || 'Unnamed step'}
                {!node && <span className="block font-normal text-muted">{mapping.ambiguousNodes?.length ? 'Ambiguous match' : 'Unmapped result'}</span>}
              </span>
              <span className="col-start-2 row-start-1 inline-flex items-center gap-1.5 sm:col-start-auto sm:row-start-auto">
                <WorkflowOutcome status={resultStatus(result)} />
                {node && <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted" />}
              </span>
            </>
            return (
              <li key={path} className={selected ? 'bg-accent/80' : undefined}>
                {node ? (
                  <button
                    type="button"
                    aria-pressed={selected}
                    onClick={() => onSelect(node.step, node.path)}
                    className={`${rowClass} hover:bg-accent/70 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring`}
                  >{rowContents}</button>
                ) : <div className={rowClass}>{rowContents}</div>}
                <details className="mx-4 mb-2.5 text-[11px] text-muted">
                  <summary className="cursor-pointer text-brand">Raw step result</summary>
                  <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words">{JSON.stringify(result, null, 2)}</pre>
                </details>
              </li>
            )
          })}
        </ol>
      ) : <p className="p-4 text-xs text-muted">AgentOS did not return step results for this run.</p>}
      {Boolean(e.run.events?.length) && <div className="border-t border-primary/10 px-4 pb-3"><EvidenceValue label="Run events" value={e.run.events} /></div>}
    </section>
  )
}
export function WorkflowNodeResult({ execution: e, selectedPath }: { execution: Execution; selectedPath: string }) {
  if (!e.run) return null
  const matches = e.results.filter(({ result }) => e.match(result)?.path === selectedPath)
  const ambiguous = e.results.some(({ result }) => e.mappingForResult(result).ambiguousNodes?.some((node) => node.path === selectedPath))
  return <section className="mb-4 border-t border-primary/10 pt-3">
    <h3 className="text-sm font-semibold text-primary">Run evidence</h3>
    {matches.length === 0 && <p className="mt-2 text-xs text-muted">{e.revisionMismatch ? 'The saved revision differs from this definition. Review its step results in the timeline.' : ambiguous ? 'A result could match more than one step or attempt. Review the raw evidence in the timeline.' : 'No result matches this step in the selected run.'}</p>}
    {matches.map(({ result, path }, index) => (
      <div key={path} className="mt-3 border-t border-primary/10 pt-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          {matches.length > 1 && <span className="font-medium text-primary">Attempt {index + 1}</span>}
          <WorkflowOutcome status={resultStatus(result)} />
        </div>
        <dl className="mt-3 grid gap-2">
          <div><dt className="text-muted">Event time</dt><dd className="mt-0.5 break-words text-primary">{formatEventTime(result)}</dd></div>
          <div><dt className="text-muted">Duration</dt><dd className="mt-0.5 break-words text-primary">{formatDuration(result)}</dd></div>
        </dl>
        <p className="mt-2 text-[11px] text-muted">Matched by {e.mappingForResult(result).method}{result.step_id ? ' · Step ID ' + result.step_id : ''}</p>
        {result.error && <p className="mt-2 break-words text-destructive">{result.error}</p>}
        {(result.step_input ?? result.input) !== undefined && <EvidenceValue label="Step input" value={result.step_input ?? result.input} />}
        {result.content !== undefined ? (
          <div className="mt-3">
            <h4 className="font-semibold text-primary">Step output</h4>
            <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words border-l-2 border-brand/45 bg-accent px-3 py-2 text-xs leading-5 text-primary">{typeof result.content === 'string' ? result.content : JSON.stringify(result.content, null, 2)}</pre>
          </div>
        ) : <p className="mt-2 text-muted">Step output unavailable.</p>}
        <EvidenceValue label="Full step evidence" value={result} />
      </div>
    ))}
  </section>
}
