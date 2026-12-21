'use client'

import { useCapabilities } from '@/hooks/useCapabilities'
import { useActiveProviderScope } from '@/hooks/useProviders'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import Link from 'next/link'
import {
  Activity, ArrowUpRight, Boxes, Database, History, RefreshCw, Users, Workflow
} from 'lucide-react'
import { useQueryState } from 'nuqs'

import {
  isRbac403Message,
  getAgentOSConfigSummaryAPI,
  getAgentOSHealthAPI,
  getAgentOSInfoAPI,
  getQueueStatsAPI
} from '@/api/os'
import { readRevisionByPreference } from '@/providers/resolver'
import { getSystemApprovals, getSystemSchedules } from '@/components/system/systemReads'
import { Button } from '@/components/ui/button'
import { useActivityIndex } from '@/search/useActivityIndex'
import { useStore } from '@/store'
import { readRecentActivity, type RecentActivity } from './recentActivity'

type Source<T> = {
  data?: T
  error?: string
  loading: boolean
  checkedAt?: number
  refresh: () => void
}

function useOverviewSource<T>(
  read: (signal: AbortSignal) => Promise<T>,
  refreshAll: number,
  enabled = true,
  initial?: { data: T; checkedAt?: number }
): Source<T> {
  const [attempt, setAttempt] = useState(0)
  const useInitial = !!initial && !attempt && !refreshAll
  const [result, setResult] = useState<{
    read: typeof read
    refreshAll: number
    attempt: number
    data?: T
    error?: string
    checkedAt: number
  }>()
  useEffect(() => {
    if (!enabled || useInitial) {
      setResult(undefined)
      return
    }
    const controller = new AbortController()
    void read(controller.signal).then((data) => {
      if (!controller.signal.aborted) {
        setResult({ read, refreshAll, attempt, data, checkedAt: Date.now() })
      }
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setResult({
          read, refreshAll, attempt,
          error: error instanceof Error ? error.message : 'The request could not be completed.',
          checkedAt: Date.now()
        })
      }
    })
    return () => controller.abort()
  }, [read, refreshAll, attempt, enabled, useInitial])
  const current = enabled && result?.read === read && result.refreshAll === refreshAll && result.attempt === attempt
    ? result
    : undefined
  return {
    data: enabled && useInitial ? initial.data : current?.data,
    error: current?.error,
    checkedAt: useInitial ? initial.checkedAt : current?.checkedAt,
    loading: enabled && !useInitial && !current,
    refresh: () => setAttempt((value) => value + 1)
  }
}

function formatTime(value?: number | string | null) {
  if (value === undefined || value === null || value === '') return 'Not returned'
  const milliseconds = typeof value === 'number' && Math.abs(value) < 1e12 ? value * 1000 : value
  const date = new Date(milliseconds)
  return Number.isNaN(date.getTime()) ? 'Not returned' : date.toLocaleString()
}

function sourceError(message: string, isManaged = false) {
  const status = message.match(/\b(401|403|404|5\d{2})\b/)?.[1]
  if (status === '401') return 'Authentication required (HTTP 401).'
  if (status === '403') {
    return isManaged
      ? 'Request access to this source under Control Plane → Accounts & Permissions.'
      : 'The current token cannot read this source (HTTP 403).'
  }
  if (status === '404') return 'Source unavailable on this AgentOS (HTTP 404).'
  if (status === '503') return 'Source temporarily unavailable or unconfigured (HTTP 503).'
  return message
}

function SourceNotice({ source, label }: { source: Source<unknown>; label: string }) {
  const offline = useStore((state) => state.agentOSOffline)
  const selectedEndpoint = useStore((state) => state.selectedEndpoint)
  const isManaged = selectedEndpoint.includes('/api/control-plane/v1/runtimes/')
  if (source.loading) return <p role="status" className="text-sm text-muted">Loading {label}…</p>
  if (!source.error) return null
  if (offline && !/\b(?:401|403|404|5\d{2})\b/.test(source.error)) return null
  const isRbacRestricted = isManaged && isRbac403Message(source.error)
  return (
    <div
      role="status"
      className={
        isRbacRestricted
          ? 'flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300/60 bg-amber-50/70 p-3'
          : 'flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/20 bg-destructive/5 p-3'
      }
    >
      <p className={`min-w-0 text-xs [overflow-wrap:anywhere] ${isRbacRestricted ? 'text-amber-900' : 'text-destructive'}`}>
        {sourceError(source.error, isManaged)}
      </p>
      {!isRbacRestricted && (
        <Button type="button" variant="outline" size="sm" onClick={source.refresh} aria-label={`Retry ${label}`}>
          <RefreshCw aria-hidden="true" className="size-3.5" /> Retry
        </Button>
      )}
    </div>
  )
}

