'use client'

import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { Activity, AlertCircle, ChevronLeft, ChevronRight, Clock3, RefreshCw, Workflow as WorkflowIcon } from 'lucide-react'
import { parseAsInteger, parseAsString, useQueryStates } from 'nuqs'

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
import { SaveViewButton } from '@/views/SavedViews'
import { useSearchIndex } from '@/search/useSearchIndex'
import { sourceStatus } from '@/search/useActivityIndex'
import { useStore } from '@/store'
import { componentSource } from '@/control/workspaceRoutes'
import { useCapabilities } from '@/hooks/useCapabilities'
import { flattenWorkflowStepResults, stepStatus, matchesRun } from './compare'
import RunCompare from './RunCompare'
import BackToOperations from '../control/BackToOperations'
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
const scopeControlClass = 'mt-1.5 h-10 w-full min-w-0 rounded-md border border-input bg-card px-3 text-sm font-normal text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
const filterControlClass = 'mt-1.5 h-9 w-full min-w-0 rounded-md border border-input bg-card px-2 text-xs font-normal text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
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
    return 'bg-positive/10 text-positive'
  }
  if (normalized === 'FAILED' || normalized === 'ERROR') {
    return 'bg-destructive/10 text-destructive'
  }
  if (normalized === 'CANCELLED' || normalized === 'CANCELED') {
    return 'bg-primary/10 text-muted'
  }
  return 'bg-accent text-primary'
}

const StatusBadge = ({ status }: { status?: string }) => (
  <span
    className={`inline-flex max-w-full items-center rounded px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${statusTone(status)}`}
  >
    {status || 'UNKNOWN'}
  </span>
)

const isRbac403Message = (msg: string) =>
  /\b403\b|Permission denied|forbidden|未獲授權|敏感權限/i.test(msg)

