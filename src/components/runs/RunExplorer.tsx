'use client'

import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Activity, AlertCircle, ChevronLeft, ChevronRight, Clock3, History, RefreshCw, Workflow as WorkflowIcon } from 'lucide-react'
import { parseAsInteger, parseAsString, useQueryState, useQueryStates } from 'nuqs'

import {
  getAllSessionsAPI,
  getWorkflowSessionsAPI,
  getSessionComponentsAPI,
  getSessionDatabaseOptionsAPI,
  getSessionRunAPI,
  getSessionCompactionsAPI,
  getSessionRunsAPI
} from '@/api/os'
import { Button } from '@/components/ui/button'
import { useStore } from '@/store'
import {
  Pagination,
  SessionComponentOption,
  SessionComponentType,
  SessionEntry,
  SessionCompactionRecord,
  SessionRunRecord,
  WorkflowStepResult
} from '@/types/os'

const PAGE_SIZE = 5
const RUN_STATUS_VALUES = [
  'CANCELLED',
  'COMPLETED',
  'ERROR',
  'PAUSED',
  'PENDING',
  'REGENERATED',
  'RUNNING'
]

const normalizeRunStatus = (value: string) => {
  const normalized = value.trim().toUpperCase()
  return RUN_STATUS_VALUES.includes(normalized) ? normalized : null
}

const formatPayload = (value: unknown) =>
  typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? 'Not returned'

const workItemForRun = (run?: SessionRunRecord | null) => {
  const input = run?.run_input
  if (typeof input !== 'object' || input === null || !('work_item' in input)) return null
  return typeof input.work_item === 'string' && input.work_item.trim()
    ? input.work_item
    : null
}

const formatTimestamp = (timestamp?: number) => {
  if (!timestamp) return 'Time not recorded'
  const milliseconds = timestamp < 1_000_000_000_000 ? timestamp * 1000 : timestamp
  const date = new Date(milliseconds)
  return Number.isNaN(date.getTime()) ? 'Unknown time' : date.toLocaleString()
}

const toDateTimeInputValue = (value: string | null) => {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
  return localDate.toISOString().slice(0, 16)
}

