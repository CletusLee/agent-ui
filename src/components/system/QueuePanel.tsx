'use client'

import { useCallback, useEffect, useState } from 'react'
import { Activity, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import { getQueueJobsAPI, getQueueStatsAPI } from '@/api/os'
import { Button } from '@/components/ui/button'
import { QueueJobsPage, QueueStats } from '@/types/os'
import { useStore } from '@/store'

type LoadState<T> =
  | { status: 'loading'; data?: T }
  | { status: 'success'; data: T }
  | { status: 'error'; error: string; data?: T }

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : 'Unable to load AgentOS Queue data.'

const formatTimestamp = (value?: string | number) => {
  if (value === undefined || value === null || value === '') return 'Not returned'
  const date = new Date(typeof value === 'number' && value < 1_000_000_000_000 ? value * 1000 : value)
  return Number.isNaN(date.getTime()) ? 'Not returned' : date.toLocaleString()
}

const QueuePanel = () => {
  const { selectedEndpoint, authToken } = useStore()
  const [stats, setStats] = useState<LoadState<QueueStats>>({ status: 'loading' })
  const [jobs, setJobs] = useState<LoadState<QueueJobsPage>>({ status: 'loading' })
  const [page, setPage] = useState(1)
  const [refreshKey, setRefreshKey] = useState(0)

  const loadStats = useCallback((signal: AbortSignal) => {
    setStats((current) => ({ status: 'loading', data: current.data }))
    void getQueueStatsAPI(selectedEndpoint, authToken, signal).then(
      (data) => setStats({ status: 'success', data }),
      (error) => {
        if (!signal.aborted) setStats((current) => ({ status: 'error', error: errorMessage(error), data: current.data }))
      }
    )
  }, [selectedEndpoint, authToken])

  const loadJobs = useCallback((signal: AbortSignal) => {
    setJobs((current) => ({ status: 'loading', data: current.data }))
    void getQueueJobsAPI(selectedEndpoint, page, authToken, signal).then(
      (data) => setJobs({ status: 'success', data }),
      (error) => {
        if (!signal.aborted) setJobs((current) => ({ status: 'error', error: errorMessage(error), data: current.data }))
      }
    )
  }, [selectedEndpoint, page, authToken])

  useEffect(() => {
    const controller = new AbortController()
    loadStats(controller.signal)
    return () => controller.abort()
  }, [loadStats, refreshKey])

  useEffect(() => {
    const controller = new AbortController()
    loadJobs(controller.signal)
    return () => controller.abort()
  }, [loadJobs, refreshKey])

  const refresh = () => setRefreshKey((current) => current + 1)
  const totalPages = Math.max(1, jobs.data?.meta.total_pages ?? 1)
  const numericCounts = Object.entries(stats.data?.counts ?? {})
    .sort(([left], [right]) => left.localeCompare(right))

  return (
    <section className="min-w-0 space-y-4 rounded-xl border border-primary/10 bg-card p-4">
      <header className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="rounded-lg border border-primary/10 bg-background p-2 text-primary">
            <Activity className="size-4" />
          </span>
          <div className="min-w-0">
            <h2 className="break-words text-sm font-medium text-primary">Durable Queue</h2>
            <p className="mt-1 break-words text-[11px] text-muted">Read-only GET /queue/stats and paginated GET /queue/jobs. Job payloads and errors are not displayed.</p>
          </div>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={refresh}>
          <RefreshCw className="size-3.5" /> Refresh
        </Button>
      </header>

      {stats.status === 'error' && (
        <div className="rounded-lg border border-destructive/20 bg-destructive/5 p-3 text-xs text-destructive">
          <p className="break-words">Queue stats: {stats.error}</p>
          <Button type="button" variant="outline" size="sm" className="mt-2" onClick={refresh}>Retry</Button>
        </div>
      )}
      {stats.data && (
        <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-4">
          {numericCounts.map(([name, value]) => (
            <div key={name} className="min-w-0 rounded-lg border border-primary/10 bg-background p-3">
              <p className="break-words text-[10px] font-medium uppercase tracking-wide text-muted">{name.replaceAll('_', ' ')}</p>
              <p className="mt-1 break-words text-lg font-semibold text-primary">{value}</p>
            </div>
          ))}
          {numericCounts.length === 0 && <p className="col-span-full rounded-lg border border-primary/10 bg-background p-3 text-xs text-muted">No Queue counts were returned.</p>}
          {stats.data.oldest_queued_age_seconds !== null && stats.data.oldest_queued_age_seconds !== undefined && (
            <div className="min-w-0 rounded-lg border border-primary/10 bg-background p-3">
              <p className="text-[10px] font-medium uppercase tracking-wide text-muted">Oldest queued age</p>
              <p className="mt-1 text-lg font-semibold text-primary">{stats.data.oldest_queued_age_seconds}s</p>
            </div>
          )}
        </div>
      )}
      {stats.status === 'loading' && !stats.data && <p className="text-xs text-muted">Loading Queue counts…</p>}

      <div className="space-y-3 border-t border-primary/10 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-medium text-primary">Queue jobs</h3>
            {jobs.data && <p className="mt-1 text-[10px] text-muted">{jobs.data.meta.total_count} total · Page {jobs.data.meta.page} of {totalPages}</p>}
          </div>
          {jobs.data && jobs.data.meta.total_pages > 1 && (
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" size="sm" aria-label="Previous Queue jobs page" disabled={page <= 1 || jobs.status === 'loading'} onClick={() => setPage((current) => Math.max(1, current - 1))}>
                <ChevronLeft className="size-3.5" /> Previous
              </Button>
              <Button type="button" variant="outline" size="sm" aria-label="Next Queue jobs page" disabled={page >= totalPages || jobs.status === 'loading'} onClick={() => setPage((current) => Math.min(totalPages, current + 1))}>
                Next <ChevronRight className="size-3.5" />
              </Button>
            </div>
          )}
        </div>

        {jobs.status === 'error' && (
          <div className="rounded-lg border border-destructive/20 bg-destructive/5 p-3 text-xs text-destructive">
            <p className="break-words">Queue jobs: {jobs.error}</p>
            <Button type="button" variant="outline" size="sm" className="mt-2" onClick={refresh}>Retry</Button>
          </div>
        )}
        {jobs.status === 'loading' && !jobs.data && <p className="text-xs text-muted">Loading Queue jobs…</p>}
        {jobs.data && jobs.data.data.length === 0 && <p className="rounded-lg border border-primary/10 bg-background p-3 text-xs text-muted">No Queue jobs were returned for this page.</p>}
        {jobs.data && jobs.data.data.length > 0 && (
          <ul className="grid min-w-0 grid-cols-1 gap-2 lg:grid-cols-2">
            {jobs.data.data.map((job) => (
              <li key={job.id} className="min-w-0 rounded-lg border border-primary/10 bg-background p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="break-all font-mono text-[10px] text-muted" title={job.id}>Job {job.id.slice(0, 12)}</p>
                  <span className="rounded-full border border-primary/10 px-2 py-1 text-[9px] font-semibold uppercase text-muted">{job.status || 'Status not returned'}</span>
                </div>
                <p className="mt-2 break-words text-xs font-medium text-primary">{job.job_type || 'Job type not returned'}</p>
                <p className="mt-1 break-words text-[10px] text-muted">
                  {job.component_type || 'Component type not returned'}{job.component_id ? ` · ${job.component_id}` : ''}
                </p>
                <p className="mt-1 text-[10px] text-muted">
                  Attempt {job.attempt ?? '—'}{job.max_attempts === undefined ? '' : ` of ${job.max_attempts}`}
                </p>
                <dl className="mt-2 grid min-w-0 grid-cols-1 gap-1 text-[10px] sm:grid-cols-2">
                  <div><dt className="text-muted">Created</dt><dd className="break-words text-primary">{formatTimestamp(job.created_at)}</dd></div>
                  <div><dt className="text-muted">Available</dt><dd className="break-words text-primary">{formatTimestamp(job.available_at)}</dd></div>
                  {job.completed_at !== undefined && <div><dt className="text-muted">Completed</dt><dd className="break-words text-primary">{formatTimestamp(job.completed_at)}</dd></div>}
                  {job.updated_at !== undefined && <div><dt className="text-muted">Updated</dt><dd className="break-words text-primary">{formatTimestamp(job.updated_at)}</dd></div>}
                </dl>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}

export default QueuePanel