const ErrorState = ({
  message,
  onRetry
}: {
  message: string
  onRetry: () => void
}) => {
  const rbacRestricted = isRbac403Message(message)
  if (rbacRestricted) {
    return (
      <div className="flex min-w-0 flex-col items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-4">
        <div className="flex min-w-0 items-start gap-2 text-sm text-amber-900">
          <AlertCircle className="mt-0.5 size-4 shrink-0 text-amber-700" />
          <span className="break-words">
            目前帳號角色未獲授權讀取此連線的 Session／Run（預設拒絕敏感權限；請由平台管理員至 Control Plane → 帳號與權限 另授 session.read 權限）。
          </span>
        </div>
      </div>
    )
  }
  return (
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
}

const JsonDisclosure = ({
  label,
  value
}: {
  label: string
  value: unknown
}) => (
  <details className="min-w-0 rounded-xl border border-primary/10 bg-background">
    <summary className="cursor-pointer rounded-xl px-3 py-2 text-xs font-medium text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
      {label}
    </summary>
    <pre className="max-h-[28rem] min-w-0 overflow-auto whitespace-pre-wrap border-t border-primary/10 p-3 font-mono text-xs leading-5 text-muted [overflow-wrap:anywhere]">
      {formatPayload(value)}
    </pre>
  </details>
)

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
  const caps = useCapabilities()
  const evidenceScope = useStore((state) => state.evidenceScope)
  const readSessions = caps.allowed('sessions') && caps.status('sessions') !== 'notConfigured'
  const readHistory = caps.allowed('history') && caps.status('history') !== 'notConfigured'
  const readDetails = caps.allowed('runDetail') && caps.status('runDetail') !== 'notConfigured'
  const readCompactions = caps.allowed('compactions') && caps.status('compactions') !== 'notConfigured'
  const { selectedEndpoint, authToken, isEndpointActive, setActiveView } = useStore()
  const [query, setQuery] = useQueryStates({
    db_id: parseAsString,
    session_type: parseAsString,
    component_id: parseAsString,
    runs_page: parseAsInteger.withDefault(1),
    session_id: parseAsString,
    run_id: parseAsString,
    runs_created_after: parseAsString,
    runs_created_before: parseAsString,
    exact_record: parseAsString,
    runs_pick: parseAsString,
    runs_status: parseAsString
  })
  const {
    db_id: dbId,
    session_type: sessionTypeQuery,
    component_id: componentIdQuery,
    runs_page: requestedPage,
    session_id: selectedSessionId,
    run_id: selectedRunId,
    runs_created_after: createdAfterQuery,
    runs_created_before: createdBeforeQuery,
    runs_status: runStatusQuery
  } = query
  const componentType: SessionComponentType =
    sessionTypeQuery === 'agent' ||
    sessionTypeQuery === 'team' ||
    sessionTypeQuery === 'workflow'
      ? sessionTypeQuery
      : componentIdQuery || selectedSessionId || selectedRunId || caps.allowed('workflows')
        ? 'workflow'
        : caps.allowed('agents') ? 'agent' : 'team'
  const readDirectory = caps.allowed(componentSource[componentType])
  const exactParent = query.exact_record === '1'
  const pickSession = query.runs_pick === '1'
  const selectedComponentId = componentIdQuery || ''
  const page = Math.max(1, requestedPage)
  const router = useRouter()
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
  const comparison = useStore(s=>s.comparison)
  const [pagination, setPagination] = useState<Pagination | null>(null)
  const [runs, setRuns] = useState<SessionRunRecord[]>([])
  const [compactions, setCompactions] = useState<SessionCompactionRecord[]>([])
  const [runDetailsResult, setRunDetailsResult] = useState<{
    key: string
    run: SessionRunRecord
    owner: AbortController
  } | null>(null)
  const [databasesLoading, setDatabasesLoading] = useState(false)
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
  const [databasesRetry, setDatabasesRetry] = useState(0)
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
  const [compactionsLoadedKey, setCompactionsLoadedKey] = useState('')
  const sessionHistoryRef = useRef<HTMLElement>(null)
  const runHistoryRef = useRef<HTMLElement>(null)
  const runDetailsRef = useRef<HTMLElement>(null)
  const componentsRequestKey = JSON.stringify([selectedEndpoint, componentType, refreshKey])
  const sessionsQueryKey = JSON.stringify([componentsRequestKey, selectedComponentId, dbId, page])
  const priorSessionsQueryKey = useRef(sessionsQueryKey)
  const workflowSessionLookupId = useRef(selectedSessionId)
  if (priorSessionsQueryKey.current !== sessionsQueryKey) {
    priorSessionsQueryKey.current = sessionsQueryKey
    workflowSessionLookupId.current = selectedSessionId
  }
  const runDetailsKey = JSON.stringify([
    componentsRequestKey, selectedComponentId, dbId, selectedSessionId, selectedRunId, exactParent, runDetailsRetry
  ])
  const runDetails = runDetailsResult?.key === runDetailsKey ? runDetailsResult.run : null
  const runDetailsError = runDetailsFailure?.key === runDetailsKey ? runDetailsFailure.message : ''
  const normalizedRunStatus = runStatusQuery ? normalizeRunStatus(runStatusQuery) : null
  const runsQueryKey = JSON.stringify([
    componentsRequestKey, selectedComponentId, dbId, selectedSessionId,
    createdAfterQuery, createdBeforeQuery, normalizedRunStatus, runsRetry
  ])
  const hasActiveRunFilters = Boolean(createdAfterQuery || createdBeforeQuery || runStatusQuery)
  const invalidCreatedAfterQuery = Boolean(
    createdAfterQuery && !toDateTimeInputValue(createdAfterQuery)
  )
  const invalidCreatedBeforeQuery = Boolean(
    createdBeforeQuery && !toDateTimeInputValue(createdBeforeQuery)
  )
  const unsupportedRunStatusQuery = Boolean(runStatusQuery && !normalizedRunStatus)
  const reversedDateRange = Boolean(createdAfterQuery && createdBeforeQuery &&
    new Date(createdAfterQuery) > new Date(createdBeforeQuery))
  const invalidRunFilter = invalidCreatedAfterQuery || invalidCreatedBeforeQuery ||
    unsupportedRunStatusQuery || reversedDateRange
  const componentsLoading = readDirectory && isEndpointActive && componentsLoadedKey !== componentsRequestKey
  const currentComponentsError = !componentsLoading ? componentsError : ''
  const currentComponents = readDirectory && componentsLoadedKey === componentsRequestKey ? components : []
  const selectedComponent = currentComponents.find(
    (component) => component.id === selectedComponentId
  )
  const sessionOptions = sessionsLoadedKey === sessionsQueryKey ? sessions : []
  const currentSessions = componentType === 'workflow'
    ? sessionOptions.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
    : sessionOptions
  const firstSessionId = currentSessions[0]?.session_id
  const selectedSession = currentSessions.find((session) => session.session_id === selectedSessionId)
  const sessionsLoading = Boolean(readSessions && isEndpointActive && selectedComponent && sessionsLoadedKey !== sessionsQueryKey)
  const selectedSessionType: SessionComponentType =
    selectedSession?.session_type === 'agent' || selectedSession?.session_type === 'team'
      ? selectedSession.session_type
      : componentType
  const currentRuns = runsLoadedKey === runsQueryKey ? runs : []
  const showWorkItem = componentType === 'workflow' || currentRuns.some(workItemForRun)
  const runsLoading = Boolean(readHistory && isEndpointActive && selectedSession && runsLoadedKey !== runsQueryKey && !invalidRunFilter)
  const currentRunsError = runsLoadedKey === runsQueryKey ? runsError : ''
  const searchScope = { componentType, component: selectedComponentId, page }
  useSearchIndex('session', currentSessions.map((item) => ({
    ...searchScope, id: item.session_id
  })), {
    db: dbId, currentId: selectedSession?.session_id,
    status: sourceStatus(componentsLoading || sessionsLoading, componentsError || sessionsError)
  })
  const verified = runDetails && matchesRun(runDetails, {
    db: dbId || '', type: componentType, component: selectedComponentId,
    session: selectedSessionId || '', run: selectedRunId || ''
  })
  const indexedRuns = verified ? [...currentRuns, runDetails] : currentRuns
  useSearchIndex('run', indexedRuns.flatMap((item) =>
    item.parent_run_id || (item.session_id && item.session_id !== selectedSessionId) ||
    (item[componentType + '_id'] && item[componentType + '_id'] !== selectedComponentId) ||
    ('db_id' in item && item.db_id !== dbId)
      ? []
      : [{ ...searchScope, id: item.run_id, session: selectedSessionId }]
  ), {
    db: dbId, currentId: verified ? selectedRunId : null,
    status: sourceStatus(runsLoading || sessionsLoading, componentsError || sessionsError || currentRunsError)
  })
  const compactionsQueryKey = JSON.stringify([componentsRequestKey, dbId, selectedSessionId, selectedSessionType, compactionsRetry])
  const compactionsLoading = Boolean(readCompactions && isEndpointActive && selectedSession && compactionsLoadedKey !== compactionsQueryKey)
  const currentCompactions = compactionsLoadedKey === compactionsQueryKey ? compactions : []
  const currentCompactionsError = compactionsLoadedKey === compactionsQueryKey ? compactionsError : ''
  const componentNotFound =
    Boolean(selectedComponentId) &&
    componentsLoadedKey === componentsRequestKey &&
    !currentComponentsError &&
    !selectedComponent
  const sessionNotFound =
    Boolean(selectedSessionId) &&
    sessionsLoadedKey === sessionsQueryKey &&
    !sessionsError &&
    !selectedSession
  const runDetailLookupReady = Boolean(readDetails && selectedComponent && selectedSessionId && selectedRunId)
  const directRunLookup = runDetailLookupReady && !selectedSession

  useEffect(() => {
    if (sessionTypeQuery !== componentType || requestedPage !== page) {
      void setQuery({ session_type: componentType, runs_page: page })
    }
  }, [componentType, sessionTypeQuery, requestedPage, page, setQuery])

  useEffect(() => {
    setCreatedAfterInput(toDateTimeInputValue(createdAfterQuery))
    setCreatedBeforeInput(toDateTimeInputValue(createdBeforeQuery))
    setRunStatusInput(runStatusQuery || '')
    setRunFilterError('')
  }, [createdAfterQuery, createdBeforeQuery, runStatusQuery])

  useEffect(() => {
    if (!runStatusQuery) return
    const normalizedStatus = normalizeRunStatus(runStatusQuery)
    if (normalizedStatus && normalizedStatus !== runStatusQuery) {
      void setQuery({ runs_status: normalizedStatus })
    }
  }, [runStatusQuery, setQuery])

  useEffect(() => {
    const controller = new AbortController()
    setComponents([])
    setComponentsLoadedKey('')
    setComponentsError('')
    if (!isEndpointActive || !readDirectory) {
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
          setComponentsLoadedKey(componentsRequestKey)
          setComponentsError(
            error instanceof Error
              ? error.message
              : `Unable to load ${componentTypeLabel[componentType].toLowerCase()}s.`
          )
        }
      })
    return () => controller.abort()
  }, [selectedEndpoint, authToken, isEndpointActive, componentType, componentsRequestKey, refreshKey, readDirectory])

  useEffect(() => {
    if (
      !isEndpointActive ||
      componentsLoading ||
      componentsLoadedKey !== componentsRequestKey ||
      componentsError ||
      selectedComponentId ||
      pickSession ||
      components.length === 0
    ) {
      return
    }
    void setQuery({ component_id: components[0].id })
  }, [pickSession, components, componentsError, componentsLoadedKey, componentsLoading, componentsRequestKey, isEndpointActive, selectedComponentId, setQuery])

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
  }, [selectedEndpoint, authToken, isEndpointActive, refreshKey, databasesRetry])

  useEffect(() => {
    const controller = new AbortController()
    setSessions([])
    setSessionsLoadedKey('')
    setPagination(null)
    setSessionsError('')
    if (!isEndpointActive || !readSessions || !selectedComponentId || !selectedComponent) {
      return () => controller.abort()
    }

    (componentType === 'workflow'
      ? getWorkflowSessionsAPI(
          selectedEndpoint,
          selectedComponentId,
          dbId || undefined,
          authToken,
          { page, limit: PAGE_SIZE, signal: controller.signal, selectedSessionId: workflowSessionLookupId.current, includeAll: true }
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
        if (dbId && response.data?.some((item) =>
          item.db_id != null && item.db_id !== dbId
        )) {
          throw new Error('AgentOS returned sessions outside the selected database.')
        }
        const lastPage = Math.max(1, response.meta?.total_pages ?? 1)
        const responsePage = Math.max(1, Math.min(response.meta?.page ?? page, lastPage))
        if (responsePage !== page) {
          void setQuery({ runs_page: responsePage })
          return
        }
        setSessions(response.data ?? [])
        setPagination(response.meta)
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
    return () => controller.abort()
  }, [selectedEndpoint, authToken, dbId, isEndpointActive, componentType, selectedComponentId, selectedComponent, page, sessionsQueryKey, setQuery, readSessions])

  useEffect(() => {
    if (
      !isEndpointActive ||
      sessionsLoading ||
      sessionsLoadedKey !== sessionsQueryKey ||
      sessionsError ||
      selectedSessionId ||
      pickSession ||
      !firstSessionId
    ) {
      return
    }
    void setQuery({ session_id: firstSessionId })
  }, [isEndpointActive, pickSession, firstSessionId, sessionsError, sessionsLoadedKey, sessionsLoading, sessionsQueryKey, selectedSessionId, setQuery])

  useEffect(() => {
    const controller = new AbortController()
    setRuns([])
    setRunsLoadedKey('')
    setRunsError('')
    if (
      !isEndpointActive ||
      !readHistory ||
      !selectedSessionId ||
      !selectedSession ||
      invalidRunFilter
    ) {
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
        status: normalizedRunStatus || undefined
      }
    )
      .then((items) => {
        if (controller.signal.aborted) return
        if (items.some((item) =>
          (dbId && item.db_id != null && item.db_id !== dbId) ||
          (item.session_id && item.session_id !== selectedSessionId)
        )) {
          throw new Error('AgentOS returned runs outside the selected session or database.')
        }
        setRuns(items)
        setRunsLoadedKey(runsQueryKey)
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setRunsLoadedKey(runsQueryKey)
          setRunsError(
            error instanceof Error
              ? error.message
              : `Unable to load ${componentTypeLabel[componentType].toLowerCase()} runs.`
          )
        }
      })
    return () => controller.abort()
  }, [selectedEndpoint, authToken, dbId, isEndpointActive, componentType, selectedSessionId, selectedSession, createdAfterQuery, createdBeforeQuery, invalidRunFilter, normalizedRunStatus, runsQueryKey, readHistory])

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
    if (createdAfter === createdAfterQuery && createdBefore === createdBeforeQuery && runStatus === runStatusQuery) return
    void setQuery({
      runs_created_after: createdAfter,
      runs_created_before: createdBefore,
      runs_status: runStatus,
      exact_record: null, run_id: null
    }, { history: 'push' })
  }

  const clearRunFilters = () => {
    setCreatedAfterInput('')
    setCreatedBeforeInput('')
    setRunStatusInput('')
    setRunFilterError('')
    void setQuery({
      runs_created_after: null,
      runs_created_before: null,
      runs_status: null,
      exact_record: null, run_id: null
    }, { history: 'push' })
  }

  useEffect(() => {
    const controller = new AbortController()
    setCompactions([])
    setCompactionsLoadedKey('')
    setCompactionsError('')
    if (!isEndpointActive || !readCompactions || !selectedSessionId || sessionsLoading || !selectedSession) {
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
        if (controller.signal.aborted) return
        setCompactions(items)
        setCompactionsLoadedKey(compactionsQueryKey)
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setCompactionsLoadedKey(compactionsQueryKey)
          setCompactionsError(
            error instanceof Error ? error.message : 'Unable to load session compactions.'
          )
        }
      })
    return () => controller.abort()
  }, [selectedEndpoint, authToken, dbId, isEndpointActive, selectedSessionType, selectedSessionId, selectedSession, sessionsLoading, compactionsQueryKey, readCompactions])

  useEffect(() => {
    if (
      !isEndpointActive ||
      !readDetails ||
      runsLoading ||
      runsLoadedKey !== runsQueryKey ||
      runsError ||
      selectedRunId ||
      runs.length === 0
    ) {
      return
    }
    void setQuery({ run_id: runs[0].run_id })
  }, [isEndpointActive, runs, runsError, runsLoadedKey, runsLoading, runsQueryKey, selectedRunId, setQuery, readDetails])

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
        if (dbId && 'db_id' in run && run.db_id !== dbId) {
          throw new Error('AgentOS returned a run from a different database.')
        }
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
        if (exactParent && !matchesRun(run, {
          type: componentType, component: selectedComponentId, db: dbId || '',
          session: selectedSessionId, run: selectedRunId
        })) {
          throw new Error('The selected parent run could not be verified.')
        }
        setRunDetailsResult({ key: runDetailsKey, run, owner: evidenceScope })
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
  }, [selectedEndpoint, authToken, dbId, isEndpointActive, componentType, selectedComponentId, selectedSessionId, selectedRunId, runDetailLookupReady, runDetailsKey, exactParent, evidenceScope])

  const databaseIds = Array.from(
    new Set([
      ...sessionDatabaseIds,
      ...currentComponents.flatMap((component) => (component.db_id ? [component.db_id] : [])),
      ...(dbId ? [dbId] : [])
    ])
  ).sort((left, right) => left.localeCompare(right))
  const currentPagination = sessionsLoadedKey === sessionsQueryKey ? pagination : null
  const pageCount = Math.max(1, currentPagination?.total_pages || 1)
  const changeSessionPage = (nextPage: number) => {
    void setQuery({ runs_page: nextPage, session_id: null, exact_record: null, run_id: null }, { history: 'push' })
  }
  const chooseSession = (sessionId: string) => {
    if (sessionId && sessionId !== selectedSessionId) {
      void setQuery({ session_id: sessionId, exact_record: null, run_id: null }, { history: 'push' })
    }
  }
  const returnToRunHistory = () => {
    if (!selectedSession) {
      void setQuery({ session_id: null, exact_record: null, run_id: null, runs_page: 1 }, { history: 'push' })
      sessionHistoryRef.current?.focus()
      return
    }
    const selectedRow = runHistoryRef.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
    const historyTarget = selectedRow ?? runHistoryRef.current
    historyTarget?.focus()
  }
  const openRunTraces = (runId: string, sessionId = selectedSessionId, database = dbId) => {
    // Push the complete destination at once so a later route cleanup cannot
    // overwrite the history entry restored by Back.
    const destination = new URLSearchParams({
      view: 'observability',
      observability_view: 'traces',
      trace_run_id: runId
    })
    if (database) destination.set('db_id', database)
    if (sessionId) destination.set('trace_session_id', sessionId)
    router.push('/?' + destination)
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

  const confirmedDb = dbId || (
    typeof runDetails?.db_id === 'string' ? runDetails.db_id :
      sessionDatabaseIds.length === 1 ? sessionDatabaseIds[0] : ''
  )
  const identity = {
    db: confirmedDb,
    type: componentType,
    component: selectedComponentId,
    session: selectedSessionId || '',
    run: selectedRunId || ''
  }
  const canCompare = readSessions && readHistory && runDetails && matchesRun(runDetails, identity)
  useEffect(() => {
    if (!runDetails || runDetailsResult?.owner !== evidenceScope || evidenceScope.signal.aborted) return
    useStore.setState((state) => ({
      evidence: {
        ...state.evidence,
        compare: {
          status: canCompare ? 'available' : 'unknown',
          time: Date.now(),
          source: 'Run identity',
          reason: canCompare
            ? 'The last inspected run has a verified session and component.'
            : !readSessions || !readHistory
              ? 'Comparison needs access to sessions and run history.'
              : 'The last inspected run lacks a verified database, session or component identity.'
        }
      }
    }))
  }, [canCompare, evidenceScope, runDetailsResult, runDetails, readSessions, readHistory])
  if (comparison && canCompare && matchesRun(runDetails, comparison.origin) &&
      confirmedDb === comparison.origin.db && componentType === comparison.origin.type) {
    return (
      <RunCompare
        key={runDetailsKey}
        current={identity}
        sessions={sessionOptions}
        page={page}
        pageCount={pageCount}
        pageSize={PAGE_SIZE}
        storage={selectedSession?.session_type}
        openTraces={(id) => openRunTraces(id.run, id.session, id.db)}
        exit={() => {
          useStore.setState({ comparison: undefined })
          requestAnimationFrame(() => runDetailsRef.current?.focus())
        }}
      />
    )
  }

  return (
    <main className="min-w-0 flex-1 overflow-y-auto bg-background">
      <div className="mx-auto min-w-0 max-w-[100rem] space-y-4 px-3 py-4 sm:px-6 sm:py-6">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0 flex-1 basis-64">
            <BackToOperations db={dbId} />
            <h1 className="text-3xl font-semibold tracking-tight text-primary sm:text-4xl">
              Sessions &amp; Runs
            </h1>
            <p className="mt-1.5 text-sm text-muted">
              Browse recorded runs and follow their workflow paths or traces.
            </p>
          </div>
          {readHistory && readSessions && <SaveViewButton />}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setRefreshKey((value) => value + 1)}
          >
            <RefreshCw className="size-3.5" />
            Refresh
          </Button>
        </header>

        {!isEndpointActive ? (
          <div className="flex min-h-48 items-center justify-center rounded-xl border border-primary/10 bg-card px-5 text-center text-sm text-muted">
            Connect to AgentOS to browse sessions and runs.
          </div>
        ) : (
          <>
            <section
              className="min-w-0 rounded-xl border border-primary/10 bg-card"
              aria-label="Run history filters"
            >
              <div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-3 p-4">
                <label className="min-w-0 text-xs font-medium text-muted">
                  Session type
                  <select
                    value={readDirectory ? componentType : ''}
                    onChange={(event) =>
                      void setQuery(
                        {
                          session_type: event.target.value,
                          component_id: null,
                          session_id: null,
                          exact_record: null, run_id: null,
                          runs_page: 1
                        },
                        { history: 'push' }
                      )
                    }
                    className={scopeControlClass}
                  >
                    {!readDirectory && <option value="" disabled>Choose a type</option>}
                    {(['agent', 'team', 'workflow'] as const).filter((type) => caps.visible(componentSource[type])).map((type) => (
                      <option key={type} value={type} disabled={!caps.allowed(componentSource[type])}>
                        {componentTypeLabel[type]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="min-w-0 text-xs font-medium text-muted">
                  {componentTypeLabel[componentType]}
                  <select
                    value={selectedComponent ? selectedComponentId : ''}
                    onChange={(event) =>
                      void setQuery(
                        {
                          component_id: event.target.value || null,
                          session_id: null,
                          exact_record: null, run_id: null,
                          runs_page: 1
                        },
                        { history: 'push' }
                      )
                    }
                    disabled={
                      componentsLoading || currentComponents.length === 0
                    }
                    className={scopeControlClass}
                  >
                    {!selectedComponent && (
                      <option value="">
                        {componentsLoading
                          ? 'Loading…'
                          : componentNotFound
                            ? 'Component not found'
                            : 'Select a component'}
                      </option>
                    )}
                    {currentComponents.map((component) => (
                      <option key={component.id} value={component.id}>
                        {component.name || component.id}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="min-w-0 text-xs font-medium text-muted">
                  Database
                  <select
                    value={dbId || ''}
                    onChange={(event) =>
                      void setQuery(
                        {
                          db_id: event.target.value || null,
                          session_id: null,
                          exact_record: null, run_id: null,
                          runs_page: 1
                        },
                        { history: 'push' }
                      )
                    }
                    disabled={databasesLoading}
                    className={scopeControlClass}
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
                  <div className="col-span-full">
                    <ErrorState
                      message={`Database list unavailable. AgentOS default remains usable. ${databasesError}`}
                      onRetry={() => setDatabasesRetry((value) => value + 1)}
                    />
                  </div>
                )}
                {!readDirectory && (
                  <p className="col-span-full text-sm text-muted" role="status">
                    {caps.reason(componentSource[componentType])} Choose another session type.
                  </p>
                )}
                {currentComponentsError && readDirectory && (
                  <div className="col-span-full">
                    <ErrorState
                      message={currentComponentsError}
                      onRetry={() => setRefreshKey((value) => value + 1)}
                    />
                  </div>
                )}
              </div>
              {readHistory && readSessions && <form
                className="flex min-w-0 flex-wrap items-end gap-3 border-t border-primary/10 p-4"
                onSubmit={applyRunFilters}
              >
                <label className="min-w-0 flex-[1_1_8rem] text-xs font-medium text-muted">
                  Status
                  <select
                    value={runStatusInput}
                    onChange={(event) => setRunStatusInput(event.target.value)}
                    className={filterControlClass}
                  >
                    <option value="">Any status</option>
                    {runStatusInput && !normalizeRunStatus(runStatusInput) && (
                      <option value={runStatusInput}>Unsupported status</option>
                    )}
                    {RUN_STATUS_VALUES.map((status) => (
                      <option key={status} value={status}>
                        {status}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="min-w-0 flex-[1_1_11rem] text-xs font-medium text-muted">
                  Created after
                  <input
                    type="datetime-local"
                    value={createdAfterInput}
                    onChange={(event) =>
                      setCreatedAfterInput(event.target.value)
                    }
                    className={filterControlClass}
                  />
                </label>
                <label className="min-w-0 flex-[1_1_11rem] text-xs font-medium text-muted">
                  Created before
                  <input
                    type="datetime-local"
                    value={createdBeforeInput}
                    onChange={(event) =>
                      setCreatedBeforeInput(event.target.value)
                    }
                    className={filterControlClass}
                  />
                </label>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="submit"
                    variant="outline"
                    size="sm"
                    disabled={!selectedSession}
                  >
                    Apply filters
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={
                      !hasActiveRunFilters &&
                      !createdAfterInput &&
                      !createdBeforeInput &&
                      !runStatusInput
                    }
                    onClick={clearRunFilters}
                  >
                    Clear
                  </Button>
                </div>
                {runFilterError && (
                  <p
                    role="alert"
                    className="basis-full text-xs leading-4 text-destructive"
                  >
                    {runFilterError}
                  </p>
                )}
              </form>}
            </section>

            {pickSession && !selectedSessionId && (
              <p className="rounded-lg border border-input bg-card px-4 py-3 text-sm" role="status">
                Select a session to apply these run filters.
              </p>
            )}
            <div className="grid min-w-0 items-start gap-4 min-[900px]:grid-cols-[minmax(11rem,14rem)_minmax(0,1fr)]">
              <aside
                ref={sessionHistoryRef}
                tabIndex={-1}
                className="min-w-0 rounded-xl border border-primary/10 bg-card focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                aria-labelledby="session-history-heading"
              >
                <div className="flex items-center justify-between gap-2 border-b border-primary/10 px-4 py-3">
                  <h2
                    id="session-history-heading"
                    className="text-base font-semibold text-primary"
                  >
                    Sessions
                  </h2>
                  {currentPagination && (
                    <span className="rounded bg-primaryAccent px-1.5 py-0.5 font-mono text-[11px] text-muted">
                      {currentPagination.total_count} total
                    </span>
                  )}
                </div>
                {!readSessions ? (
                  <p role="status" className="p-4 text-sm text-muted">{caps.reason('sessions')}</p>
                ) : sessionsLoading || componentsLoading ? (
                  <p role="status" className="p-4 text-sm text-muted">
                    Loading sessions…
                  </p>
                ) : sessionsLoadedKey === sessionsQueryKey && sessionsError ? (
                  <div className="p-3">
                    <ErrorState
                      message={sessionsError}
                      onRetry={() => setRefreshKey((value) => value + 1)}
                    />
                  </div>
                ) : componentNotFound ? (
                  <p role="status" className="p-4 text-sm text-muted">
                    The requested component was not found. Choose another
                    component to continue.
                  </p>
                ) : !currentSessions.length ? (
                  <p className="p-4 text-sm text-muted">
                    {selectedComponent
                      ? 'No sessions were found for this component and database.'
                      : 'Select a component to view its sessions.'}
                  </p>
                ) : (
                  <>
                    <label className="block min-w-0 px-4 py-3 text-xs font-medium text-muted min-[900px]:hidden">
                      Session
                      <select
                        value={selectedSession?.session_id || ''}
                        onChange={(event) => chooseSession(event.target.value)}
                        aria-controls="run-history"
                        className={scopeControlClass}
                      >
                        {!selectedSession && (
                          <option value="">Select a session</option>
                        )}
                        {currentSessions.map((session) => (
                          <option
                            key={session.session_id}
                            value={session.session_id}
                          >
                            {session.session_name || 'Unnamed session'} ·{' '}
                            {formatTimestamp(session.created_at)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <ul className="hidden divide-y divide-primary/10 min-[900px]:block">
                      {currentSessions.map((session) => (
                        <li key={session.session_id} className="min-w-0">
                          <button
                            type="button"
                            onClick={() => chooseSession(session.session_id)}
                            aria-pressed={
                              selectedSessionId === session.session_id
                            }
                            aria-controls="run-history"
                            className={
                              'block w-full min-w-0 border-l-2 px-3 py-2.5 text-left focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ' +
                              (selectedSessionId === session.session_id
                                ? 'border-ring bg-accent'
                                : 'border-transparent hover:bg-primaryAccent/50')
                            }
                          >
                            <span className="block text-sm font-medium text-primary [overflow-wrap:anywhere]">
                              {session.session_name || 'Unnamed session'}
                            </span>
                            <span
                              className="mt-0.5 block truncate font-mono text-[10px] text-muted"
                              title={session.session_id}
                            >
                              {session.session_id}
                            </span>
                            <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted">
                              <span className="inline-flex min-w-0 items-center gap-1">
                                <Clock3
                                  className="size-3 shrink-0"
                                  aria-hidden="true"
                                />
                                {formatTimestamp(session.created_at)}
                              </span>
                              {componentType === 'workflow' &&
                                session.session_type && (
                                  <span className="rounded bg-primaryAccent px-1.5 py-0.5 capitalize">
                                    {session.session_type} storage
                                  </span>
                                )}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                {(currentPagination || page > 1) && (
                  <nav
                    className="flex items-center justify-between gap-1 border-t border-primary/10 px-2 py-2"
                    aria-label="Session pagination"
                  >
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label="Previous session page"
                      disabled={page <= 1 || sessionsLoading}
                      onClick={() => changeSessionPage(Math.max(1, page - 1))}
                    >
                      <ChevronLeft className="size-4" />
                    </Button>
                    <span className="text-xs text-muted">
                      Page {page}{currentPagination && ` of ${pageCount}`}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label="Next session page"
                      disabled={page >= pageCount || sessionsLoading}
                      onClick={() =>
                        changeSessionPage(Math.min(pageCount, page + 1))
                      }
                    >
                      <ChevronRight className="size-4" />
                    </Button>
                  </nav>
                )}
              </aside>

              <div className={'grid min-w-0 items-start gap-4 ' + (readDetails || selectedRunId ? 'min-[1280px]:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]' : '')}>
                <div className="min-w-0 space-y-4">
                  <section
                    id="run-history"
                    ref={runHistoryRef}
                    tabIndex={-1}
                    className="min-w-0 rounded-xl border border-primary/10 bg-card focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                    aria-labelledby="run-history-heading"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-primary/10 px-4 py-3">
                      <div className="min-w-0">
                        <h2
                          id="run-history-heading"
                          className="text-base font-semibold text-primary [overflow-wrap:anywhere]"
                        >
                          {selectedComponent?.name || 'Run history'}
                        </h2>
                        {selectedSession && (
                          <p className="mt-0.5 text-xs text-muted [overflow-wrap:anywhere]">
                            {selectedSession.session_name || 'Unnamed session'}
                            {componentType === 'workflow' &&
                              ` · ${componentTypeLabel[selectedSessionType]} storage`}
                          </p>
                        )}
                      </div>
                      {readHistory && selectedSession && !invalidRunFilter && !currentRunsError && (
                        <span className="rounded bg-primaryAccent px-1.5 py-0.5 font-mono text-[11px] text-muted">
                          {runsLoading
                            ? 'Loading…'
                            : currentRuns.length +
                              (currentRuns.length === 1 ? ' run' : ' runs')}
                        </span>
                      )}
                    </div>
                    {!readHistory ? (
                      <p role="status" className="px-4 py-5 text-sm text-muted">{caps.reason('history')}</p>
                    ) : !selectedSession ? (
                      <p role="status" className="px-4 py-5 text-sm text-muted">
                        {sessionsLoading || componentsLoading
                          ? 'Loading sessions…'
                          : directRunLookup
                            ? 'The requested session is outside the list. Its exact run appears in Run details.'
                            : sessionNotFound
                              ? 'This session is unavailable on the current page. Choose a session to see its runs.'
                              : 'Select a session to see its runs.'}
                      </p>
                    ) : invalidRunFilter ? (
                      <p
                        role="alert"
                        className="px-4 py-5 text-sm text-destructive"
                      >
                        {unsupportedRunStatusQuery
                          ? 'The URL specifies an unsupported status. Choose a status or clear the filters.'
                          : 'The URL specifies an invalid date range. Enter a valid range or clear the filters.'}
                      </p>
                    ) : runsLoading ? (
                      <p role="status" className="px-4 py-5 text-sm text-muted">
                        Loading runs…
                      </p>
                    ) : currentRunsError ? (
                      <div className="p-4">
                        <ErrorState
                          message={currentRunsError}
                          onRetry={() => setRunsRetry((value) => value + 1)}
                        />
                      </div>
                    ) : !currentRuns.length ? (
                      <p className="px-4 py-5 text-sm text-muted">
                        {hasActiveRunFilters
                          ? 'No runs match these filters.'
                          : 'No runs are recorded for this session.'}
                      </p>
                    ) : (
                      <div
                        className="max-h-[28rem] overflow-auto rounded-b-xl focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                        tabIndex={0}
                        role="region"
                        aria-label="Run history table"
                      >
                        <table className="w-full table-fixed text-left text-xs sm:min-w-[25rem]">
                          <thead className="sticky top-0 z-10 bg-primaryAccent text-muted">
                            <tr>
                              <th
                                scope="col"
                                className="px-3 py-2.5 font-medium sm:w-[36%] sm:px-4"
                              >
                                Run
                              </th>
                              {showWorkItem && (
                                <th
                                  scope="col"
                                  className="hidden px-2 py-2.5 font-medium sm:table-cell"
                                >
                                  Work item
                                </th>
                              )}
                              <th
                                scope="col"
                                className="hidden w-[25%] px-2 py-2.5 font-medium sm:table-cell"
                                title="Local time"
                              >
                                Created
                              </th>
                              <th
                                scope="col"
                                className="w-[6.5rem] px-2 py-2.5 font-medium"
                              >
                                Status
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-primary/10">
                            {currentRuns.map((run) => {
                              const selected = selectedRunId === run.run_id
                              const workItem = workItemForRun(run)
                              const createdAt = formatTimestamp(run.created_at)
                              return (
                                <tr
                                  key={run.run_id}
                                  className={
                                    selected
                                      ? 'bg-accent'
                                      : 'hover:bg-primaryAccent/50'
                                  }
                                >
                                  <th
                                    scope="row"
                                    className="px-3 py-3 font-normal sm:px-4"
                                  >
                                    <button
                                      type="button"
                                      aria-pressed={selected}
                                      disabled={!readDetails}
                                      title={!readDetails ? caps.reason('runDetail') : undefined}
                                      aria-controls="selected-run-details"
                                      onClick={() => {
                                        if (!selected) {
                                          void setQuery(
                                            { exact_record: null, run_id: run.run_id },
                                            { history: 'push' }
                                          )
                                        }
                                        runDetailsRef.current?.focus()
                                      }}
                                      className="rounded text-left font-mono font-semibold text-brand underline underline-offset-4 [overflow-wrap:anywhere] focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                                    >
                                      {run.run_id}
                                    </button>
                                    <span className="mt-1 block text-[11px] text-muted [overflow-wrap:anywhere] sm:hidden">
                                      {workItem && <>{workItem} · </>}
                                      {createdAt}
                                    </span>
                                  </th>
                                  {showWorkItem && (
                                    <td className="hidden px-2 py-3 text-muted [overflow-wrap:anywhere] sm:table-cell">
                                      {workItem || (
                                        <span aria-label="Not returned">—</span>
                                      )}
                                    </td>
                                  )}
                                  <td className="hidden px-2 py-3 font-mono text-muted sm:table-cell">
                                    {createdAt}
                                  </td>
                                  <td className="px-2 py-3">
                                    <StatusBadge status={run.status} />
                                  </td>
                                </tr>
                              )
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </section>
                  {selectedSession && (
                    <details
                      key={`session-${selectedSession.session_id}`}
                      className="min-w-0 rounded-xl border border-primary/10 bg-card"
                    >
                      <summary className="cursor-pointer rounded-xl px-4 py-3 text-sm font-medium text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
                        Session record
                      </summary>
                      <div className="space-y-3 border-t border-primary/10 p-4 text-xs">
                        <dl className="grid min-w-0 gap-2">
                          <div>
                            <dt className="text-muted">Session ID</dt>
                            <dd className="mt-0.5 font-mono text-primary [overflow-wrap:anywhere]">
                              {selectedSession.session_id}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-muted">Storage type</dt>
                            <dd className="mt-0.5 text-primary">
                              {componentTypeLabel[selectedSessionType]}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-muted">Created</dt>
                            <dd className="mt-0.5 text-primary">
                              {formatTimestamp(selectedSession.created_at)}
                            </dd>
                          </div>
                        </dl>
                        <JsonDisclosure
                          label="Full session record"
                          value={selectedSession}
                        />
                      </div>
                    </details>
                  )}
                  {caps.visible('compactions') && selectedSessionId && selectedSession && (
                    <details
                      key={`compactions-${selectedSessionId}`}
                      className="min-w-0 rounded-xl border border-primary/10 bg-card"
                      aria-labelledby="session-compactions-heading"
                    >
                      <summary className="cursor-pointer rounded-xl px-4 py-3 text-sm font-medium text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring sm:px-5">
                        <span id="session-compactions-heading">
                          Session compactions
                        </span>
                        <span className="ml-2 text-xs font-normal text-muted">
                          {!readCompactions
                            ? 'Unavailable'
                            : compactionsLoading
                            ? 'Loading'
                            : currentCompactionsError
                              ? 'Error'
                              : `${currentCompactions.length} recorded`}
                        </span>
                      </summary>
                      <div className="border-t border-primary/10 px-4 pb-4 sm:px-5">
                        {!readCompactions ? (
                          <p role="status" className="p-3 text-xs text-muted">{caps.reason('compactions')}</p>
                        ) : compactionsLoading ? (
                          <p className="mt-3 rounded-lg border border-primary/10 bg-background p-3 text-xs text-muted">
                            Loading session compactions…
                          </p>
                        ) : currentCompactionsError ? (
                          <div className="mt-3">
                            <ErrorState
                              message={currentCompactionsError}
                              onRetry={() =>
                                setCompactionsRetry((current) => current + 1)
                              }
                            />
                          </div>
                        ) : currentCompactions.length === 0 ? (
                          <p className="mt-3 rounded-lg border border-primary/10 bg-background p-3 text-xs text-muted">
                            No compactions are recorded for this session.
                          </p>
                        ) : (
                          <ul className="mt-3 grid min-w-0 grid-cols-1 gap-2 md:grid-cols-2">
                            {currentCompactions.map((compaction, index) => (
                              <li
                                key={
                                  compaction.id ||
                                  `${compaction.run_id || 'compaction'}-${index}`
                                }
                                className="min-w-0 rounded-lg border border-primary/10 bg-background p-3"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="text-xs font-medium text-primary">
                                    Compaction {index + 1}
                                  </span>
                                  <span className="text-[10px] text-muted">
                                    {compaction.archived
                                      ? 'Archived history available'
                                      : 'Archived history unavailable'}
                                  </span>
                                </div>
                                <dl className="mt-2 grid min-w-0 grid-cols-2 gap-2 text-[10px]">
                                  <div className="min-w-0">
                                    <dt className="text-muted">
                                      Messages compacted
                                    </dt>
                                    <dd className="mt-0.5 break-words text-primary">
                                      {compaction.messages_compacted ??
                                        'Not returned'}
                                    </dd>
                                  </div>
                                  <div className="min-w-0">
                                    <dt className="text-muted">
                                      Tokens before → after
                                    </dt>
                                    <dd className="mt-0.5 break-words text-primary">
                                      {compaction.tokens_before ?? '—'} →{' '}
                                      {compaction.tokens_after ?? '—'}
                                    </dd>
                                  </div>
                                  <div className="col-span-2 min-w-0">
                                    <dt className="text-muted">Created</dt>
                                    <dd className="mt-0.5 break-words text-primary">
                                      {compaction.created_at
                                        ? new Date(
                                            compaction.created_at
                                          ).toLocaleString()
                                        : 'Time not recorded'}
                                    </dd>
                                  </div>
                                  {compaction.run_id && (
                                    <div className="col-span-2 min-w-0">
                                      <dt className="text-muted">Run ID</dt>
                                      <dd className="mt-0.5 break-all font-mono text-primary">
                                        {compaction.run_id}
                                      </dd>
                                    </div>
                                  )}
                                </dl>
                              </li>
                            ))}
                          </ul>
                        )}
                        <p className="mt-2 text-[10px] text-muted">
                          This API returns compaction metadata only; it does not
                          expose summary text or archived messages.
                        </p>
                      </div>
                    </details>
                  )}
                </div>
                {!readDetails ? (
                  (selectedRunId || caps.visible('runDetail')) && (
                    <p id="selected-run-details" role="status" className="p-3 text-sm text-muted">{caps.reason('runDetail')}</p>
                  )
                ) : <section
                  id="selected-run-details"
                  ref={runDetailsRef}
                  tabIndex={-1}
                  className="min-w-0 space-y-3 rounded-xl border border-t-2 border-primary/10 border-t-brand bg-card p-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring sm:p-4"
                  aria-labelledby="run-details-heading"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2
                      id="run-details-heading"
                      className="text-base font-semibold text-primary"
                    >
                      Run details
                    </h2>
                    {(selectedSession || directRunLookup) && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={returnToRunHistory}
                      >
                        <ChevronLeft className="size-3.5" aria-hidden="true" />
                        {selectedSession ? 'Run history' : 'Session list'}
                      </Button>
                    )}
                  </div>
                  <div className="min-w-0 space-y-3" key={runDetailsKey}>
                    {runDetailsError && (
                      <>
                        <p className="font-mono text-xs text-muted [overflow-wrap:anywhere]">
                          {selectedRunId}
                        </p>
                        <ErrorState
                          message={runDetailsError}
                          onRetry={() =>
                            setRunDetailsRetry((current) => current + 1)
                          }
                        />
                      </>
                    )}
                    {runDetailLookupReady && !runDetails && !runDetailsError ? (
                      <div
                        role="status"
                        className="rounded-xl border border-primary/10 p-5 text-sm text-muted"
                      >
                        Loading run details…
                      </div>
                    ) : runDetails ? (
                      <>
                        <div className="min-w-0 space-y-3 border-t border-primary/10 pt-3">
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="min-w-0">
                              <h3 className="font-mono text-sm text-primary [overflow-wrap:anywhere]">
                                {runDetails.run_id}
                              </h3>
                              <p className="mt-1 break-words text-xs text-muted">
                                {selectedComponent?.name ||
                                  runDetails.workflow_id ||
                                  runDetails.agent_id ||
                                  runDetails.team_id ||
                                  selectedComponentId}
                                {workItemForRun(runDetails) &&
                                  ' · ' + workItemForRun(runDetails)}
                                {' · '}
                                {formatTimestamp(runDetails.created_at)}
                              </p>
                            </div>
                            <StatusBadge status={runDetails.status} />
                          </div>

                          <div className="flex flex-wrap gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={!canCompare}
                              onClick={() => useStore.setState({ comparison: { origin: identity } })}
                            >
                              Compare runs
                            </Button>
                            {!canCompare && (
                              <p className="text-xs text-muted">
                                {!readSessions || !readHistory
                                  ? 'Comparison needs access to sessions and run history.'
                                  : !confirmedDb
                                  ? 'Select a database above to compare runs.'
                                  : 'Comparison requires a parent run with verified session and component IDs.'}
                              </p>
                            )}
                            {componentType === 'workflow' && caps.visible('workflows') && (
                              <Button
                                type="button"
                                disabled={!caps.allowed('workflows')}
                                size="sm"
                                onClick={() =>
                                  openWorkflowRun(runDetails.run_id)
                                }
                              >
                                <WorkflowIcon className="size-3.5" /> View
                                workflow path
                              </Button>
                            )}
                            {caps.visible('traces') && <Button
                              type="button"
                              disabled={!caps.allowed('traces')}
                              variant="outline"
                              size="sm"
                              onClick={() => openRunTraces(runDetails.run_id)}
                            >
                              <Activity className="size-3.5" /> View traces for
                              this run
                            </Button>}
                          </div>

                          <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8.5rem),1fr))] gap-2">
                            {runSummary.map(([label, value]) => (
                              <div
                                key={label}
                                className="min-w-0 rounded-lg border border-primary/10 bg-primaryAccent/30 p-3"
                              >
                                <dt className="text-[10px] uppercase text-muted">
                                  {label}
                                </dt>
                                <dd className="mt-1 text-sm font-medium text-primary [overflow-wrap:anywhere]">
                                  {value}
                                </dd>
                              </div>
                            ))}
                          </dl>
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
                                  <JsonDisclosure
                                    label="Run error details"
                                    value={runError}
                                  />
                                </div>
                              )
                            ) : (
                              <p className="mt-2 text-xs leading-5 text-destructive">
                                AgentOS marked this run as ERROR but did not
                                return a run-level error detail. Any returned
                                step errors and events are shown below.
                              </p>
                            )}
                          </section>
                        )}

                        <section
                          className="min-w-0 rounded-xl border border-primary/10 p-4 sm:p-5"
                          aria-labelledby="run-context-heading"
                        >
                          <h3
                            id="run-context-heading"
                            className="text-xs font-medium uppercase tracking-wide text-primary"
                          >
                            Run input and output
                          </h3>
                          <div className="mt-3 space-y-2">
                            {runDetails.run_input != null ? (
                              <JsonDisclosure
                                label="Run input"
                                value={runDetails.run_input}
                              />
                            ) : (
                              <p className="rounded-lg border border-primary/10 bg-background p-3 text-xs text-muted">
                                Run input not returned.
                              </p>
                            )}
                            {runDetails.content != null ? (
                              <JsonDisclosure
                                label="Run output"
                                value={runDetails.content}
                              />
                            ) : (
                              <p className="rounded-lg border border-primary/10 bg-background p-3 text-xs text-muted">
                                Run output not returned.
                              </p>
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
                                {workflowStepResults.map(
                                  ({ step, path, depth }) => (
                                    <details
                                      key={path}
                                      className="min-w-0 rounded-xl border border-primary/10 bg-primaryAccent/20"
                                      style={{
                                        marginInlineStart: `${Math.min(depth, 4) * 12}px`
                                      }}
                                    >
                                      <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 p-3">
                                        <span className="min-w-0 break-words text-sm font-medium text-primary">
                                          {step.step_name ||
                                            step.executor_name ||
                                            `Step ${path}`}
                                        </span>
                                        <StatusBadge
                                          status={stepStatus(step)}
                                        />
                                      </summary>
                                      <div className="space-y-3 border-t border-primary/10 p-3">
                                        <div className="break-all font-mono text-[10px] text-muted">
                                          Step path {path}
                                        </div>
                                        <div className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                                          <div>
                                            <span className="text-muted">
                                              Type:{' '}
                                            </span>
                                            <span className="break-words text-primary">
                                              {step.step_type ||
                                                step.executor_type ||
                                                'Not returned'}
                                            </span>
                                          </div>
                                          <div>
                                            <span className="text-muted">
                                              Executor:{' '}
                                            </span>
                                            <span className="break-words text-primary">
                                              {step.executor_name ||
                                                'Not returned'}
                                            </span>
                                          </div>
                                        </div>
                                        {step.error && (
                                          <p className="break-words rounded-lg bg-destructive/10 p-3 text-xs text-destructive">
                                            {step.error}
                                          </p>
                                        )}
                                        {step.content !== undefined && (
                                          <JsonDisclosure
                                            label="Step output"
                                            value={step.content}
                                          />
                                        )}
                                        <JsonDisclosure
                                          label="Full step result"
                                          value={step}
                                        />
                                      </div>
                                    </details>
                                  )
                                )}
                              </div>
                            ) : (
                              <p className="mt-3 text-xs text-muted">
                                AgentOS did not return step results for this
                                run.
                              </p>
                            )}
                          </div>
                        ) : (
                          <div className="min-w-0 rounded-xl border border-primary/10 p-4 sm:p-5">
                            <h3 className="text-xs font-medium uppercase tracking-wide text-primary">
                              {componentTypeLabel[componentType]} run data
                            </h3>
                            <p className="mt-2 text-xs leading-5 text-muted">
                              AgentOS returns message, tool and runtime data for
                              this run. Fields not present in the response
                              remain marked as unavailable.
                            </p>
                            <div className="mt-3 space-y-2">
                              {runDetails.messages !== undefined && (
                                <JsonDisclosure
                                  label={disclosureLabel(
                                    'Messages',
                                    runDetails.messages
                                  )}
                                  value={runDetails.messages}
                                />
                              )}
                              {runDetails.tools !== undefined && (
                                <JsonDisclosure
                                  label={disclosureLabel(
                                    'Tool calls',
                                    runDetails.tools
                                  )}
                                  value={runDetails.tools}
                                />
                              )}
                              {runDetails.events !== undefined && (
                                <JsonDisclosure
                                  label={disclosureLabel(
                                    'Events',
                                    runDetails.events
                                  )}
                                  value={runDetails.events}
                                />
                              )}
                              {runDetails.reasoning_steps !== undefined && (
                                <JsonDisclosure
                                  label={disclosureLabel(
                                    'Reasoning steps',
                                    runDetails.reasoning_steps
                                  )}
                                  value={runDetails.reasoning_steps}
                                />
                              )}
                              {runDetails.references !== undefined && (
                                <JsonDisclosure
                                  label={disclosureLabel(
                                    'References',
                                    runDetails.references
                                  )}
                                  value={runDetails.references}
                                />
                              )}
                              {runDetails.citations !== undefined && (
                                <JsonDisclosure
                                  label={disclosureLabel(
                                    'Citations',
                                    runDetails.citations
                                  )}
                                  value={runDetails.citations}
                                />
                              )}
                              {runDetails.session_state !== undefined && (
                                <JsonDisclosure
                                  label="Session state"
                                  value={runDetails.session_state}
                                />
                              )}
                            </div>
                          </div>
                        )}

                        {componentType === 'workflow' && (
                          <section className="min-w-0 rounded-xl border border-primary/10 p-4 sm:p-5">
                            <h3 className="text-xs font-medium uppercase tracking-wide text-primary">
                              Workflow run evidence
                            </h3>
                            <p className="mt-1 text-[11px] text-muted">
                              Events, executor runs, session state, and metrics
                              are displayed only when returned by AgentOS.
                            </p>
                            <div className="mt-3 space-y-2">
                              {runDetails.events !== undefined && (
                                <JsonDisclosure
                                  label={disclosureLabel(
                                    'Events',
                                    runDetails.events
                                  )}
                                  value={runDetails.events}
                                />
                              )}
                              {runDetails.step_executor_runs !== undefined && (
                                <JsonDisclosure
                                  label={disclosureLabel(
                                    'Executor runs',
                                    runDetails.step_executor_runs
                                  )}
                                  value={runDetails.step_executor_runs}
                                />
                              )}
                              {runDetails.session_state !== undefined && (
                                <JsonDisclosure
                                  label="Session state"
                                  value={runDetails.session_state}
                                />
                              )}
                              {runDetails.metrics !== undefined && (
                                <JsonDisclosure
                                  label="Run metrics"
                                  value={runDetails.metrics}
                                />
                              )}
                              {runDetails.step_requirements !== undefined && (
                                <JsonDisclosure
                                  label="Step requirements"
                                  value={runDetails.step_requirements}
                                />
                              )}
                            </div>
                          </section>
                        )}

                        <JsonDisclosure
                          label={`Full ${componentTypeLabel[componentType]} run response`}
                          value={runDetails}
                        />
                      </>
                    ) : !runDetailsError ? (
                      <p className="text-sm text-muted">
                        Select a run to inspect its results.
                      </p>
                    ) : null}
                  </div>
                </section>}
              </div>
            </div>
          </>
        )}
      </div>
    </main>
  )
}

export default RunExplorer
