import type { RecentActivity } from '@/components/overview/recentActivity'
import type {
  RunTarget,
  getSystemApprovals,
  getSystemScheduleRuns,
  getSystemSchedules
} from '@/components/system/systemReads'
import type { QueueStats } from '@/types/os'

export const eventTypes = [
  'Run failed',
  'Schedule failed',
  'Pending approval',
  'Run paused',
  'Queued jobs',
  'Source unavailable'
] as const
export type EventType = (typeof eventTypes)[number]
export type ActionEvent = {
  key: string
  kind: EventType
  title: string
  source: string
  evidence: string
  checked?: number
  wait?: number
  related?: {
    target?: RunTarget
    dbId?: string
    sessionId?: string
    runId?: string
  }
  retry?: () => void
}
export type OperationsReturn = {
  db: string
  page: number
  schedulePage: number
  historyPage: number
  expanded: string
  jobsPage?: number
  filter: string
  order: string
  focus: string
  top: number
  runDb: string
}
export function waitSeconds(created?: number, checked?: number) {
  if (
    created === undefined ||
    checked === undefined ||
    !Number.isFinite(checked) ||
    !Number.isFinite(created) ||
    created < 0 ||
    created > checked / 1000
  )
    return
  return Math.floor(checked / 1000 - created)
}
function waitValue(seconds?: number | null) {
  return seconds != null && Number.isFinite(seconds) && seconds >= 0
    ? seconds
    : undefined
}
export function waiting(seconds?: number) {
  const age = waitValue(seconds)
  if (age === undefined) return 'Unknown wait'
  return age < 60 ? Math.floor(age) + ' sec' : Math.floor(age / 60) + ' min'
}
export function orderedEvents(
  events: ActionEvent[],
  filter: string,
  order: string
) {
  return events
    .filter((e) => !filter || e.kind === filter)
    .sort((a, b) => {
      const priority = eventTypes.indexOf(a.kind) - eventTypes.indexOf(b.kind)
      const age = (waitValue(b.wait) ?? -1) - (waitValue(a.wait) ?? -1)
      return order === 'wait' ? age || priority : priority || age
    })
}

function runTime(value?: string | number) {
  if (typeof value === 'string') return Date.parse(value)
  if (typeof value === 'number' && value >= 0)
    return value < 1e12 ? value * 1000 : value
  return NaN
}

// The preview order is not an ordering guarantee. Never guess between tied
// parent runs, or between parents with incomplete timestamps.
export function latestParent<
  T extends {
    parentRunId?: string
    componentId?: string
    createdAt?: number | string
  }
>(previews: T[], componentId: string) {
  const parents = previews.filter(
    (r) => !r.parentRunId && (!r.componentId || r.componentId === componentId)
  )
  if (parents.length < 2) return { run: parents[0] }
  if (parents.some((r) => !Number.isFinite(runTime(r.createdAt))))
    return { uncertain: true }
  parents.sort((a, b) => runTime(b.createdAt) - runTime(a.createdAt))
  return runTime(parents[0].createdAt) === runTime(parents[1].createdAt)
    ? { uncertain: true }
    : { run: parents[0] }
}

type Source<T> = { data?: T; checked?: number }

export function historyTarget(target?: RunTarget, reported?: RunTarget | null) {
  if (reported === undefined) return target
  if (reported && target?.type === reported.type && target.id === reported.id)
    return target
}

type Inputs = {
  db: string
  activity: Source<RecentActivity[]> & { retry: () => void }
  approvals: Source<Awaited<ReturnType<typeof getSystemApprovals>>['records']>
  queue: Source<QueueStats>
  schedule?: Awaited<ReturnType<typeof getSystemSchedules>>['records'][number]
  history: Source<Awaited<ReturnType<typeof getSystemScheduleRuns>>['records']>
}
export function buildEvents({
  db,
  activity,
  approvals,
  queue,
  schedule,
  history
}: Inputs) {
  const events: ActionEvent[] = []
  for (const item of activity.data || []) {
    const { session, run, componentId, type } = item
    const key =
      'sample-' +
      JSON.stringify([db, type, componentId, session.session_id, run?.runId])
    if (item.runError) {
      events.push({
        key,
        kind: 'Source unavailable',
        title: session.session_id,
        source: db + ' · Run previews',
        evidence: ['Could not verify the latest parent run.', item.failure]
          .filter(Boolean)
          .join(' · '),
        checked: activity.checked,
        retry: activity.retry
      })
      continue
    }
    const status = run?.status?.toUpperCase()
    if (!run || !status || !['FAILED', 'ERROR', 'PAUSED'].includes(status))
      continue
    events.push({
      key,
      kind: status === 'PAUSED' ? 'Run paused' : 'Run failed',
      title:
        (session.session_name || componentId || session.session_id) +
        ' · Run ' +
        run.runId,
      checked: activity.checked,
      source: db + ' · Recent runs',
      evidence: 'Latest parent · ' + status,
      related: {
        target: type && componentId ? { type, id: componentId } : undefined,
        dbId: db,
        sessionId: session.session_id,
        runId: run.runId
      }
    })
  }
  for (const r of approvals.data || []) {
    if (r.status && r.status.toLowerCase() !== 'pending') continue
    events.push({
      key: 'approval-' + r.id,
      kind: 'Pending approval',
      title: r.sourceName || r.id,
      checked: approvals.checked,
      source: 'Deployment · Pending approvals',
      evidence: [r.id, r.approvalType, r.status].filter(Boolean).join(' · '),
      wait: waitSeconds(r.sourceAt, approvals.checked),
      related: r
    })
  }
  const queued = queue.data?.counts.queued
  if (queued !== undefined && queued > 0) {
    events.push({
      key: 'queued',
      kind: 'Queued jobs',
      title: queued + ' queued · Oldest wait',
      checked: queue.checked,
      source: 'Deployment · Queue statistics',
      evidence: 'Longest wait across queued jobs at read time.',
      wait: waitValue(queue.data?.oldest_queued_age_seconds)
    })
  }
  if (schedule) {
    for (const r of history.data || []) {
      if (
        r.scheduleId !== schedule.id ||
        !['ERROR', 'FAILED'].includes(r.status?.toUpperCase() || '')
      )
        continue
      events.push({
        key: 'history-' + JSON.stringify([schedule.id, r.id]),
        kind: 'Schedule failed',
        title: schedule.name || schedule.id,
        checked: history.checked,
        source: 'Deployment · Schedule history',
        evidence:
          r.status +
          ' · ' +
          (r.triggeredAt !== undefined
            ? new Date(r.triggeredAt * 1000).toLocaleString()
            : 'Time unknown'),
        related: {
          ...r,
          target: historyTarget(schedule.target, r.reportedTarget)
        }
      })
    }
  }
  return events
}
