import { workspaceFetch } from '@/control/transport'
import { APIRoutes, resolveAgentOSRequestUrl } from '@/api/routes'
import { readJson, readPageMeta, usableId } from '@/api/os'
import type { SessionComponentType } from '@/types/os'

export type RunTarget = { type: SessionComponentType; id: string }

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
      return 'Temporarily unavailable. Try again later.'
    default:
      return `AgentOS returned HTTP ${status}.`
  }
}

const readPage = async <T extends { id: string }>(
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
    response = await workspaceFetch(url, {
      cache: 'no-store',
      headers: authToken ? { Authorization: `Bearer ${authToken}` } : undefined,
      signal: requestSignal
    })
    if (!response.ok)
      throw new SystemReadError(
        systemReadStatus(response.status),
        response.status
      )
    payload = await readJson(response)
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
  const seen = new Set<string>()
  const records = payload.data.map((raw: unknown) => {
    const item = isRecord(raw) && usableId(raw.id) ? project(raw) : undefined
    if (!item || seen.has(item.id))
      throw new SystemReadError(
        'AgentOS returned a missing or ambiguous record identity.',
        response.status
      )
    seen.add(item.id)
    return item
  })
  const meta = readPageMeta(payload.meta, Number(query.page || 1), records.length)
  return {
    records,
    page: meta.page,
    totalPages: meta.totalPages,
    totalCount: meta.totalCount,
    httpStatus: response.status,
    checkedAt: new Date().toISOString()
  }
}

export const runTarget = (
  type: unknown,
  id: unknown
): RunTarget | undefined => {
  if (
    usableId(id) &&
    (type === 'agent' || type === 'team' || type === 'workflow')
  ) {
    return { type, id }
  }
}

function relatedIds(record: Record<string, unknown>) {
  const { session_id, run_id, db_id } = record
  // An invalid explicit database must never fall back to the only visible DB.
  const validDB = db_id == null || usableId(db_id)
  return {
    sessionId: validDB && usableId(session_id) ? session_id : undefined,
    runId: usableId(run_id) ? run_id : undefined,
    dbId: usableId(db_id) ? db_id : undefined
  }
}

export const runHref = (
  target?: RunTarget,
  sessionId?: string,
  runId?: string,
  dbId?: string
) => {
  if (!target || !sessionId || !runId || !dbId) return undefined
  return `/?${new URLSearchParams({
    view: 'runs',
    db_id: dbId,
    session_type: target.type,
    component_id: target.id,
    session_id: sessionId,
    run_id: runId
  })}`
}

// Absence permits the schedule's target, but conflicting evidence never does.
function reportedTarget(record: Record<string, unknown>): RunTarget | null | undefined {
  const fields = [
    ['agent', record.agent_id],
    ['team', record.team_id],
    ['workflow', record.workflow_id]
  ].filter(([, id]) => id != null)
  if (record.target_type != null || record.target_id != null)
    fields.push([record.target_type, record.target_id])
  if (record.component_type != null || record.component_id != null)
    fields.push([record.component_type, record.component_id])
  let current: RunTarget | undefined
  for (const [type, id] of fields) {
    const next = runTarget(type, id)
    if (!next || (current && (current.id !== next.id || current.type !== next.type))) return null
    current = next
  }
  return current
}

const projectApproval = (record: Record<string, unknown>) => {
  const id = text(record.id)
  if (!id) return undefined
  return {
    id,
    target: reportedTarget(record) ?? undefined,
    status: text(record.status),
    sourceType: text(record.source_type),
    sourceName: text(record.source_name),
    approvalType: text(record.approval_type),
    pauseType: text(record.pause_type),
    runStatus: text(record.run_status),
    sourceAt: number(record.created_at),
    ...relatedIds(record)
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
  const scheduleId = record.schedule_id
  if (!id || !usableId(scheduleId)) return undefined
  return {
    id,
    scheduleId,
    reportedTarget: reportedTarget(record),
    attempt: number(record.attempt),
    status: text(record.status),
    httpStatus: number(record.status_code),
    triggeredAt: number(record.triggered_at),
    completedAt: number(record.completed_at),
    ...relatedIds(record)
  }
}

export const getSystemScheduleRuns = (
  endpoint: string,
  scheduleId: string,
  authToken: string,
  signal?: AbortSignal,
  page=1
) =>
  readPage(
    `${resolveAgentOSRequestUrl(endpoint)}/schedules/${encodeURIComponent(scheduleId)}/runs`,
    {
      page: String(page),
      limit: String(PAGE_SIZE)
    },
    (record) => {
      const run = projectScheduleRun(record)
      if (run && run.scheduleId !== scheduleId)
        throw new SystemReadError('AgentOS returned history for a different schedule.')
      return run
    },
    authToken,
    signal
  )