const toUtcIsoString = (value: string) => {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

const componentTypeLabel: Record<SessionComponentType, string> = {
  agent: 'Agent',
  team: 'Team',
  workflow: 'Workflow'
}

const countValue = (value: unknown) => {
  if (Array.isArray(value)) return String(value.length)
  return value === undefined || value === null ? 'Not returned' : 'Returned'
}

const disclosureLabel = (label: string, value: unknown) =>
  Array.isArray(value) ? `${label} · ${value.length}` : label

const statusTone = (status?: string) => {
  const normalized = status?.toUpperCase() || ''
  if (normalized === 'COMPLETED' || normalized === 'SUCCESS') {
    return 'border-positive/30 bg-positive/10 text-positive'
  }
  if (normalized === 'FAILED' || normalized === 'ERROR') {
    return 'border-destructive/30 bg-destructive/10 text-destructive'
  }
  if (normalized === 'CANCELLED' || normalized === 'CANCELED') {
    return 'border-primary/20 bg-primary/5 text-muted'
  }
  return 'border-primary/20 bg-primary/5 text-primary'
}

const StatusBadge = ({ status }: { status?: string }) => (
  <span
    className={`inline-flex max-w-full items-center rounded-full border px-2 py-1 text-[10px] font-medium uppercase tracking-wide ${statusTone(status)}`}
  >
    {status || 'UNKNOWN'}
  </span>
)

const ErrorState = ({
  message,
  onRetry
}: {
  message: string
  onRetry: () => void
}) => (
  <div className="flex min-w-0 flex-col items-start gap-3 rounded-xl border border-destructive/20 bg-destructive/5 p-4">
    <div className="flex min-w-0 items-start gap-2 text-sm text-destructive">
      <AlertCircle className="mt-0.5 size-4 shrink-0" />
      <span className="break-words">{message}</span>
    </div>
    <Button type="button" variant="outline" size="sm" onClick={onRetry}>
      <RefreshCw className="size-3.5" />
      Retry
    </Button>
  </div>
)

const JsonDisclosure = ({
  label,
  value
}: {
  label: string
  value: unknown
}) => (
  <details className="min-w-0 rounded-xl border border-primary/10 bg-background">
    <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-primary">
      {label}
    </summary>
    <pre className="max-h-[28rem] min-w-0 overflow-auto whitespace-pre-wrap break-words border-t border-primary/10 p-3 font-mono text-[10px] leading-5 text-muted">
      {formatPayload(value)}
    </pre>
  </details>
)

const stepStatus = (step: WorkflowStepResult) => {
  if (step.error) return 'FAILED'
  if (step.is_paused) return 'PAUSED'
  if (step.stop) return 'STOPPED'
  if (step.success === true) return 'COMPLETED'
  if (step.success === false) return 'FAILED'
  return 'RECORDED'
}

const nestedStepResults = (step: WorkflowStepResult): WorkflowStepResult[] =>
  Array.isArray(step.steps) ? step.steps as WorkflowStepResult[] : []

const flattenWorkflowStepResults = (steps?: WorkflowStepResult[] | null) => {
  const results: Array<{ step: WorkflowStepResult; path: string; depth: number }> = []
  const visit = (items: WorkflowStepResult[], parentPath = '', depth = 0) => {
    items.forEach((step, index) => {
      const path = parentPath ? `${parentPath}.${index + 1}` : String(index + 1)
      results.push({ step, path, depth })
      visit(nestedStepResults(step), path, depth + 1)
    })
  }
  visit(steps || [])
  return results
}

const formatRunUsage = (metrics?: Record<string, unknown> | null) => {
  const readMetric = (...keys: string[]) => {
    const value = keys.map((key) => metrics?.[key]).find(
      (candidate) => typeof candidate === 'number' && Number.isFinite(candidate)
    )
    return typeof value === 'number' ? value.toLocaleString() : null
  }
  const input = readMetric('input_tokens', 'prompt_tokens')
  const output = readMetric('output_tokens', 'completion_tokens')
  const total = readMetric('total_tokens')
  const parts = [
    input ? `${input} input` : null,
    output ? `${output} output` : null,
    total ? `${total} total` : null
  ].filter(Boolean)
  return parts.length ? parts.join(' · ') : 'Not returned'
}

const STEP_OUTCOME_ORDER = ['COMPLETED', 'FAILED', 'PAUSED', 'STOPPED', 'RECORDED']

const summarizeStepOutcomes = (steps?: WorkflowStepResult[] | null) => {
  const allSteps = flattenWorkflowStepResults(steps).map(({ step }) => step)
  if (!allSteps.length) return 'No results'
  const counts = new Map<string, number>()
  allSteps.forEach((step) => counts.set(stepStatus(step), (counts.get(stepStatus(step)) || 0) + 1))
  const outcomes = STEP_OUTCOME_ORDER.flatMap((status) => {
    const count = counts.get(status)
    return count ? [`${count} ${status.toLocaleLowerCase()}`] : []
  })
  return `${allSteps.length} total · ${outcomes.join(' · ')}`
}

const RunExplorer = () => {
  const { selectedEndpoint, authToken, isEndpointActive, setActiveView } = useStore()
  const [dbId, setDbId] = useQueryState('db_id')
  const [sessionTypeQuery, setSessionTypeQuery] = useQueryState('session_type')
  const componentType: SessionComponentType =
    sessionTypeQuery === 'agent' ||
    sessionTypeQuery === 'team' ||
    sessionTypeQuery === 'workflow'
      ? sessionTypeQuery
      : 'workflow'
  const [componentIdQuery, setComponentIdQuery] = useQueryState('component_id')
  const selectedComponentId = componentIdQuery || ''
  const [page, setPage] = useQueryState(
    'runs_page',
    parseAsInteger.withDefault(1)
  )
  const [selectedSessionId, setSelectedSessionId] = useQueryState('session_id')
  const [selectedRunId, setSelectedRunId] = useQueryState('run_id')
  const [createdAfterQuery, setCreatedAfterQuery] = useQueryState('runs_created_after', parseAsString)
  const [createdBeforeQuery, setCreatedBeforeQuery] = useQueryState('runs_created_before', parseAsString)
  const [runStatusQuery, setRunStatusQuery] = useQueryState('runs_status', parseAsString)
  const [, setTraceQuery] = useQueryStates(
    {
      view: parseAsString,
      observability_view: parseAsString,
      db_id: parseAsString,
      trace_page: parseAsInteger.withDefault(1),
      trace_run_id: parseAsString,
      trace_session_id: parseAsString,
      trace_status: parseAsString,
      trace_id: parseAsString
    },
    { history: 'push' }
  )
  const [, setWorkflowRunQuery] = useQueryStates(
    {
      view: parseAsString,
      factory_kind: parseAsString,
      factory_id: parseAsString,
      db_id: parseAsString,
      session_id: parseAsString,
      run_id: parseAsString
    },
    { history: 'push' }
  )
  const [components, setComponents] = useState<SessionComponentOption[]>([])
  const [sessionDatabaseIds, setSessionDatabaseIds] = useState<string[]>([])
  const [sessions, setSessions] = useState<SessionEntry[]>([])
  const [pagination, setPagination] = useState<Pagination | null>(null)
  const [runs, setRuns] = useState<SessionRunRecord[]>([])
  const [compactions, setCompactions] = useState<SessionCompactionRecord[]>([])
  const [runDetailsResult, setRunDetailsResult] = useState<{
    key: string
    run: SessionRunRecord
  } | null>(null)
  const [componentsLoading, setComponentsLoading] = useState(true)
  const [databasesLoading, setDatabasesLoading] = useState(false)
  const [sessionsLoading, setSessionsLoading] = useState(false)
  const [runsLoading, setRunsLoading] = useState(false)
  const [compactionsLoading, setCompactionsLoading] = useState(false)
  const [componentsError, setComponentsError] = useState('')
  const [databasesError, setDatabasesError] = useState('')
  const [sessionsError, setSessionsError] = useState('')
  const [runsError, setRunsError] = useState('')
  const [compactionsError, setCompactionsError] = useState('')
  const [runDetailsFailure, setRunDetailsFailure] = useState<{
    key: string
    message: string
  } | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const [runsRetry, setRunsRetry] = useState(0)
  const [runDetailsRetry, setRunDetailsRetry] = useState(0)
  const [compactionsRetry, setCompactionsRetry] = useState(0)
  const [createdAfterInput, setCreatedAfterInput] = useState('')
  const [createdBeforeInput, setCreatedBeforeInput] = useState('')
  const [runStatusInput, setRunStatusInput] = useState('')
  const [runFilterError, setRunFilterError] = useState('')
  const [componentsLoadedKey, setComponentsLoadedKey] = useState('')
  const [sessionsLoadedKey, setSessionsLoadedKey] = useState('')
  const [runsLoadedKey, setRunsLoadedKey] = useState('')
  const componentsRequestKey = `${selectedEndpoint}|${componentType}`
  const sessionsQueryKey = `${componentsRequestKey}|${selectedComponentId}|${dbId || ''}|${page}`
  const priorSessionsQueryKey = useRef(sessionsQueryKey)
  const workflowSessionLookupId = useRef(selectedSessionId)
  if (priorSessionsQueryKey.current !== sessionsQueryKey) {
    priorSessionsQueryKey.current = sessionsQueryKey
    workflowSessionLookupId.current = selectedSessionId
  }
  const runDetailsKey = JSON.stringify([
    componentsRequestKey, selectedComponentId, dbId, selectedSessionId, selectedRunId, authToken
  ])
  const runDetails = runDetailsResult?.key === runDetailsKey ? runDetailsResult.run : null
  const runDetailsError = runDetailsFailure?.key === runDetailsKey ? runDetailsFailure.message : ''
  const runsQueryKey = JSON.stringify([
    componentsRequestKey, selectedComponentId, dbId, selectedSessionId,
    createdAfterQuery, createdBeforeQuery, runStatusQuery
  ])
  const hasActiveRunFilters = Boolean(createdAfterQuery || createdBeforeQuery || runStatusQuery)
  const invalidCreatedAfterQuery = Boolean(
    createdAfterQuery && !toDateTimeInputValue(createdAfterQuery)
  )
  const invalidCreatedBeforeQuery = Boolean(
    createdBeforeQuery && !toDateTimeInputValue(createdBeforeQuery)
  )
  const unsupportedRunStatusQuery = Boolean(runStatusQuery && !normalizeRunStatus(runStatusQuery))
  const selectedComponent = components.find(
    (component) => component.id === selectedComponentId
  )
  const selectedSession = sessionsLoadedKey === sessionsQueryKey
    ? sessions.find((session) => session.session_id === selectedSessionId)
    : undefined
  const selectedSessionType: SessionComponentType =
    selectedSession?.session_type === 'agent' || selectedSession?.session_type === 'team'
      ? selectedSession.session_type
      : componentType
  const currentRuns = runsLoadedKey === runsQueryKey ? runs : []
  const componentNotFound =
    Boolean(selectedComponentId) &&
    componentsLoadedKey === componentsRequestKey &&
    !componentsError &&
    !selectedComponent
  const sessionNotFound =
    Boolean(selectedSessionId) &&
    sessionsLoadedKey === sessionsQueryKey &&
    !sessionsError &&
    !selectedSession
  const directRunLookup = Boolean(
    selectedComponent &&
    selectedSessionId &&
    selectedRunId &&
    !selectedSession &&
    !sessionsLoading &&
    sessionsLoadedKey === sessionsQueryKey
  )
  const runDetailLookupReady = Boolean(selectedSession) || directRunLookup

  useEffect(() => {
    if (!sessionTypeQuery) void setSessionTypeQuery('workflow')
    else if (!['agent', 'team', 'workflow'].includes(sessionTypeQuery)) {
      void setSessionTypeQuery('workflow')
    }
  }, [sessionTypeQuery, setSessionTypeQuery])

  useEffect(() => {
    setCreatedAfterInput(toDateTimeInputValue(createdAfterQuery))
    setCreatedBeforeInput(toDateTimeInputValue(createdBeforeQuery))
    setRunStatusInput(runStatusQuery || '')

    if (invalidCreatedAfterQuery || invalidCreatedBeforeQuery) {
      setRunFilterError('An invalid run date filter was removed from the URL.')
      if (invalidCreatedAfterQuery) void setCreatedAfterQuery(null)
      if (invalidCreatedBeforeQuery) void setCreatedBeforeQuery(null)
    }
  }, [createdAfterQuery, createdBeforeQuery, runStatusQuery, invalidCreatedAfterQuery, invalidCreatedBeforeQuery, setCreatedAfterQuery, setCreatedBeforeQuery])

  useEffect(() => {
    if (!runStatusQuery) return
    const normalizedStatus = normalizeRunStatus(runStatusQuery)
    if (normalizedStatus && normalizedStatus !== runStatusQuery) {
      void setRunStatusQuery(normalizedStatus)
    }
  }, [runStatusQuery, setRunStatusQuery])

  useEffect(() => {
    const controller = new AbortController()
    setComponents([])
    setComponentsLoadedKey('')
    setComponentsError('')
    setComponentsLoading(true)

    if (!isEndpointActive) {
      setComponentsLoading(false)
      return () => controller.abort()
    }

    getSessionComponentsAPI(
      selectedEndpoint,
      componentType,
      authToken,
      controller.signal
    )
      .then((items) => {
        if (controller.signal.aborted) return
        setComponents(items)
        setComponentsLoadedKey(componentsRequestKey)
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setComponentsError(
            error instanceof Error
              ? error.message
              : `Unable to load ${componentTypeLabel[componentType].toLowerCase()}s.`
          )
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setComponentsLoading(false)
      })

    return () => controller.abort()
  }, [selectedEndpoint, authToken, isEndpointActive, componentType, componentsRequestKey, refreshKey])

  useEffect(() => {
    if (
      !isEndpointActive ||
      componentsLoading ||
      componentsLoadedKey !== componentsRequestKey ||
      componentsError ||
      selectedComponentId ||
      components.length === 0
    ) {
      return
    }
    void setComponentIdQuery(components[0].id)
  }, [components, componentsError, componentsLoadedKey, componentsLoading, componentsRequestKey, isEndpointActive, selectedComponentId, setComponentIdQuery])

  useEffect(() => {
    const controller = new AbortController()
    setSessionDatabaseIds([])
    setDatabasesError('')

    if (!isEndpointActive) {
      setDatabasesLoading(false)
      return () => controller.abort()
    }

    setDatabasesLoading(true)
    getSessionDatabaseOptionsAPI(selectedEndpoint, authToken, controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) setSessionDatabaseIds(items)
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setDatabasesError(
            error instanceof Error ? error.message : 'Unable to load AgentOS databases.'
          )
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setDatabasesLoading(false)
      })

    return () => controller.abort()
  }, [selectedEndpoint, authToken, isEndpointActive, refreshKey])

  useEffect(() => {
    const controller = new AbortController()
    setSessions([])
    setSessionsLoadedKey('')
    setPagination(null)
    setSessionsError('')
    setSessionsLoading(true)

    if (!isEndpointActive || !selectedComponentId || !selectedComponent) {
      setSessionsLoading(false)
      return () => controller.abort()
    }

    (componentType === 'workflow'
      ? getWorkflowSessionsAPI(
          selectedEndpoint,
          selectedComponentId,
          dbId || undefined,
          authToken,
          { page, limit: PAGE_SIZE, signal: controller.signal, selectedSessionId: workflowSessionLookupId.current }
        )
      : getAllSessionsAPI(
          selectedEndpoint,
          componentType,
          selectedComponentId,
          dbId || undefined,
          authToken,
          { page, limit: PAGE_SIZE, signal: controller.signal }
        ))
      .then((response) => {
        if (controller.signal.aborted) return
        setSessions(response.data ?? [])
        setPagination(response.meta)
        if (componentType === 'workflow' && response.meta?.page && response.meta.page !== page) {
          void setPage(response.meta.page)
        }
        setSessionsLoadedKey(sessionsQueryKey)
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setSessionsLoadedKey(sessionsQueryKey)
          setSessionsError(
            error instanceof Error
              ? error.message
              : `Unable to load ${componentTypeLabel[componentType].toLowerCase()} sessions.`
          )
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setSessionsLoading(false)
      })

    return () => controller.abort()
  }, [selectedEndpoint, authToken, dbId, isEndpointActive, componentType, selectedComponentId, selectedComponent, components, page, refreshKey, sessionsQueryKey, setPage])

  useEffect(() => {
    if (
      !isEndpointActive ||
      sessionsLoading ||
      sessionsLoadedKey !== sessionsQueryKey ||
      sessionsError ||
      selectedSessionId ||
      sessions.length === 0
    ) {
      return
    }
    void setSelectedSessionId(sessions[0].session_id)
  }, [isEndpointActive, sessions, sessionsError, sessionsLoadedKey, sessionsLoading, sessionsQueryKey, selectedSessionId, setSelectedSessionId])

  useEffect(() => {
    const controller = new AbortController()
    setRuns([])
    setRunsLoadedKey('')
    setRunsError('')
    setRunsLoading(true)

    if (
      !isEndpointActive ||
      !selectedSessionId ||
      sessionsLoading ||
      !selectedSession ||
      invalidCreatedAfterQuery ||
      invalidCreatedBeforeQuery ||
      unsupportedRunStatusQuery
    ) {
      setRunsLoading(false)
      return () => controller.abort()
    }

    getSessionRunsAPI(
      selectedEndpoint,
      componentType,
      selectedSessionId,
      dbId || undefined,
      authToken,
      controller.signal,
      {
        createdAfter: createdAfterQuery || undefined,
        createdBefore: createdBeforeQuery || undefined,
        status: runStatusQuery || undefined
      }
    )
      .then((items) => {
        if (controller.signal.aborted) return
        setRuns(items)
        setRunsLoadedKey(runsQueryKey)
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setRunsError(
            error instanceof Error
              ? error.message
              : `Unable to load ${componentTypeLabel[componentType].toLowerCase()} runs.`
          )
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setRunsLoading(false)
      })

    return () => controller.abort()
  }, [selectedEndpoint, authToken, dbId, isEndpointActive, componentType, selectedSessionId, selectedSession, sessionsLoading, createdAfterQuery, createdBeforeQuery, invalidCreatedAfterQuery, invalidCreatedBeforeQuery, runStatusQuery, unsupportedRunStatusQuery, refreshKey, runsRetry, runsQueryKey])

  const applyRunFilters = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const createdAfter = toUtcIsoString(createdAfterInput)
    const createdBefore = toUtcIsoString(createdBeforeInput)
    if (createdAfterInput && !createdAfter) {
      setRunFilterError('Enter a valid start date and time.')
      return
    }
    if (createdBeforeInput && !createdBefore) {
      setRunFilterError('Enter a valid end date and time.')
      return
    }
    if (createdAfter && createdBefore && new Date(createdAfter) > new Date(createdBefore)) {
      setRunFilterError('The start date must be earlier than the end date.')
      return
    }

    const runStatus = normalizeRunStatus(runStatusInput)
    if (runStatusInput.trim() && !runStatus) {
      setRunFilterError(`Unsupported status. Use: ${RUN_STATUS_VALUES.join(', ')}.`)
      return
    }

    setRunFilterError('')
    void setCreatedAfterQuery(createdAfter)
    void setCreatedBeforeQuery(createdBefore)
    void setRunStatusQuery(runStatus)
    void setSelectedRunId(null)
  }

  const clearRunFilters = () => {
    setCreatedAfterInput('')
    setCreatedBeforeInput('')
    setRunStatusInput('')
    setRunFilterError('')
    void setCreatedAfterQuery(null)
    void setCreatedBeforeQuery(null)
    void setRunStatusQuery(null)
    void setSelectedRunId(null)
  }

  useEffect(() => {
    const controller = new AbortController()
    setCompactions([])
    setCompactionsError('')
    setCompactionsLoading(true)

    if (!isEndpointActive || !selectedSessionId || sessionsLoading || !selectedSession) {
      setCompactionsLoading(false)
      return () => controller.abort()
    }

    getSessionCompactionsAPI(
      selectedEndpoint,
      selectedSessionType,
      selectedSessionId,
      dbId || undefined,
      authToken,
      controller.signal
    )
      .then((items) => {
        if (!controller.signal.aborted) setCompactions(items)
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setCompactionsError(
            error instanceof Error ? error.message : 'Unable to load session compactions.'
          )
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setCompactionsLoading(false)
      })

    return () => controller.abort()
  }, [selectedEndpoint, authToken, dbId, isEndpointActive, componentType, selectedSessionType, selectedSessionId, selectedSession, sessionsLoading, refreshKey, compactionsRetry])

  useEffect(() => {
    if (
      !isEndpointActive ||
      runsLoading ||
      runsLoadedKey !== runsQueryKey ||
      runsError ||
      selectedRunId ||
      runs.length === 0
    ) {
      return
    }
    void setSelectedRunId(runs[0].run_id)
  }, [isEndpointActive, runs, runsError, runsLoadedKey, runsLoading, runsQueryKey, selectedRunId, setSelectedRunId])

  useEffect(() => {
    const controller = new AbortController()
    setRunDetailsResult(null)
    setRunDetailsFailure(null)

    if (!isEndpointActive || !selectedSessionId || !selectedRunId || !runDetailLookupReady) {
      return () => controller.abort()
    }

    getSessionRunAPI(
      selectedEndpoint,
      componentType,
      selectedSessionId,
      selectedRunId,
      dbId || undefined,
      authToken,
      controller.signal
    )
      .then((run) => {
        if (controller.signal.aborted) return
        if (run.run_id !== selectedRunId) {
          throw new Error('AgentOS returned a different run than the one requested.')
        }
        if (run.session_id && run.session_id !== selectedSessionId) {
          throw new Error('AgentOS returned a run from a different session.')
        }
        const runComponentId =
          componentType === 'agent'
            ? run.agent_id
            : componentType === 'team'
              ? run.team_id
              : run.workflow_id
        if (selectedComponentId && runComponentId && runComponentId !== selectedComponentId) {
          throw new Error('AgentOS returned a run for a different component.')
        }
        setRunDetailsResult({ key: runDetailsKey, run })
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setRunDetailsFailure({
            key: runDetailsKey,
            message: error instanceof Error ? error.message : 'Unable to load run details.'
          })
        }
      })
    return () => controller.abort()
  }, [selectedEndpoint, authToken, dbId, isEndpointActive, componentType, selectedComponentId, selectedSessionId, selectedRunId, runDetailLookupReady, refreshKey, runDetailsRetry, runDetailsKey])

  const databaseIds = Array.from(
    new Set([
      ...sessionDatabaseIds,
      ...components.flatMap((component) => (component.db_id ? [component.db_id] : [])),
      ...(dbId ? [dbId] : [])
    ])
  ).sort((left, right) => left.localeCompare(right))
  const pageCount = Math.max(1, pagination?.total_pages || 1)
  const openRunTraces = (runId: string) => {
    void setTraceQuery({
      view: 'observability',
      observability_view: 'traces',
      db_id: dbId,
      trace_page: 1,
      trace_run_id: runId,
      trace_session_id: null,
      trace_status: null,
      trace_id: null
    }).then(() => setActiveView('observability'))
  }
  const openWorkflowRun = (runId: string) => {
    if (componentType !== 'workflow' || !selectedComponentId || !selectedSessionId) return
    void setWorkflowRunQuery({
      view: 'workflows',
      factory_kind: 'workflow',
      factory_id: selectedComponentId,
      db_id: dbId,
      session_id: selectedSessionId,
      run_id: runId
    }).then(() => setActiveView('workflows'))
  }
  const workflowStepResults = flattenWorkflowStepResults(runDetails?.step_results)
  const runError = runDetails?.error
  const hasRunError = runError !== undefined && runError !== null && runError !== ''
  const runIsError = runDetails?.status?.toUpperCase() === 'ERROR'
  const runSummary = runDetails
    ? componentType === 'workflow'
      ? [
          ['Step outcomes', summarizeStepOutcomes(runDetails.step_results)],
          ['Executor runs', countValue(runDetails.step_executor_runs)],
          ['Events', countValue(runDetails.events)],
          ['Token usage', formatRunUsage(runDetails.metrics)],
          [
            'Pause state',
            runDetails.paused_step_name || runDetails.pause_kind || 'Not paused'
          ]
        ]
      : [
          ['Messages', countValue(runDetails.messages)],
          ['Tool calls', countValue(runDetails.tools)],
          ['Events', countValue(runDetails.events)],
          ['Token usage', formatRunUsage(runDetails.metrics)]
        ]
    : []

  return (
    <main className="m-1.5 flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl bg-background">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-primary/10 px-5 py-4 sm:px-6 sm:py-5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <History className="size-5 shrink-0 text-primary" />
            <h1 className="text-lg font-medium text-primary">Sessions &amp; Runs</h1>
          </div>
          <p className="mt-1 text-xs leading-5 text-muted">
            Browse Agent, Team and Workflow sessions with their recorded runs.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setRefreshKey((current) => current + 1)}
        >
          <RefreshCw className="size-3.5" />
          Refresh
        </Button>
      </header>

      {!isEndpointActive && !componentsLoading ? (
        <div className="flex min-h-48 flex-1 items-center justify-center px-5 text-center text-sm text-muted">
          Connect to AgentOS to browse sessions and runs.
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="grid min-w-0 grid-cols-1 items-start gap-4 p-4 xl:grid-cols-[16rem_minmax(0,1fr)]">
            <aside className="min-w-0 rounded-xl border border-primary/10 bg-primaryAccent/30 p-4" aria-label="Session history">
              <label className="block text-[11px] font-medium uppercase tracking-wide text-muted">
                Session type
                <select
                  value={componentType}
                  onChange={(event) => {
                    const nextType = event.target.value as SessionComponentType
                    void setSessionTypeQuery(nextType)
                    void setComponentIdQuery(null)
                    void setSelectedSessionId(null)
                    void setSelectedRunId(null)
                    void setPage(1)
                    setComponents([])
                    setComponentsLoading(true)
                  }}
                  disabled={componentsLoading}
                  className="mt-2 h-10 w-full min-w-0 rounded-lg border border-primary/15 bg-background px-3 text-sm normal-case text-primary outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <option value="agent">Agent</option>
                  <option value="team">Team</option>
                  <option value="workflow">Workflow</option>
                </select>
              </label>

              <label className="mt-3 block text-[11px] font-medium uppercase tracking-wide text-muted">
                {componentTypeLabel[componentType]}
                <select
                  value={selectedComponent ? selectedComponentId : ''}
                  onChange={(event) => {
                    void setComponentIdQuery(event.target.value || null)
                    void setSelectedSessionId(null)
                    void setSelectedRunId(null)
                    void setPage(1)
                  }}
                  disabled={componentsLoading || components.length === 0}
                  className="mt-2 h-10 w-full min-w-0 rounded-lg border border-primary/15 bg-background px-3 text-sm normal-case text-primary outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  {componentsLoading && (
                    <option value="">Loading {componentTypeLabel[componentType].toLowerCase()}s…</option>
                  )}
                  {!componentsLoading && components.length > 0 && !selectedComponent && (
                    <option value="">
                      {selectedComponentId
                        ? `${componentTypeLabel[componentType]} not found`
                        : `Select a ${componentTypeLabel[componentType].toLowerCase()}`}
                    </option>
                  )}
                  {!componentsLoading && components.length === 0 && (
                    <option value="">No {componentTypeLabel[componentType].toLowerCase()}s available</option>
                  )}
                  {components.map((component) => (
                    <option key={component.id} value={component.id}>
                      {component.name || component.id}
                    </option>
                  ))}
                </select>
              </label>

              <label className="mt-3 block text-[11px] font-medium uppercase tracking-wide text-muted">
                Database
                <select
                  value={dbId || ''}
                  onChange={(event) => {
                    void setDbId(event.target.value || null)
                    void setPage(1)
                    void setSelectedSessionId(null)
                    void setSelectedRunId(null)
                  }}
                  disabled={databasesLoading}
                  className="mt-2 h-10 w-full min-w-0 rounded-lg border border-primary/15 bg-background px-3 text-sm normal-case text-primary outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <option value="">AgentOS default</option>
                  {databaseIds.map((databaseId) => (
                    <option key={databaseId} value={databaseId}>
                      {databaseId}
                    </option>
                  ))}
                </select>
              </label>

              {databasesError && (
                <p role="status" className="mt-2 break-words text-[10px] text-destructive">
                  Database list unavailable; AgentOS default remains usable. {databasesError}
                </p>
              )}

              {componentsError && (
                <div className="mt-3">
                  <ErrorState
                    message={componentsError}
                    onRetry={() => setRefreshKey((current) => current + 1)}
                  />
                </div>
              )}

              <div className="mt-5 flex items-center justify-between gap-2">
                <h2 className="text-xs font-medium uppercase tracking-wide text-primary">
                  Sessions
                </h2>
                <span className="text-[10px] text-muted">
                  {pagination?.total_count ?? (sessionsLoading ? '…' : 0)} total
                </span>
              </div>

              {sessionsLoading ? (
                <p className="py-5 text-xs text-muted">
                  Loading {componentTypeLabel[componentType].toLowerCase()} sessions…
                </p>
              ) : sessionsError ? (
                <div className="mt-3">
                  <ErrorState
                    message={sessionsError}
                    onRetry={() => setRefreshKey((current) => current + 1)}
                  />
                </div>
              ) : componentNotFound ? (
                <p role="status" className="py-5 text-xs leading-5 text-muted">
                  The requested {componentTypeLabel[componentType].toLowerCase()} was not found in this AgentOS. Choose another component to continue.
                </p>
              ) : sessions.length === 0 ? (
                <p className="py-5 text-xs leading-5 text-muted">
                  {sessionNotFound && selectedRunId
                    ? 'This session is not on the current page. Loading the exact run from its session and run IDs.'
                    : sessionNotFound
                      ? 'The requested session was not found in this database or page. Choose another session to continue.'
                    : selectedComponentId
                      ? `No ${componentTypeLabel[componentType].toLowerCase()} sessions found for this component.`
                      : `Select a ${componentTypeLabel[componentType].toLowerCase()} to view its recorded sessions.`}
                </p>
              ) : (
                <div className="mt-3 space-y-2">
                  {sessionNotFound && (
                    <p role="status" className="rounded-lg border border-primary/10 p-2 text-[10px] leading-4 text-muted">
                      {selectedRunId
                        ? 'The session list does not include this ID. The exact run detail is loaded separately using the selected database and session type.'
                        : 'The requested session is not on this page or is not available in the selected database. Choose a session below.'}
                    </p>
                  )}
                  {sessions.map((session) => (
                    <button
                      key={session.session_id}
                      type="button"
                      onClick={() => {
                        if (selectedSessionId === session.session_id) return
                        void setSelectedSessionId(session.session_id, { history: 'push' })
                        void setSelectedRunId(null, { history: 'push' })
                      }}
                      aria-pressed={selectedSessionId === session.session_id}
                      className={`w-full min-w-0 rounded-xl border p-3 text-left transition-colors ${selectedSessionId === session.session_id ? 'border-primary/40 bg-accent' : 'border-primary/10 bg-background hover:bg-accent/60'}`}
                    >
                      <span className="block break-words text-sm font-medium text-primary">
                        {session.session_name || 'Unnamed session'}
                      </span>
                      <span className="mt-1 block break-all font-mono text-[10px] text-muted">
                        {session.session_id}
                      </span>
                      {componentType === 'workflow' && session.session_type && session.session_type !== 'workflow' && (
                        <span className="mt-1 block text-[10px] text-muted">
                          Workflow run is stored in a {session.session_type} session.
                        </span>
                      )}
                      <span className="mt-2 flex items-center gap-1 text-[10px] text-muted">
                        <Clock3 className="size-3 shrink-0" />
                        {formatTimestamp(session.created_at)}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              <div className="mt-4 flex items-center justify-between gap-2 border-t border-primary/10 pt-3">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={page <= 1 || sessionsLoading}
                  onClick={() => {
                    void setPage(Math.max(1, page - 1))
                    void setSelectedSessionId(null)
                    void setSelectedRunId(null)
                  }}
                >
                  <ChevronLeft className="size-3.5" />
                  Previous
                </Button>
                <span className="text-[10px] text-muted">
                  Page {pagination?.page ?? page} of {pageCount}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={page >= pageCount || sessionsLoading}
                  onClick={() => {
                    void setPage(Math.min(pageCount, page + 1))
                    void setSelectedSessionId(null)
                    void setSelectedRunId(null)
                  }}
                >
                  Next
                  <ChevronRight className="size-3.5" />
                </Button>
              </div>
            </aside>

            <section className="min-w-0 space-y-4">
              {selectedSession ? (
                <div className="min-w-0 rounded-xl border border-primary/10 p-4 sm:p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[11px] font-medium uppercase tracking-wide text-muted">
                        {componentTypeLabel[componentType]} session
                      </div>
                      <h2 className="mt-1 break-words text-base font-medium text-primary">
                        {selectedSession.session_name || 'Unnamed session'}
                      </h2>
                      <p className="mt-1 break-all font-mono text-[10px] text-muted">
                        {selectedSession.session_id}
                      </p>
                    </div>
                    <div className="text-right text-[10px] text-muted">
                      <div>{selectedComponent?.name || selectedComponentId}</div>
                      <div className="mt-1 break-all font-mono">{selectedComponentId}</div>
                      <div className="mt-1 break-all">DB {dbId || 'AgentOS default'}</div>
                      {componentType === 'workflow' && selectedSession.session_type && selectedSession.session_type !== 'workflow' && (
                        <div className="mt-1">Stored as {selectedSession.session_type} session</div>
                      )}
                      <div className="mt-1">
                        {formatTimestamp(selectedSession.created_at)}
                      </div>
                    </div>
                  </div>
                  <div className="mt-3">
                    <JsonDisclosure label="Full session record" value={selectedSession} />
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-primary/10 p-5 text-sm text-muted">
                  {sessionNotFound && selectedRunId
                    ? 'This session is not on the current page. The selected run is looked up directly from AgentOS.'
                    : sessionNotFound
                      ? 'The selected session was not found for the current database and page. Select another session from the list.'
                    : sessionsLoading
                      ? 'Loading sessions…'
                      : `Select a session to inspect its ${componentTypeLabel[componentType].toLowerCase()} runs.`}
                </div>
              )}

              {selectedSessionId && (selectedSession || directRunLookup) && (
                <div className="min-w-0 space-y-4">
                  {selectedSession && (
                    <section className="min-w-0 rounded-xl border border-primary/10" aria-labelledby="run-history-heading">
                      <div className="flex items-center justify-between gap-3 border-b border-primary/10 px-4 py-3 sm:px-5">
                        <h2 id="run-history-heading" className="text-sm font-semibold text-primary">
                          Run history
                        </h2>
                        <span className="text-xs text-muted">
                          {runsLoading ? 'Loading' : runsLoadedKey === runsQueryKey ? `${currentRuns.length} shown` : null}
                        </span>
                      </div>
                      <form className="flex flex-wrap items-end gap-3 border-b border-primary/10 px-4 py-3 sm:px-5" onSubmit={applyRunFilters}>
                          <label className="block text-[10px] font-medium text-muted">
                            Status
                            <input
                              type="text"
                              value={runStatusInput}
                              onChange={(event) => setRunStatusInput(event.target.value)}
                              placeholder="Any status"
                              list="run-status-options"
                              aria-label="Filter runs by exact status"
                              className="mt-1 h-9 w-full min-w-0 rounded-lg border border-primary/15 bg-background px-2 text-xs normal-case text-primary outline-none focus-visible:ring-1 focus-visible:ring-ring"
                            />
                            <datalist id="run-status-options">
                              {RUN_STATUS_VALUES.map((status) => <option key={status} value={status} />)}
                            </datalist>
                          </label>
                          <label className="block text-[10px] font-medium text-muted">
                            Created after
                            <input
                              type="datetime-local"
                              value={createdAfterInput}
                              onChange={(event) => setCreatedAfterInput(event.target.value)}
                              aria-label="Filter runs created after this local date and time"
                              className="mt-1 h-9 w-full min-w-0 rounded-lg border border-primary/15 bg-background px-2 text-xs normal-case text-primary outline-none focus-visible:ring-1 focus-visible:ring-ring"
                            />
                          </label>
                          <label className="block text-[10px] font-medium text-muted">
                            Created before
                            <input
                              type="datetime-local"
                              value={createdBeforeInput}
                              onChange={(event) => setCreatedBeforeInput(event.target.value)}
                              aria-label="Filter runs created before this local date and time"
                              className="mt-1 h-9 w-full min-w-0 rounded-lg border border-primary/15 bg-background px-2 text-xs normal-case text-primary outline-none focus-visible:ring-1 focus-visible:ring-ring"
                            />
                          </label>
                          <div className="flex flex-wrap gap-2">
                            <Button type="submit" variant="outline" size="sm" disabled={runsLoading}>
                              Apply filters
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={!hasActiveRunFilters && !createdAfterInput && !createdBeforeInput && !runStatusInput}
                              onClick={clearRunFilters}
                            >
                              Clear
                            </Button>
                          </div>
                          {runFilterError && (
                            <p role="alert" className="basis-full text-xs leading-4 text-destructive">
                              {runFilterError}
                            </p>
                          )}
                      </form>
                      {runsLoading ? (
                        <p className="px-5 py-4 text-xs text-muted">Loading runs…</p>
                      ) : unsupportedRunStatusQuery ? (
                        <p role="alert" className="px-5 py-4 text-xs text-destructive">
                          Unsupported AgentOS status. Use: {RUN_STATUS_VALUES.join(', ')}.
                        </p>
                      ) : runsError ? (
                        <div className="px-5 py-4">
                          <ErrorState
                            message={runsError}
                            onRetry={() => setRunsRetry((current) => current + 1)}
                          />
                        </div>
                      ) : currentRuns.length === 0 ? (
                        <p className="px-5 py-4 text-xs text-muted">
                          {hasActiveRunFilters
                            ? 'No runs match the selected status and date filters.'
                            : 'No runs are recorded for this session.'}
                        </p>
                      ) : (
                        <div className="max-h-64 overflow-auto rounded-b-xl focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring" tabIndex={0} role="region" aria-label="Run history table">
                          <table className="w-full min-w-[26rem] table-fixed text-left text-xs">
                            <thead className="sticky top-0 bg-background text-muted">
                              <tr>
                                <th scope="col" className="w-[36%] px-4 py-2.5 font-medium">Run</th>
                                {componentType === 'workflow' && <th scope="col" className="px-3 py-2.5 font-medium">Work item</th>}
                                <th scope="col" className="w-36 px-3 py-2.5 font-medium">Created</th>
                                <th scope="col" className="w-28 px-3 py-2.5 font-medium">Status</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-primary/10">
                              {currentRuns.map((run) => {
                                const selected = selectedRunId === run.run_id
                                return (
                                  <tr key={run.run_id} className={selected ? 'bg-accent' : 'hover:bg-primaryAccent/40'}>
                                    <th scope="row" className="px-4 py-3 font-normal">
                                      <button
                                        type="button"
                                        aria-pressed={selected}
                                        aria-controls="selected-run-details"
                                        onClick={() => void setSelectedRunId(run.run_id, { history: 'push' })}
                                        className="break-all rounded text-left font-mono font-medium text-primary underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                                      >
                                        {run.run_id}
                                      </button>
                                    </th>
                                    {componentType === 'workflow' && (
                                      <td className="break-words px-3 py-3 text-muted">
                                        {workItemForRun(run) || <span aria-label="Not returned">—</span>}
                                      </td>
                                    )}
                                    <td className="px-3 py-3 text-muted">{formatTimestamp(run.created_at)}</td>
                                    <td className="px-3 py-3"><StatusBadge status={run.status} /></td>
                                  </tr>
                                )
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </section>
                  )}

                  <div id="selected-run-details" className="min-w-0 space-y-4" key={selectedRunId}>
                    {runDetailsError && (
                      <ErrorState
                        message={runDetailsError}
                        onRetry={() => setRunDetailsRetry((current) => current + 1)}
                      />
                    )}
                    {selectedRunId && !runDetails && !runDetailsError ? (
                      <div role="status" className="rounded-xl border border-primary/10 p-5 text-sm text-muted">
                        Loading run details…
                      </div>
                    ) : runDetails ? (
                      <>
                        <div className="min-w-0 rounded-xl border border-primary/10 p-4 sm:p-5">
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="text-[11px] font-medium uppercase tracking-wide text-muted">
                                Run details
                              </div>
                              <h2 className="mt-1 break-all font-mono text-sm text-primary">
                                {runDetails.run_id}
                              </h2>
                              <p className="mt-1 break-words text-xs text-muted">
                                {selectedComponent?.name || runDetails.workflow_id || runDetails.agent_id || runDetails.team_id || selectedComponentId}
                                {' · '}
                                {formatTimestamp(runDetails.created_at)}
                              </p>
                            </div>
                            <StatusBadge status={runDetails.status} />
                          </div>

                          <div className="mt-4 flex flex-wrap gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => openRunTraces(runDetails.run_id)}
                            >
                              <Activity className="size-3.5" /> View traces for this run
                            </Button>
                            {componentType === 'workflow' && (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => openWorkflowRun(runDetails.run_id)}
                              >
                                <WorkflowIcon className="size-3.5" /> View workflow path
                              </Button>
                            )}
                          </div>

                          <div className="mt-4 grid grid-cols-[repeat(auto-fit,minmax(min(100%,8.5rem),1fr))] gap-2">
                            {runSummary.map(([label, value]) => (
                              <div
                                key={label}
                                className="min-w-0 rounded-lg border border-primary/10 bg-primaryAccent/30 p-3"
                              >
                                <div className="text-[10px] uppercase text-muted">
                                  {label}
                                </div>
                                <div className="mt-1 break-words text-base font-medium text-primary">
                                  {value}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>

                        {(hasRunError || runIsError) && (
                          <section
                            role="status"
                            aria-label="Run error"
                            className="min-w-0 rounded-xl border border-destructive/20 bg-destructive/5 p-4"
                          >
                            <h3 className="text-xs font-medium uppercase tracking-wide text-destructive">
                              Run error
                            </h3>
                            {hasRunError ? (
                              typeof runError === 'string' ? (
                                <p className="mt-2 break-words text-xs leading-5 text-destructive">
                                  {runError}
                                </p>
                              ) : (
                                <div className="mt-2">
                                  <JsonDisclosure label="Run error details" value={runError} />
                                </div>
                              )
                            ) : (
                              <p className="mt-2 text-xs leading-5 text-destructive">
                                AgentOS marked this run as ERROR but did not return a run-level error detail. Any returned step errors and events are shown below.
                              </p>
                            )}
                          </section>
                        )}

                        <section className="min-w-0 rounded-xl border border-primary/10 p-4 sm:p-5" aria-labelledby="run-context-heading">
                          <h3 id="run-context-heading" className="text-xs font-medium uppercase tracking-wide text-primary">
                            Run input and output
                          </h3>
                          <p className="mt-1 text-[11px] text-muted">
                            Values are shown only when AgentOS returned them for this run.
                          </p>
                          <div className="mt-3 space-y-2">
                            {runDetails.run_input !== undefined ? (
                              <JsonDisclosure label="Run input" value={runDetails.run_input} />
                            ) : (
                              <p className="rounded-lg border border-primary/10 bg-background p-3 text-xs text-muted">Run input not returned.</p>
                            )}
                            {runDetails.content !== undefined ? (
                              <JsonDisclosure label="Run output" value={runDetails.content} />
                            ) : (
                              <p className="rounded-lg border border-primary/10 bg-background p-3 text-xs text-muted">Run output not returned.</p>
                            )}
                          </div>
                        </section>

                        {componentType === 'workflow' ? (
                          <div className="min-w-0 rounded-xl border border-primary/10 p-4 sm:p-5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <h3 className="text-xs font-medium uppercase tracking-wide text-primary">
                              Workflow step results
                            </h3>
                            <span className="text-[10px] text-muted">
                              {runDetails.status || 'Status unavailable'}
                            </span>
                          </div>
                          {workflowStepResults.length ? (
                            <div className="mt-3 space-y-2">
                              {workflowStepResults.map(({ step, path, depth }) => (
                                <details
                                  key={path}
                                  className="min-w-0 rounded-xl border border-primary/10 bg-primaryAccent/20"
                                  style={{ marginInlineStart: `${Math.min(depth, 4) * 12}px` }}
                                >
                                  <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 p-3">
                                    <span className="min-w-0 break-words text-sm font-medium text-primary">
                                      {step.step_name || step.executor_name || `Step ${path}`}
                                    </span>
                                    <StatusBadge status={stepStatus(step)} />
                                  </summary>
                                  <div className="space-y-3 border-t border-primary/10 p-3">
                                    <div className="break-all font-mono text-[10px] text-muted">Step path {path}</div>
                                    <div className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                                      <div>
                                        <span className="text-muted">Type: </span>
                                        <span className="break-words text-primary">
                                          {step.step_type || step.executor_type || 'Not returned'}
                                        </span>
                                      </div>
                                      <div>
                                        <span className="text-muted">Executor: </span>
                                        <span className="break-words text-primary">
                                          {step.executor_name || 'Not returned'}
                                        </span>
                                      </div>
                                    </div>
                                    {step.error && (
                                      <p className="break-words rounded-lg bg-destructive/10 p-3 text-xs text-destructive">
                                        {step.error}
                                      </p>
                                    )}
                                    {step.content !== undefined && (
                                      <JsonDisclosure label="Step output" value={step.content} />
                                    )}
                                    <JsonDisclosure label="Full step result" value={step} />
                                  </div>
                                </details>
                              ))}
                            </div>
                          ) : (
                            <p className="mt-3 text-xs text-muted">
                              AgentOS did not return step results for this run.
                            </p>
                          )}
                          </div>
                        ) : (
                          <div className="min-w-0 rounded-xl border border-primary/10 p-4 sm:p-5">
                            <h3 className="text-xs font-medium uppercase tracking-wide text-primary">
                              {componentTypeLabel[componentType]} run data
                            </h3>
                            <p className="mt-2 text-xs leading-5 text-muted">
                              AgentOS returns message, tool and runtime data for this run. Fields not present in the response remain marked as unavailable.
                            </p>
                            <div className="mt-3 space-y-2">
                              {runDetails.messages !== undefined && (
                                <JsonDisclosure
                                  label={disclosureLabel('Messages', runDetails.messages)}
                                  value={runDetails.messages}
                                />
                              )}
                              {runDetails.tools !== undefined && (
                                <JsonDisclosure
                                  label={disclosureLabel('Tool calls', runDetails.tools)}
                                  value={runDetails.tools}
                                />
                              )}
                              {runDetails.events !== undefined && (
                                <JsonDisclosure
                                  label={disclosureLabel('Events', runDetails.events)}
                                  value={runDetails.events}
                                />
                              )}
                              {runDetails.reasoning_steps !== undefined && (
                                <JsonDisclosure
                                  label={disclosureLabel('Reasoning steps', runDetails.reasoning_steps)}
                                  value={runDetails.reasoning_steps}
                                />
                              )}
                              {runDetails.references !== undefined && (
                                <JsonDisclosure
                                  label={disclosureLabel('References', runDetails.references)}
                                  value={runDetails.references}
                                />
                              )}
                              {runDetails.citations !== undefined && (
                                <JsonDisclosure
                                  label={disclosureLabel('Citations', runDetails.citations)}
                                  value={runDetails.citations}
                                />
                              )}
                              {runDetails.session_state !== undefined && (
                                <JsonDisclosure label="Session state" value={runDetails.session_state} />
                              )}
                            </div>
                          </div>
                        )}

                        {componentType === 'workflow' && (
                          <section className="min-w-0 rounded-xl border border-primary/10 p-4 sm:p-5">
                            <h3 className="text-xs font-medium uppercase tracking-wide text-primary">Workflow run evidence</h3>
                            <p className="mt-1 text-[11px] text-muted">Events, executor runs, session state, and metrics are displayed only when returned by AgentOS.</p>
                            <div className="mt-3 space-y-2">
                              {runDetails.events !== undefined && <JsonDisclosure label={disclosureLabel('Events', runDetails.events)} value={runDetails.events} />}
                              {runDetails.step_executor_runs !== undefined && <JsonDisclosure label={disclosureLabel('Executor runs', runDetails.step_executor_runs)} value={runDetails.step_executor_runs} />}
                              {runDetails.session_state !== undefined && <JsonDisclosure label="Session state" value={runDetails.session_state} />}
                              {runDetails.metrics !== undefined && <JsonDisclosure label="Run metrics" value={runDetails.metrics} />}
                              {runDetails.step_requirements !== undefined && <JsonDisclosure label="Step requirements" value={runDetails.step_requirements} />}
                            </div>
                          </section>
                        )}

                        <JsonDisclosure
                          label={`Full ${componentTypeLabel[componentType]} run response`}
                          value={runDetails}
                        />
                      </>
                    ) : !selectedRunId && !runsLoading && !runsError ? (
                      <div className="rounded-xl border border-primary/10 p-5 text-sm text-muted">
                        {currentRuns.length === 0
                          ? 'Select another session to inspect its runs.'
                          : 'Select a run to inspect its details.'}
                      </div>
                    ) : null}
                  </div>
                </div>
              )}

              {selectedSessionId && selectedSession && (
                <details key={selectedSessionId} className="min-w-0 rounded-xl border border-primary/10" aria-labelledby="session-compactions-heading">
                  <summary className="cursor-pointer rounded-xl px-4 py-3 text-sm font-medium text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring sm:px-5">
                    <span id="session-compactions-heading">Session compactions</span>
                    <span className="ml-2 text-xs font-normal text-muted">
                      {compactionsLoading ? 'Loading' : compactionsError ? 'Error' : `${compactions.length} recorded`}
                    </span>
                  </summary>
                  <div className="border-t border-primary/10 px-4 pb-4 sm:px-5">
                    {compactionsLoading ? (
                      <p className="mt-3 rounded-lg border border-primary/10 bg-background p-3 text-xs text-muted">
                        Loading session compactions…
                      </p>
                    ) : compactionsError ? (
                      <div className="mt-3">
                        <ErrorState
                          message={compactionsError}
                          onRetry={() => setCompactionsRetry((current) => current + 1)}
                        />
                      </div>
                    ) : compactions.length === 0 ? (
                      <p className="mt-3 rounded-lg border border-primary/10 bg-background p-3 text-xs text-muted">
                        No compactions are recorded for this session.
                      </p>
                    ) : (
                      <ul className="mt-3 grid min-w-0 grid-cols-1 gap-2 md:grid-cols-2">
                        {compactions.map((compaction, index) => (
                          <li key={compaction.id || `${compaction.run_id || 'compaction'}-${index}`} className="min-w-0 rounded-lg border border-primary/10 bg-background p-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-xs font-medium text-primary">Compaction {index + 1}</span>
                              <span className="text-[10px] text-muted">{compaction.archived ? 'Archived history available' : 'Archived history unavailable'}</span>
                            </div>
                            <dl className="mt-2 grid min-w-0 grid-cols-2 gap-2 text-[10px]">
                              <div className="min-w-0"><dt className="text-muted">Messages compacted</dt><dd className="mt-0.5 break-words text-primary">{compaction.messages_compacted ?? 'Not returned'}</dd></div>
                              <div className="min-w-0"><dt className="text-muted">Tokens before → after</dt><dd className="mt-0.5 break-words text-primary">{compaction.tokens_before ?? '—'} → {compaction.tokens_after ?? '—'}</dd></div>
                              <div className="col-span-2 min-w-0"><dt className="text-muted">Created</dt><dd className="mt-0.5 break-words text-primary">{compaction.created_at ? new Date(compaction.created_at).toLocaleString() : 'Time not recorded'}</dd></div>
                              {compaction.run_id && <div className="col-span-2 min-w-0"><dt className="text-muted">Run ID</dt><dd className="mt-0.5 break-all font-mono text-primary">{compaction.run_id}</dd></div>}
                            </dl>
                          </li>
                        ))}
                      </ul>
                    )}
                    <p className="mt-2 text-[10px] text-muted">
                      This API returns compaction metadata only; it does not expose summary text or archived messages.
                    </p>
                  </div>
                </details>
              )}
            </section>
          </div>
        </div>
      )}
    </main>
  )
}

export default RunExplorer
