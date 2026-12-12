'use client'

import { useExtension } from '@/hooks/useExtension'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  parseAsInteger,
  parseAsString,
  parseAsStringEnum,
  useQueryState,
  useQueryStates
} from 'nuqs'
import {
  Activity,
  ChartNoAxesCombined,
  Database,
  GitCompareArrows,
  ListChecks,
  RefreshCw
} from 'lucide-react'

import {
  getMetricsAPI,
  getSessionDatabaseOptionsAPI,
  getTraceDetailsAPI,
  getTracesAPI,
  getTraceSessionStatsAPI
} from '@/api/os'
import MetricsDashboard from '@/components/observability/MetricsDashboard'
import { SaveViewButton } from '@/views/SavedViews'
import { useSearchDatabase, useSearchIndex } from '@/search/useSearchIndex'
import { sourceStatus } from '@/search/useActivityIndex'
import TraceWorkbench from '@/components/observability/TraceWorkbench'
import EvaluationPanel from '@/components/observability/EvaluationPanel'
import ExperimentComparePanel from '@/components/observability/ExperimentComparePanel'
import { ObserveTabPanel, ObserveTabs } from '@/components/observability/ObserveTabs'
import { Button } from '@/components/ui/button'
import { useStore } from '@/store'
import BackToOperations from '../control/BackToOperations'
import BackToComparison from '../runs/BackToComparison'
import styles from './observe.module.css'
import {
  MetricsResponse,
  TraceDetail,
  TraceNode,
  TracePage,
  TraceSessionStatsPage
} from '@/types/os'

const OBSERVABILITY_TABS = [
  { id: 'traces', label: 'Traces', Icon: Activity },
  { id: 'metrics', label: 'Metrics', Icon: ChartNoAxesCombined },
  { id: 'evals', label: 'Evaluations', Icon: ListChecks }
] as const
const EVALUATION_TABS = [
  { id: 'native', label: 'AgentOS Evaluations', Icon: ListChecks },
  { id: 'experiments', label: 'Langfuse A/B Comparison', Icon: GitCompareArrows }
] as const
const PAGE_SIZE = 10
const TRACE_QUERY = {
  trace_page: parseAsInteger.withDefault(1),
  trace_run_id: parseAsString,
  trace_session_id: parseAsString,
  trace_status: parseAsString,
  exact_record: parseAsString,
  trace_id: parseAsString
}

const getDefaultRange = () => {
  const end = new Date()
  const start = new Date(end)
  start.setUTCDate(start.getUTCDate() - 6)
  const toDateInputValue = (date: Date) => [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, '0'),
    String(date.getUTCDate()).padStart(2, '0')
  ].join('-')
  return {
    start: toDateInputValue(start),
    end: toDateInputValue(end)
  }
}