function DeploymentValue({ title, source, children }: {
  title: string
  source: Source<unknown>
  children: ReactNode
}) {
  return (
    <div className="min-w-0 space-y-2 p-4 sm:p-5">
      <h3 className="text-xs font-medium text-muted">{title}</h3>
      {source.data !== undefined && <div className="min-w-0 font-semibold text-primary [overflow-wrap:anywhere]">{children}</div>}
      <SourceNotice source={source} label={title} />
    </div>
  )
}

function ComponentCard({ label, count, icon: Icon, href }: {
  label: string
  count?: number
  icon: typeof Boxes
  href: string
}) {
  return (
    <Link href={href} className="group flex min-w-0 items-start gap-3 rounded-xl border border-primary/10 bg-card p-4 text-primary transition-colors hover:border-brand/35 hover:bg-primaryAccent/70">
      <span className="rounded-lg border border-brand/15 bg-primaryAccent p-2 text-brand">
        <Icon aria-hidden="true" className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{label}</span>
        {count === undefined
          ? <span className="mt-1 block text-xs text-muted">Count unavailable</span>
          : <span className="mt-1 block font-mono text-2xl font-semibold tabular-nums">{count}</span>}
      </span>
      <ArrowUpRight aria-hidden="true" className="mt-0.5 size-4 text-muted group-hover:text-brand" />
    </Link>
  )
}

function activityHref(row: RecentActivity, databaseId?: string) {
  if (!row.type || !row.componentId) return undefined
  const query = new URLSearchParams({
    view: 'runs',
    session_type: row.type,
    component_id: row.componentId,
    session_id: row.session.session_id
  })
  if (databaseId) query.set('db_id', databaseId)
  if (row.run) query.set('run_id', row.run.runId)
  return `/?${query.toString()}`
}

