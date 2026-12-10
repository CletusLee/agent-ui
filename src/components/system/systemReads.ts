import { APIRoutes, resolveAgentOSRequestUrl } from '@/api/routes'
import type { SessionComponentType } from '@/types/os'

type RunTarget = { type: SessionComponentType; id: string }

const PAGE_SIZE = 10
const REQUEST_TIMEOUT = 15_000

export const systemRequestSignal = (
  signal?: AbortSignal,
  timeout = AbortSignal.timeout(REQUEST_TIMEOUT)
) => (signal ? AbortSignal.any([signal, timeout]) : timeout)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value))

const text = (value: unknown) =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined

const number = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

export class SystemReadError extends Error {
  constructor(
    message: string,
    readonly httpStatus?: number
  ) {
    super(message)
  }
}

export const systemReadStatus = (status: number) => {
  switch (status) {
    case 401:
      return 'AgentOS authentication is required.'
    case 403:
      return 'The current AgentOS token does not have permission.'
    case 404:
      return 'This endpoint is unavailable in the current deployment.'
    case 503:
      return 'This capability is unavailable. Check the AgentOS deployment configuration.'
    default:
      return `AgentOS returned HTTP ${status}.`
  }
}

const readPage = async <T>(
  route: string,
  query: Record<string, string | undefined>,
  project: (record: Record<string, unknown>) => T | undefined,
  authToken: string,
  signal?: AbortSignal
) => {
  const url = new URL(route)
  Object.entries(query).forEach(([key, value]) => {
    if (value !== undefined) url.searchParams.set(key, value)
  })

  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT)
  const requestSignal = systemRequestSignal(signal, timeout)
  let response: Response
  let payload: unknown
  try {
    response = await fetch(url, {
      cache: 'no-store',
      headers: authToken ? { Authorization: `Bearer ${authToken}` } : undefined,
      signal: requestSignal
    })
    if (!response.ok)
      throw new SystemReadError(
        systemReadStatus(response.status),
        response.status
      )
    payload = await response.json()
  } catch (error) {
    if (!signal?.aborted && timeout.aborted) {
      throw new SystemReadError('AgentOS did not respond within 15 seconds.')
    }
    throw error
  }

  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new SystemReadError(
      'AgentOS returned an unexpected list response.',
      response.status
    )
  }
  const records = payload.data.flatMap((raw: unknown) => {
    if (!isRecord(raw)) return []
    const item = project(raw)
    return item ? [item] : []
  })
  if (records.length !== payload.data.length) {
    throw new SystemReadError(
      'AgentOS returned records without a usable identity.',
      response.status
    )
  }
  const meta = isRecord(payload.meta) ? payload.meta : {}
  return {
    records,
    page: number(meta.page) ?? Number(query.page || 1),
    totalPages: number(meta.total_pages),
    totalCount: number(meta.total_count),
    httpStatus: response.status,
    checkedAt: new Date().toISOString()
  }
}

export const runTarget = (
  type: unknown,
  id: unknown
): RunTarget | undefined => {
  const targetId = text(id)
  if (
    targetId &&
    (type === 'agent' || type === 'team' || type === 'workflow')
  ) {
    return { type, id: targetId }
  }
}

export const runHref = (
  target?: RunTarget,
  sessionId?: string,
  runId?: string
) => {
  if (!target || !sessionId || !runId) return undefined
  return `/?${new URLSearchParams({
    view: 'runs',
    session_type: target.type,
    component_id: target.id,
    session_id: sessionId,
    run_id: runId
  })}`
}

const projectApproval = (record: Record<string, unknown>) => {
  const id = text(record.id)
  if (!id) return undefined
  const targets = [
    runTarget('agent', record.agent_id),
    runTarget('team', record.team_id),
    runTarget('workflow', record.workflow_id)
  ].filter((target) => target !== undefined)
  const target = targets.length === 1 ? targets[0] : undefined
  return {
    id,
    target,
    status: text(record.status),
    sourceType: text(record.source_type),
    sourceName: text(record.source_name),
    approvalType: text(record.approval_type),
    pauseType: text(record.pause_type),
    runStatus: text(record.run_status),
    sourceAt: number(record.created_at),
    href: runHref(target, text(record.session_id), text(record.run_id))
  }
}

export const getSystemApprovals = (
  endpoint: string,
  filters: { page: number; limit?: number; status?: string },
  authToken: string,
  signal?: AbortSignal
) =>
  readPage(
    APIRoutes.GetApprovals(endpoint),
    {
      page: String(filters.page),
      limit: String(filters.limit ?? PAGE_SIZE),
      status: filters.status
    },
    projectApproval,
    authToken,
    signal
  )

const projectSchedule = (record: Record<string, unknown>) => {
  const id = text(record.id)
  if (!id) return undefined
  return {
    id,
    name: text(record.name),
    target: runTarget(record.target_type, record.target_id),
    enabled: typeof record.enabled === 'boolean' ? record.enabled : undefined,
    cron: text(record.cron_expr),
    timezone: text(record.timezone),
    nextRunAt: number(record.next_run_at)
  }
}

export const getSystemSchedules = (
  endpoint: string,
  page: number,
  enabled: boolean | undefined,
  authToken: string,
  signal?: AbortSignal
) =>
  readPage(
    `${resolveAgentOSRequestUrl(endpoint)}/schedules`,
    {
      page: String(page),
      limit: String(PAGE_SIZE),
      enabled: enabled === undefined ? undefined : String(enabled)
    },
    projectSchedule,
    authToken,
    signal
  )

const projectScheduleRun = (record: Record<string, unknown>) => {
  const id = text(record.id)
  const scheduleId = text(record.schedule_id)
  if (!id || !scheduleId) return undefined
  return {
    id,
    scheduleId,
    attempt: number(record.attempt),
    status: text(record.status),
    httpStatus: number(record.status_code),
    triggeredAt: number(record.triggered_at),
    completedAt: number(record.completed_at),
    runId: text(record.run_id),
    sessionId: text(record.session_id)
  }
}

export const getSystemScheduleRuns = (
  endpoint: string,
  scheduleId: string,
  authToken: string,
  signal?: AbortSignal
) =>
  readPage(
    `${resolveAgentOSRequestUrl(endpoint)}/schedules/${encodeURIComponent(scheduleId)}/runs`,
    {
      page: '1',
      limit: String(PAGE_SIZE)
    },
    projectScheduleRun,
    authToken,
    signal
  )