const ObservabilityExplorer = () => {
  const hasExperiments = useExtension('experiments')
  const { selectedEndpoint, authVersion, authToken, isEndpointActive } = useStore()
  const [dbId, setDbId] = useQueryState('db_id')
  const [view, setView] = useQueryState(
    'observability_view',
    parseAsStringEnum(OBSERVABILITY_TABS.map((tab) => tab.id)).withDefault('traces').withOptions({ history: 'push' })
  )
  const [evaluationSource, setEvaluationSource] = useQueryState(
    'eval_source',
    parseAsStringEnum(EVALUATION_TABS.map((tab) => tab.id)).withOptions({ history: 'push' })
  )
  const [experimentA] = useQueryState('experiment_a')
  const [experimentB] = useQueryState('experiment_b')
  const source = evaluationSource || (experimentA || experimentB ? 'experiments' : 'native')
  const workspaceRef = useRef<HTMLElement>(null)
  const activePanel = view === 'evals' ? source : view
  const [{
    trace_page: pageQuery,
    trace_run_id: runQuery,
    trace_session_id: sessionQuery,
    trace_status: statusQuery,
    exact_record: exactRecord,
    trace_id: traceQuery
  }, setTraceQuery] = useQueryStates(TRACE_QUERY, { history: 'push' })
  const [evaluationPageQuery, setEvaluationPageQuery] = useQueryState('eval_page', parseAsInteger.withDefault(1))
  const [evaluationRunQuery, setEvaluationRunQuery] = useQueryState('eval_run_id', parseAsString)
  const defaultRange = getDefaultRange()
  const [{
    metrics_start: metricsStartQuery,
    metrics_end: metricsEndQuery,
    metrics_table: metricsTableQuery
  }, setMetricsQuery] = useQueryStates({
    metrics_start: parseAsString,
    metrics_end: parseAsString,
    metrics_table: parseAsString
  }, { history: 'push' })
  const page = Math.max(1, pageQuery || 1)

  const [runFilter, setRunFilter] = useState(runQuery || '')
  const [sessionFilter, setSessionFilter] = useState(sessionQuery || '')
  const [statusFilter, setStatusFilter] = useState(statusQuery || '')
  const [metricsStartInput, setMetricsStartInput] = useState(metricsStartQuery || defaultRange.start)
  const [metricsEndInput, setMetricsEndInput] = useState(metricsEndQuery || defaultRange.end)
  const [metricsTableInput, setMetricsTableInput] = useState(metricsTableQuery || '')
  const [databaseIds, setDatabaseIds] = useState<string[]>([])
  const [databaseLoading, setDatabaseLoading] = useState(true)
  const [databaseError, setDatabaseError] = useState<string | null>(null)
  const [traces, setTraces] = useState<TracePage | null>(null)
  const [tracesScope, setTracesScope] = useState('')
  const [tracesLoading, setTracesLoading] = useState(false)
  const [tracesError, setTracesError] = useState<string | null>(null)
  const [sessionStats, setSessionStats] = useState<TraceSessionStatsPage | null>(null)
  const [sessionStatsError, setSessionStatsError] = useState<string | null>(null)
  const [statsScope, setStatsScope] = useState('')
  const [traceDetail, setTraceDetail] = useState<TraceDetail | TraceNode | null>(null)
  const [detailScope, setDetailScope] = useState('')
  const [traceDetailLoading, setTraceDetailLoading] = useState(false)
  const [traceDetailError, setTraceDetailError] = useState<string | null>(null)
  const [metrics, setMetrics] = useState<MetricsResponse | null>(null)
  const [metricsScope, setMetricsScope] = useState('')
  const [metricsLoading, setMetricsLoading] = useState(false)
  const [metricsError, setMetricsError] = useState<string | null>(null)
  const [metricsRangeError, setMetricsRangeError] = useState<string | null>(null)
  const [metricsRetryKey, setMetricsRetryKey] = useState(0)
  const [refreshKey, setRefreshKey] = useState(0)
  const [tracesRetry, setTracesRetry] = useState(0)
  const [statsRetry, setStatsRetry] = useState(0)
  const [detailRetry, setDetailRetry] = useState(0)

  const listScope = JSON.stringify([selectedEndpoint, authVersion, isEndpointActive, view, dbId, runQuery, sessionQuery, statusQuery, page, refreshKey, tracesRetry])
  const currentStatsScope = JSON.stringify([selectedEndpoint, authVersion, isEndpointActive, view, dbId, refreshKey, statsRetry])
  const currentDetailScope = JSON.stringify([selectedEndpoint, authVersion, isEndpointActive, view, exactRecord, traceQuery, dbId, runQuery, sessionQuery, statusQuery, refreshKey, detailRetry])

  useLayoutEffect(() => {
    if (workspaceRef.current) workspaceRef.current.scrollTop = 0
  }, [activePanel])

  useEffect(() => {
    setMetricsTableInput(metricsTableQuery || '')
  }, [metricsTableQuery])

  const appliedStartDate = metricsStartQuery || defaultRange.start
  const appliedEndDate = metricsEndQuery || defaultRange.end
  const currentMetricsScope = JSON.stringify([selectedEndpoint, authVersion, isEndpointActive, view, dbId, appliedStartDate, appliedEndDate, metricsTableQuery, metricsRetryKey, refreshKey])

  useEffect(() => {
    if (!isEndpointActive) {
      setDatabaseIds([])
      setDatabaseError(null)
      setDatabaseLoading(false)
      return
    }
    const controller = new AbortController()
    setDatabaseLoading(true)
    setDatabaseError(null)
    getSessionDatabaseOptionsAPI(selectedEndpoint, authToken, controller.signal)
      .then((ids) => {
        if (!controller.signal.aborted) setDatabaseIds(ids)
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setDatabaseError(reason instanceof Error ? reason.message : 'Unable to load databases.')
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setDatabaseLoading(false)
      })
    return () => controller.abort()
  }, [selectedEndpoint, authToken, isEndpointActive, refreshKey])

  useEffect(() => {
    setRunFilter(runQuery || '')
    setSessionFilter(sessionQuery || '')
    setStatusFilter(statusQuery || '')
  }, [runQuery, sessionQuery, statusQuery])

  useEffect(() => {
    setMetricsStartInput(metricsStartQuery || getDefaultRange().start)
    setMetricsEndInput(metricsEndQuery || getDefaultRange().end)
  }, [metricsStartQuery, metricsEndQuery])

  useEffect(() => {
    if (!isEndpointActive || view !== 'traces') {
      setTracesLoading(false)
      return
    }
    const controller = new AbortController()
    setTracesScope(listScope)
    setTracesLoading(true)
    setTracesError(null)
    setTraces(null)
    getTracesAPI(
      selectedEndpoint,
      {
        dbId: dbId || undefined,
        runId: runQuery || undefined,
        sessionId: sessionQuery || undefined,
        status: statusQuery || undefined,
        page,
        limit: PAGE_SIZE
      },
      authToken,
      controller.signal
    )
      .then((response) => {
        if (controller.signal.aborted) return
        const containsOtherTrace = response.data.some(trace =>
          (dbId && 'db_id' in trace && trace.db_id !== dbId) ||
          (runQuery && trace.run_id !== runQuery) ||
          (sessionQuery && trace.session_id !== sessionQuery) ||
          (statusQuery && (trace.status?.toUpperCase() || 'UNSET') !== statusQuery.toUpperCase())
        )
        if (containsOtherTrace) {
          setTracesError('AgentOS returned traces outside the selected filters.')
          return
        }
        setTraces(response)
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setTracesError(reason instanceof Error ? reason.message : 'Unable to load AgentOS traces.')
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setTracesLoading(false)
      })
    return () => controller.abort()
  }, [selectedEndpoint, authToken, isEndpointActive, view, dbId, runQuery, sessionQuery, statusQuery, page, refreshKey, listScope])

  useEffect(() => {
    if (!isEndpointActive || view !== 'traces') {
      setSessionStats(null)
      setSessionStatsError(null)
      return
    }
    const controller = new AbortController()
    setStatsScope(currentStatsScope)
    setSessionStatsError(null)
    setSessionStats(null)
    getTraceSessionStatsAPI(selectedEndpoint, dbId || undefined, authToken, controller.signal)
      .then((response) => {
        if (!controller.signal.aborted) setSessionStats(response)
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setSessionStatsError(reason instanceof Error ? reason.message : 'Unable to load session trace summary.')
        }
      })
    return () => controller.abort()
  }, [selectedEndpoint, authToken, isEndpointActive, view, dbId, refreshKey, statsRetry, currentStatsScope])

  useEffect(() => {
    if (!isEndpointActive || view !== 'traces' || !traceQuery) {
      setTraceDetail(null)
      setTraceDetailError(null)
      setTraceDetailLoading(false)
      return
    }
    const controller = new AbortController()
    setDetailScope(currentDetailScope)
    setTraceDetailLoading(true)
    setTraceDetailError(null)
    setTraceDetail(null)
    getTraceDetailsAPI(
      selectedEndpoint,
      traceQuery,
      dbId || undefined,
      runQuery || undefined,
      authToken,
      controller.signal
    )
      .then((detail) => {
        if (controller.signal.aborted) return
        if (
          (exactRecord === '1' && !('trace_id' in detail)) ||
          (dbId && 'db_id' in detail && detail.db_id !== dbId) ||
          ('trace_id' in detail && (
            detail.trace_id !== traceQuery ||
            (runQuery && detail.run_id !== runQuery) ||
            (sessionQuery && detail.session_id !== sessionQuery) ||
            (statusQuery && (detail.status?.toUpperCase() || 'UNSET') !== statusQuery.toUpperCase())
          ))
        ) {
          setTraceDetailError('AgentOS returned a different trace than the selected trace or filters.')
          return
        }
        setTraceDetail(detail)
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setTraceDetailError(reason instanceof Error ? reason.message : 'Unable to load trace detail.')
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setTraceDetailLoading(false)
      })
    return () => controller.abort()
  }, [selectedEndpoint, authToken, isEndpointActive, view, exactRecord, traceQuery, dbId, runQuery, sessionQuery, statusQuery, refreshKey, detailRetry, currentDetailScope])

  useEffect(() => {
    if (!isEndpointActive || view !== 'metrics') {
      setMetricsScope('')
      setMetricsLoading(false)
      return
    }
    setMetricsScope(currentMetricsScope)
    if (metricsTableQuery && !dbId) {
      setMetrics(null)
      setMetricsError('Select a specific database before choosing a table.')
      setMetricsLoading(false)
      return
    }
    const controller = new AbortController()
    setMetricsLoading(true)
    setMetricsError(null)
    setMetrics(null)
    getMetricsAPI(
      selectedEndpoint,
      {
        dbId: dbId || undefined,
        table: metricsTableQuery || undefined,
        startingDate: appliedStartDate,
        endingDate: appliedEndDate
      },
      authToken,
      controller.signal
    )
      .then((response) => {
        if (!controller.signal.aborted) setMetrics(response)
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setMetricsError(reason instanceof Error ? reason.message : 'Unable to load AgentOS metrics.')
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setMetricsLoading(false)
      })
    return () => controller.abort()
  }, [selectedEndpoint, authToken, isEndpointActive, view, dbId, appliedStartDate, appliedEndDate, metricsTableQuery, currentMetricsScope])

  const retryCurrentView = () => setRefreshKey((value) => value + 1)
  useSearchDatabase(dbId)
  const indexedDetail = detailScope === currentDetailScope && traceDetail && 'trace_id' in traceDetail
    ? traceDetail : null
  const indexedTraces = tracesScope === listScope ? traces?.data ?? [] : []
  useSearchIndex('trace', [...indexedTraces, ...(indexedDetail ? [indexedDetail] : [])].map((item) => ({
    id: item.trace_id, run: item.run_id, session: item.session_id
  })), {
    db: dbId, currentId: indexedDetail?.trace_id,
    status: view !== 'traces' ? 'idle' : sourceStatus(tracesScope !== listScope || tracesLoading, tracesError)
  })
  const applyTraceFilters = () => {
    void setTraceQuery({
      trace_run_id: runFilter.trim() || null,
      trace_session_id: sessionFilter.trim() || null,
      trace_status: statusFilter || null,
      trace_page: 1,
      exact_record: null, trace_id: null
    })
  }
  const clearTraceFilters = () => {
    setRunFilter('')
    setSessionFilter('')
    setStatusFilter('')
    void setTraceQuery({
      trace_run_id: null,
      trace_session_id: null,
      trace_status: null,
      trace_page: 1,
      exact_record: null, trace_id: null
    })
  }
  const applyMetricsRange = (start = metricsStartInput, end = metricsEndInput) => {
    const table = metricsTableInput.trim()
    if (table && !dbId) {
      setMetricsRangeError('Select a specific database before choosing a table.')
      return
    }
    if (!start || !end || start > end) {
      setMetricsRangeError('Choose a valid date range. The ending date must be on or after the starting date.')
      return
    }
    setMetricsRangeError(null)
    if (start === appliedStartDate && end === appliedEndDate && table === (metricsTableQuery || '')) {
      setMetricsRetryKey((value) => value + 1)
      return
    }
    setMetricsStartInput(start)
    setMetricsEndInput(end)
    void setMetricsQuery({ metrics_start: start, metrics_end: end, metrics_table: table || null })
  }

  const availableDatabaseIds = Array.from(
    new Set([...databaseIds, ...(dbId ? [dbId] : [])])
  ).sort((left, right) => left.localeCompare(right))
  const activeDbLabel = dbId || 'AgentOS default'
  const chooseDatabase = (next: string) => {
    void setDbId(next || null)
    void setTraceQuery({ trace_page: 1, exact_record: null, trace_id: null })
    void setEvaluationPageQuery(1)
    void setEvaluationRunQuery(null)
    void setMetricsQuery({ metrics_table: null }, { history: 'replace' })
    setMetricsRangeError(null)
    setMetricsTableInput('')
  }

  return (
    <main
      ref={workspaceRef}
      className={`${styles.workspace} min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto bg-background`}
    >
      <div className={styles.content}>
        <div className="sticky top-0 z-10 bg-background pt-4 lg:pt-6">
          <header className="mb-4 flex min-w-0 flex-wrap items-end justify-between gap-3">
            <div className="min-w-0 flex-1 basis-56">
              <div className="flex flex-wrap gap-x-4">
                <BackToOperations db={dbId} />
                {view === 'traces' && <BackToComparison db={dbId} session={sessionQuery} run={runQuery} />}
              </div>
              <h1 className="text-primary">Observability</h1>
              <p className="mt-1.5 text-sm text-muted">Inspect traces, review metrics, and compare evaluation results.</p>
            </div>
            {(view === 'traces' || view === 'metrics') && <SaveViewButton />}
            <div className={`${styles.scope} flex min-w-0 items-end gap-2`}>
              <label className="block min-w-0 flex-1 text-xs font-medium text-muted">
                <span className="flex items-center gap-1.5"><Database className="size-3.5" aria-hidden="true" />AgentOS Database</span>
                <select
                  value={dbId || ''}
                  disabled={databaseLoading}
                  onChange={(event) => chooseDatabase(event.target.value)}
                  className="mt-1 h-9 w-full min-w-0 rounded-md border border-input bg-card px-3 text-xs text-primary"
                >
                  <option value="">AgentOS default</option>
                  {availableDatabaseIds.map((id) => <option key={id} value={id}>{id}</option>)}
                </select>
              </label>
              <Button type="button" variant="outline" size="sm" onClick={retryCurrentView}>
                <RefreshCw className="size-3.5" aria-hidden="true" /> Refresh
              </Button>
            </div>
          </header>
          <ObserveTabs
            id="observe"
            label="Observability views"
            tabs={OBSERVABILITY_TABS}
            selected={view}
            onSelect={(next) => { if (next !== view) void setView(next) }}
          />
        </div>
        <div className="min-w-0 space-y-3 pb-6 pt-4">
          {databaseError && (
            <p role="status" className="break-words text-xs text-muted">
              Database list unavailable. Current scope: {activeDbLabel}. {databaseError}
            </p>
          )}
          {!isEndpointActive && (
            <p className="rounded-xl border border-border bg-card p-5 text-sm text-muted">Connect to AgentOS to load observability data.</p>
          )}
          <ObserveTabPanel id="observe" value="traces" active={view === 'traces'}>
            {isEndpointActive && (
              <TraceWorkbench
                page={tracesScope === listScope ? traces : null}
                loading={tracesScope !== listScope || tracesLoading}
                error={tracesScope === listScope ? tracesError : null}
                selectedTraceId={traceQuery || ''}
                onSelectTrace={(traceId) => void setTraceQuery({ exact_record: null, trace_id: traceId })}
                runFilter={runFilter}
                onRunFilterChange={setRunFilter}
                sessionFilter={sessionFilter}
                onSessionFilterChange={setSessionFilter}
                statusFilter={statusFilter}
                onStatusFilterChange={setStatusFilter}
                onApplyFilters={applyTraceFilters}
                onClearFilters={clearTraceFilters}
                onPageChange={(nextPage) => void setTraceQuery({ trace_page: nextPage, exact_record: null, trace_id: null })}
                onRetry={() => setTracesRetry(value => value + 1)}
                sessionStats={statsScope === currentStatsScope ? sessionStats : null}
                statsError={statsScope === currentStatsScope ? sessionStatsError : null}
                onRetryStats={() => setStatsRetry(value => value + 1)}
                detail={detailScope === currentDetailScope ? traceDetail : null}
                detailLoading={!!traceQuery && (detailScope !== currentDetailScope || traceDetailLoading)}
                detailError={detailScope === currentDetailScope ? traceDetailError : null}
                onRetryDetail={() => setDetailRetry(value => value + 1)}
                dbId={dbId || ''}
                appliedRun={runQuery || ''}
                appliedSession={sessionQuery || ''}
                appliedStatus={statusQuery || ''}
                onRemoveFilter={(filter) => {
                  void setTraceQuery({
                    ...(filter === 'run' && { trace_run_id: null }),
                    ...(filter === 'session' && { trace_session_id: null }),
                    ...(filter === 'status' && { trace_status: null }),
                    trace_page: 1,
                    exact_record: null, trace_id: null
                  })
                }}
              />
            )}
          </ObserveTabPanel>
          <ObserveTabPanel id="observe" value="metrics" active={view === 'metrics'}>
            {isEndpointActive && (
              <MetricsDashboard
                result={metricsScope === currentMetricsScope ? metrics : null}
                dbId={dbId}
                refreshKey={refreshKey}
                loading={metricsScope !== currentMetricsScope || metricsLoading}
                error={metricsScope === currentMetricsScope ? metricsError : null}
                rangeError={metricsRangeError}
                startDate={metricsStartInput}
                endDate={metricsEndInput}
                appliedStartDate={appliedStartDate}
                appliedEndDate={appliedEndDate}
                tableInput={metricsTableInput}
                tableName={metricsTableQuery || ''}
                onStartDateChange={setMetricsStartInput}
                onEndDateChange={setMetricsEndInput}
                onTableInputChange={setMetricsTableInput}
                onApplyRange={applyMetricsRange}
                onRetry={() => setMetricsRetryKey((value) => value + 1)}
              />
            )}
          </ObserveTabPanel>
          <ObserveTabPanel id="observe" value="evals" active={view === 'evals'}>
            <div className="mb-4">
              <ObserveTabs
                id="evaluation"
                label="Evaluation sources"
                tabs={EVALUATION_TABS.filter(tab => hasExperiments || tab.id !== 'experiments')}
                selected={source}
                onSelect={(next) => { if (next !== source) void setEvaluationSource(next) }}
              />
            </div>
            <ObserveTabPanel id="evaluation" value="native" active={source === 'native'}>
              {isEndpointActive && (
                <EvaluationPanel
                  dbId={dbId}
                  refreshKey={refreshKey}
                  isEndpointActive={isEndpointActive}
                  pageQuery={Math.max(1, evaluationPageQuery || 1)}
                  setPageQuery={setEvaluationPageQuery}
                  runIdQuery={evaluationRunQuery}
                  setRunIdQuery={setEvaluationRunQuery}
                  onRetry={retryCurrentView}
                />
              )}
            </ObserveTabPanel>
            <ObserveTabPanel id="evaluation" value="experiments" active={source === 'experiments'}>
              {!hasExperiments ? <p>Experiment comparison requires the optional experiments endpoints. Choose native evaluations to continue.</p> : isEndpointActive && <ExperimentComparePanel refreshKey={refreshKey} />}
            </ObserveTabPanel>
          </ObserveTabPanel>
        </div>
      </div>
    </main>
  )
}

export default ObservabilityExplorer