const Overview = () => {
  const caps = useCapabilities()
  const { scope } = useActiveProviderScope()
  const { selectedEndpoint, authToken, connections, activeId } = useStore()
  const checks = connections.find((c) => c.id === activeId)?.checks
  const canReadSessions = caps.allowed('sessions') && caps.status('sessions') !== 'notConfigured'
  const canPreview = caps.allowed('previews')
  const [dbId, setDbId] = useQueryState('overview_db', { history: 'push' })
  const [legacyDbId] = useQueryState('db_id')
  const selectedDb = dbId || legacyDbId || 'default'
  const databaseId = selectedDb === 'default' ? undefined : selectedDb
  const [refreshAll, setRefreshAll] = useState(0)

  const readHealth = useCallback((signal: AbortSignal) =>
    getAgentOSHealthAPI(selectedEndpoint, authToken, signal), [selectedEndpoint, authToken])
  const readInfo = useCallback((signal: AbortSignal) =>
    getAgentOSInfoAPI(selectedEndpoint, authToken, signal), [selectedEndpoint, authToken])
  const readConfig = useCallback((signal: AbortSignal) =>
    getAgentOSConfigSummaryAPI(selectedEndpoint, authToken, signal), [selectedEndpoint, authToken])
  const readRevision = useCallback(async (signal: AbortSignal) => {
    if (!scope) throw new Error('Connect to AgentOS to load revision.')
    const result = await readRevisionByPreference(scope, signal)
    if (result.status !== 'available' || !result.data) {
      throw new Error(result.reason || 'Revision unavailable.')
    }
    return result.data
  }, [scope])
  const readApprovals = useCallback((signal: AbortSignal) =>
    getSystemApprovals(selectedEndpoint, { page: 1, limit: 1, status: 'pending' }, authToken, signal),
    [selectedEndpoint, authToken])
  const readQueue = useCallback((signal: AbortSignal) =>
    getQueueStatsAPI(selectedEndpoint, authToken, signal), [selectedEndpoint, authToken])
  const readSchedules = useCallback((signal: AbortSignal) =>
    getSystemSchedules(selectedEndpoint, 1, undefined, authToken, signal), [selectedEndpoint, authToken])
  const readActivity = useCallback((signal: AbortSignal) =>
    readRecentActivity(selectedEndpoint, databaseId, authToken, signal, canPreview), [selectedEndpoint, authToken, databaseId, canPreview])

  // The connection check already verified these three sources. Refresh all
  // explicitly requests fresh data without replaying a user action.
  const health = useOverviewSource(readHealth, refreshAll, true, checks?.health?.ok
    ? { data: { status: 'ok' }, checkedAt: checks.health.time } : undefined)
  const info = useOverviewSource(readInfo, refreshAll, true, checks?.info?.ok
    ? { data: { agno_version: checks.info.version, os_id: checks.info.osId }, checkedAt: checks.info.time } : undefined)
  const config = useOverviewSource(readConfig, refreshAll, true, checks?.config?.config
    ? { data: checks.config.config, checkedAt: checks.config.time } : undefined)
  const revision = useOverviewSource(readRevision, refreshAll, caps.allowed('revision'))
  const activity = useOverviewSource(readActivity, refreshAll, canReadSessions)
  useActivityIndex(canReadSessions ? databaseId : undefined, activity.data, activity.error)
  const approvals = useOverviewSource(readApprovals, refreshAll, caps.allowed('approvals'))
  const queue = useOverviewSource(readQueue, refreshAll, caps.allowed('queue'))
  const schedules = useOverviewSource(readSchedules, refreshAll, caps.allowed('schedules'))
  const databaseName = config.data?.session_databases.find((item) => item.db_id === databaseId)?.display_name
  const scopeName = databaseName || databaseId || 'AgentOS default'
  const unavailableRuns = activity.data?.some((row) => row.runError)
  const operations = ([
    { title: 'Pending approvals', section: 'approvals', source: approvals, count: approvals.data?.totalCount },
    { title: 'Queued jobs', section: 'queue', source: queue, count: queue.data?.counts.queued },
    { title: 'Schedules', section: 'schedules', source: schedules, count: schedules.data?.totalCount }
  ] as const).filter(({ section }) => caps.visible(section) && caps.status(section) !== 'notConfigured')
  const components = ([
    { key: 'agents', label: 'Agents', icon: Users, href: '/?view=agents&factory_kind=agent' },
    { key: 'teams', label: 'Teams', icon: Boxes, href: '/?view=agents&factory_kind=team' },
    { key: 'workflows', label: 'Workflows', icon: Workflow, href: '/?view=workflows' }
  ] as const).filter(({ key }) => caps.visible(key))
  const healthy = health.data?.status?.toLowerCase() === 'ok'

  return (
    <main className="min-h-0 min-w-0 flex-1 overflow-auto bg-background px-4 py-5 text-foreground sm:px-6 sm:py-6">
      <div className="mx-auto w-full max-w-7xl space-y-5">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-primary">Overview</h1>
            <p className="mt-1.5 text-sm text-muted">Deployment health, registered components, and recent runs.</p>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            {canReadSessions && <label className="grid min-w-0 gap-1 text-xs font-medium text-muted">
              <span className="inline-flex items-center gap-1.5"><Database className="size-3.5" aria-hidden="true" /> Session database</span>
              <select
                value={selectedDb}
                onChange={(event) => void setDbId(event.currentTarget.value)}
                className="h-9 w-full max-w-64 rounded-lg border border-primary/15 bg-card px-2.5 text-xs font-normal text-primary"
              >
                <option value="default">AgentOS default</option>
                {config.data?.session_databases.map((option) => (
                  <option key={option.db_id} value={option.db_id}>{option.display_name || option.db_id}</option>
                ))}
                {databaseId && !config.data?.session_databases.some((option) => option.db_id === databaseId) && (
                  <option value={databaseId}>{databaseId} (from URL)</option>
                )}
              </select>
            </label>}
            <Button type="button" variant="outline" size="sm" className="h-9" onClick={() => setRefreshAll((value) => value + 1)}>
              <RefreshCw aria-hidden="true" className="size-3.5" /> Refresh all
            </Button>
          </div>
        </header>

        <section className="overflow-hidden rounded-xl border border-primary/10 bg-card" aria-labelledby="overview-deployment">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-primary/10 px-4 py-3 sm:px-5">
            <div className="flex min-w-0 items-center gap-2">
              <Activity aria-hidden="true" className="size-4 shrink-0 text-brand" />
              <h2 id="overview-deployment" className="font-semibold text-primary">Deployment</h2>
            </div>
            <span className="break-all font-mono text-xs text-muted">
              {selectedEndpoint.includes('/api/control-plane/v1/runtimes/')
                ? 'Managed proxy · Vault credentials'
                : selectedEndpoint}
            </span>
          </div>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] divide-primary/10 lg:divide-x">
            <DeploymentValue title="AgentOS health" source={health}>
              <span className={`inline-flex items-center gap-2 rounded-md px-2 py-1 text-xs ${healthy ? 'bg-positive/10 text-positive' : 'bg-accent text-muted'}`}>
                <span className={`size-2 rounded-full ${healthy ? 'bg-positive' : 'bg-muted'}`} aria-hidden="true" />
                {health.data?.status?.toUpperCase() || 'Unknown'}
              </span>
              {health.checkedAt && <p className="mt-1.5 text-xs font-normal text-muted">Checked {new Date(health.checkedAt).toLocaleTimeString()}</p>}
            </DeploymentValue>
            <DeploymentValue title="Agno version" source={info}>
              {info.data?.agno_version || 'Not returned'}
              {info.data?.os_id && <p className="mt-1 font-mono text-xs font-normal text-muted">{info.data.os_id}</p>}
            </DeploymentValue>
            {caps.allowed('revision') && <DeploymentValue title="Factory revision" source={revision}>
              <span className="font-mono text-sm">{revision.data?.revision || 'Not returned'}</span>
            </DeploymentValue>}
            {caps.visible('revision') && !caps.allowed('revision') && (
              <p className="p-4 text-xs text-muted">Factory revision · {caps.reason('revision')}</p>
            )}
            {canReadSessions && <div className="min-w-0 p-4 sm:p-5">
              <h3 className="text-xs font-medium text-muted">Activity database</h3>
              <p className="mt-2 font-semibold text-primary [overflow-wrap:anywhere]">{scopeName}</p>
              {databaseName && databaseName !== databaseId && <p className="mt-1 font-mono text-xs text-muted [overflow-wrap:anywhere]">{databaseId}</p>}
            </div>}
          </div>
        </section>

        {components.length > 0 && <section aria-labelledby="overview-components">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <h2 id="overview-components" className="font-semibold text-primary">Registered components</h2>
            <span className="text-xs text-muted">Current AgentOS deployment</span>
          </div>
          <SourceNotice source={config} label="component catalog and database options" />
          {config.data && (
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-3">
              {components.map(({ key, label, icon, href }) => caps.allowed(key)
                ? <ComponentCard key={key} label={label} icon={icon} href={href}
                    count={config.data?.incomplete?.includes(key) ? undefined : config.data?.[key].length} />
                : <p className="p-4 text-sm text-muted" key={key}>{label} · {caps.reason(key)}</p>)}
            </div>
          )}
        </section>}

        <div className={`grid min-w-0 items-start gap-4 ${caps.visible('sessions') && operations.length ? 'lg:grid-cols-[minmax(0,1fr)_clamp(14rem,28%,20rem)]' : ''}`}>
          {caps.visible('sessions') && <section className="min-w-0 overflow-hidden rounded-xl border border-primary/10 bg-card" aria-labelledby="overview-activity">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-primary/10 p-4">
              <div className="min-w-0">
                <h2 id="overview-activity" className="flex items-center gap-2 font-semibold text-primary"><History aria-hidden="true" className="size-4 text-brand" /> Recent activity</h2>
                <p className="mt-1 text-xs text-muted [overflow-wrap:anywhere]">
                  {canReadSessions ? `${scopeName} · ${canPreview ? 'Latest parent run from each of the 5 most recently updated sessions' : '5 most recently updated sessions'}` : caps.reason('sessions')}
                </p>
              </div>
              {canReadSessions && <Link href={`/?view=runs${databaseId ? `&db_id=${encodeURIComponent(databaseId)}` : ''}`} className="text-xs font-semibold text-brand hover:underline">Browse runs</Link>}
            </div>
            {(activity.loading || activity.error) && <div className="p-4"><SourceNotice source={activity} label="recent activity" /></div>}
            {activity.data?.length === 0 && <p className="p-5 text-sm text-muted">No sessions were returned for this database.</p>}
            {unavailableRuns && (
              <div role="status" className="flex flex-wrap items-center justify-between gap-2 border-b border-primary/10 px-4 py-3 text-xs text-muted">
                Some run previews are unavailable. The corresponding sessions remain accessible.
                <Button type="button" variant="outline" size="sm" onClick={activity.refresh}>Retry activity</Button>
              </div>
            )}
            {Boolean(activity.data?.length) && (
              <div className="overflow-auto">
                <table className="w-full min-w-[34rem] table-fixed text-left text-sm">
                  <thead className="bg-background text-xs text-muted">
                    <tr>
                      <th className="w-[48%] px-4 py-2.5 font-medium" scope="col">Session / Run</th>
                      <th className="w-[29%] px-4 py-2.5 font-medium" scope="col">Last updated</th>
                      {canPreview && <th className="px-4 py-2.5 font-medium" scope="col">Run status</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-primary/10">
                    {activity.data?.map((row) => {
                      const href = activityHref(row, databaseId)
                      const label = row.session.session_name?.trim() || 'Untitled session'
                      return (
                        <tr key={row.session.session_id} className="hover:bg-primaryAccent/55">
                          <td className="px-4 py-3 [overflow-wrap:anywhere]">
                            {href ? (
                              <Link href={href} className="font-semibold text-brand underline-offset-2 hover:underline">{label}</Link>
                            ) : <span className="font-medium text-primary">{label}</span>}
                            <p className="mt-1 text-xs text-muted">{row.type || row.session.session_type}{row.componentId ? ` · ${row.componentId}` : ''}</p>
                            {row.run && <p className="mt-1 truncate font-mono text-[11px] text-muted" title={row.run.runId}>{row.run.runId}</p>}
                          </td>
                          <td className="px-4 py-3 text-xs text-muted" title="Session updated time">
                            {formatTime(row.session.updated_at)}
                          </td>
                          {canPreview && <td className="px-4 py-3">
                            <span className={`rounded-md px-2 py-1 text-[11px] font-medium [overflow-wrap:anywhere] ${
                              row.run?.status === 'COMPLETED' ? 'bg-positive/10 text-positive'
                                : row.run?.status === 'ERROR' ? 'bg-destructive/10 text-destructive'
                                  : 'bg-accent text-muted'
                            }`}>
                              {row.run?.status || (row.run ? 'Not returned' : row.runError ? 'Unavailable' : 'No run preview')}
                            </span>
                          </td>}
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>}

          {operations.length > 0 && <section className="overflow-hidden rounded-xl border border-primary/10 bg-card" aria-labelledby="overview-work">
            <div className="border-b border-primary/10 p-4">
              <h2 id="overview-work" className="font-semibold text-primary">Operations</h2>
              <p className="mt-1 text-xs text-muted">AgentOS management scope</p>
            </div>
            <div className="divide-y divide-primary/10">
              {operations.map(({ title, section, source, count }) => (
                <div key={section} className="space-y-2 p-4">
                  {caps.allowed(section) ? <Link href={`/?view=system&system_section=${section}`} className="flex items-center justify-between gap-2 text-sm font-semibold text-brand hover:underline">
                    {title} <ArrowUpRight aria-hidden="true" className="size-4 shrink-0" />
                  </Link> : <p className="text-sm text-muted">{title} · {caps.reason(section)}</p>}
                  {caps.status(section) === 'notConfigured' && <p className="text-xs text-muted">{caps.reason(section)}</p>}
                  <SourceNotice source={source} label={title} />
                  {source.data !== undefined && (count === undefined ? (
                    <p className="text-xs text-muted">Count not returned</p>
                  ) : (
                    <p className="font-mono text-2xl font-semibold text-primary tabular-nums">{count}</p>
                  ))}
                </div>
              ))}
            </div>
          </section>}
        </div>
      </div>
    </main>
  )
}

export default Overview
