'use client'

import { useCallback, useEffect, useState } from 'react'
import { Activity, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import { getQueueJobsAPI, getQueueStatsAPI } from '@/api/os'
import { Button } from '@/components/ui/button'
import { QueueJobsPage, QueueStats } from '@/types/os'
import { useStore } from '@/store'
import { useCapabilities } from '@/hooks/useCapabilities'
import { systemRequestSignal } from './systemReads'
import { recheckCapability, recheckQueue } from '@/control/transport'

type LoadState<T> =
  | { status: 'loading'; data?: T; checkedAt?: string }
  | { status: 'success'; data: T; checkedAt: string }
  | { status: 'error'; error: string; data?: T; checkedAt: string }

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : 'Unable to load AgentOS Queue data.'

const formatTimestamp = (value?: string | number) => {
  if (value === undefined || value === null || value === '') return 'Not returned'
  const date = new Date(typeof value === 'number' && value < 1_000_000_000_000 ? value * 1000 : value)
  return Number.isNaN(date.getTime()) ? 'Not returned' : date.toLocaleString()
}

const QueuePanel = ({ refreshKey }: { refreshKey: number }) => {
  const caps = useCapabilities()
  const statsEnabled = caps.allowed('queue')
  const jobsEnabled = caps.allowed('jobs')
  const { selectedEndpoint, authToken } = useStore()
  const [stats, setStats] = useState<LoadState<QueueStats>>({ status: 'loading' })
  const [jobs, setJobs] = useState<LoadState<QueueJobsPage>>({ status: 'loading' })
  const [page, setPage] = useState(1)
  const [showJobs, setShowJobs] = useState(false)
  const [statsRetryKey, setStatsRetryKey] = useState(0)
  const [jobsRetryKey, setJobsRetryKey] = useState(0)

  const loadStats = useCallback((signal: AbortSignal) => {
    setStats((current) => ({ ...current, status: 'loading' }))
    void getQueueStatsAPI(selectedEndpoint, authToken, systemRequestSignal(signal)).then(
      (data) => {
        if (!signal.aborted) setStats({ status: 'success', data, checkedAt: new Date().toLocaleString() })
      },
      (error) => {
        if (!signal.aborted) setStats((current) => ({ status: 'error', error: errorMessage(error), data: current.data, checkedAt: new Date().toLocaleString() }))
      }
    )
  }, [selectedEndpoint, authToken])

  const loadJobs = useCallback((signal: AbortSignal) => {
    setJobs((current) => ({ ...current, status: 'loading' }))
    void getQueueJobsAPI(selectedEndpoint, page, authToken, signal).then(
      (data) => {
        if (!signal.aborted) setJobs({ status: 'success', data, checkedAt: new Date().toLocaleString() })
      },
      (error) => {
        if (!signal.aborted) setJobs((current) => ({ status: 'error', error: errorMessage(error), data: current.data, checkedAt: new Date().toLocaleString() }))
      }
    )
  }, [selectedEndpoint, page, authToken])

  useEffect(() => {
    const controller = new AbortController()
    if (statsEnabled) loadStats(controller.signal)
    return () => controller.abort()
  }, [loadStats, refreshKey, statsRetryKey, statsEnabled])

  useEffect(() => {
    const controller = new AbortController()
    if (jobsEnabled && showJobs) loadJobs(controller.signal)
    return () => controller.abort()
  }, [loadJobs, refreshKey, jobsRetryKey, jobsEnabled, showJobs])

  const refreshStats = () => setStatsRetryKey((current) => current + 1)
  const refreshJobs = () => setJobsRetryKey((current) => current + 1)
  const totalPages = Math.max(1, jobs.data?.meta.total_pages ?? 1)
  const currentJobsPage = jobs.data?.meta.page === page ? jobs.data : undefined
  const numericCounts = Object.entries(stats.data?.counts ?? {})
    .sort(([left], [right]) => left.localeCompare(right))

  return (
    <section className="min-w-0 space-y-4 rounded-xl border border-primary/10 bg-card p-4">
      {caps.status('queue') === 'notConfigured' && <div role="status" className="space-y-2 text-sm">
        <p>{caps.reason('queue').startsWith('Enable a durable queue') ? 'Durable Queue is disabled for this connection' : 'Queue statistics are unavailable'}</p>
        <Button type="button" variant="outline" size="sm" onClick={recheckQueue}>Recheck</Button>
      </div>}
      {!statsEnabled && caps.status('queue') !== 'notConfigured' && (caps.visible('queue') || !jobsEnabled) && <p>{caps.reason('queue')}</p>}
      {statsEnabled && <>
      {caps.status('queue') === 'notConfigured' && <p className="text-sm">{caps.reason('queue')}</p>}
      <header className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="rounded-lg border border-primary/10 bg-background p-2 text-primary">
            <Activity className="size-4" />
          </span>
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-primary">Queue counts</h3>
            <p className="mt-1 break-words text-xs text-muted">GET /queue/stats{stats.checkedAt && ` · Checked ${stats.checkedAt}`}</p>
          </div>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={refreshStats} disabled={stats.status === 'loading'} aria-label="Refresh queue counts">
          <RefreshCw className="size-3.5" /> Refresh
        </Button>
      </header>

      {stats.status === 'error' && (
        <div className="rounded-lg border border-destructive/20 bg-destructive/5 p-3 text-xs text-destructive">
          <p className="break-words">Queue stats: {stats.error}</p>
          <Button type="button" variant="outline" size="sm" className="mt-2" onClick={refreshStats}>Retry queue counts</Button>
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
      </>}

      {!jobsEnabled && caps.visible('jobs') && <p>{caps.reason('jobs')}</p>}
      {!jobsEnabled && caps.status('jobs') === 'notConfigured' && caps.status('queue') !== 'notConfigured' && <div role="status" className="space-y-2 text-sm"><p>Queue jobs · {caps.reason('jobs')}</p><Button type="button" variant="outline" size="sm" onClick={() => recheckCapability('jobs')}>Recheck</Button></div>}
      {jobsEnabled && <div className="space-y-3 border-t border-primary/10 pt-4">
        <Button type="button" variant="outline" size="sm" aria-expanded={showJobs} onClick={() => setShowJobs((current) => !current)}>{showJobs ? 'Hide jobs' : 'View jobs'}</Button>
        {showJobs && <>
        {caps.status('jobs') === 'notConfigured' && <p className="text-sm">{caps.reason('jobs')}</p>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-semibold text-primary">Queue jobs</h3>
            <p className="mt-1 text-xs text-muted">GET /queue/jobs{jobs.checkedAt && ` · Checked ${jobs.checkedAt}`}</p>
            {currentJobsPage && <p className="mt-1 text-xs text-muted">{currentJobsPage.meta?.total_count ?? currentJobsPage.data.length} total · Page {page} of {totalPages}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(page > 1 || totalPages > 1) && (
              <div className="flex items-center gap-2">
                <Button type="button" variant="outline" size="sm" aria-label="Previous Queue jobs page" disabled={page <= 1 || jobs.status === 'loading'} onClick={() => setPage((current) => Math.max(1, current - 1))}>
                  <ChevronLeft className="size-3.5" /> Previous
                </Button>
                <Button type="button" variant="outline" size="sm" aria-label="Next Queue jobs page" disabled={page >= totalPages || jobs.status === 'loading'} onClick={() => setPage((current) => Math.min(totalPages, current + 1))}>
                  Next <ChevronRight className="size-3.5" />
                </Button>
              </div>
            )}
            <Button type="button" variant="outline" size="sm" onClick={refreshJobs} disabled={jobs.status === 'loading'} aria-label="Refresh queue jobs">
              <RefreshCw className="size-3.5" /> Refresh
            </Button>
          </div>
        </div>

        {jobs.status === 'error' && (
          <div className="rounded-lg border border-destructive/20 bg-destructive/5 p-3 text-xs text-destructive">
            <p className="break-words">Queue jobs: {jobs.error}</p>
            <Button type="button" variant="outline" size="sm" className="mt-2" onClick={refreshJobs}>Retry queue jobs</Button>
          </div>
        )}
        {jobs.status === 'loading' && !currentJobsPage && <p className="text-xs text-muted">Loading Queue jobs…</p>}
        {currentJobsPage && currentJobsPage.data.length === 0 && <p className="rounded-lg border border-primary/10 bg-background p-3 text-xs text-muted">No Queue jobs were returned for this page.</p>}
        {currentJobsPage && currentJobsPage.data.length > 0 && (
          <ul className="grid min-w-0 grid-cols-1 gap-2 lg:grid-cols-2">
            {currentJobsPage.data.map((job) => (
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
        </>}
      </div>}
    </section>
  )
}

export default QueuePanel
