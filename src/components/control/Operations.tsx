import { useActivityIndex } from '@/search/useActivityIndex'
import { useCapabilities } from '@/hooks/useCapabilities'
import { useCallback, useState, useEffect, useRef } from 'react'
import { useStore } from '@/store'
import { readRecentActivity } from '../overview/recentActivity'
import {
  buildEvents,
  historyTarget,
  type OperationsReturn
} from '@/control/events'
import Attention from './Attention'
import Link from 'next/link'
import {
  CalendarClock,
  FileCheck2,
  Layers,
  RefreshCw,
  Server
} from 'lucide-react'
import { getQueueJobsAPI, getQueueStatsAPI } from '@/api/os'
import { recheckCapability, recheckQueue } from '@/control/transport'
import { checkedAt, formatTime, type Connection } from '@/control/connections'
import {
  getSystemApprovals,
  getSystemScheduleRuns,
  getSystemSchedules,
  type RunTarget
} from '../system/systemReads'
import {
  formatDate,
  Pagination,
  SourceResult,
  useSystemRead
} from '../system/SystemOperations'
import RelatedRun from '../system/RelatedRun'
import { EnvironmentBadge } from './Controls'

type PagedRead<T> = ReturnType<typeof useSystemRead<T>> & {
  page: number
  setPage: (page: number) => void
}

function Jobs({
  page,
  setPage,
  result,
  refresh
}: PagedRead<Awaited<ReturnType<typeof getQueueJobsAPI>>>) {
  const jobs = result.status === 'ready' ? result.data : undefined
  return (
    <>
      <SourceResult result={result} label="jobs" onRetry={refresh} />
      {jobs && !jobs.data.length && (
        <p className="cp-footnote">No visible jobs.</p>
      )}
      {jobs?.data.map((job) => (
        <div className="cp-item" key={job.id}>
          <div>
            <strong>{job.job_type || 'Unknown job type'}</strong>
            <p>
              {job.id} · Attempt {job.attempt ?? '—'} of{' '}
              {job.max_attempts ?? '—'}
            </p>
          </div>
          <span className="cp-tag">{job.status ?? 'Unknown'}</span>
        </div>
      ))}
      <Pagination
        page={page}
        onChange={setPage}
        totalPages={jobs?.meta.total_pages}
      />
    </>
  )
}

function History({
  target,
  page,
  setPage,
  result,
  refresh,
  saved,
  save
}: {
  target?: RunTarget
  saved?: OperationsReturn
  save: (key: string, db: string) => void
} & PagedRead<Awaited<ReturnType<typeof getSystemScheduleRuns>>>) {
  const runs = result.status === 'ready' ? result.data : undefined
  return (
    <>
      <SourceResult
        result={result}
        label="schedule history"
        onRetry={refresh}
      />
      {runs && !runs.records.length && (
        <p className="cp-footnote">No visible history.</p>
      )}
      {runs?.records.map((run) => (
        <div
          className="cp-item"
          key={run.id}
          data-origin={'schedule-row-' + run.id}
        >
          <span>
            {formatDate(run.triggeredAt)} · {run.status ?? 'Unknown'}
          </span>
          <RelatedRun
            {...run}
            target={historyTarget(target, run.reportedTarget)}
            initialDb={
              saved?.focus === 'schedule-row-' + run.id
                ? saved.runDb
                : undefined
            }
            onVerified={(db) => save('schedule-row-' + run.id, db)}
          />
        </div>
      ))}
      <Pagination
        page={page}
        onChange={setPage}
        totalPages={runs?.totalPages}
      />
    </>
  )
}

function Refresh({ name, refresh }: { name: string; refresh: () => void }) {
  return (
    <button
      className="cp-icon"
      aria-label={'Refresh ' + name}
      onClick={refresh}
    >
      <RefreshCw />
    </button>
  )
}

export default function Operations({ row }: { row: Connection }) {
  const { baseUrl, token, checks } = row
  const caps = useCapabilities()
  const canReadRuns = caps.allowed('sessions') && caps.allowed('previews') &&
    caps.status('sessions') !== 'notConfigured'
  const databases = checks.config?.config?.session_db_ids ?? []
  const previous = useStore.getState().operationsReturn
  const origin = useRef(
    previous &&
      databases.includes(previous.runDb) &&
      (!previous.db || databases.includes(previous.db))
      ? previous
      : undefined
  )
  const saved = origin.current
  useEffect(() => {
    // Discard a return point if its DB is no longer in the active scope.
    if (!origin.current) useStore.setState({ operationsReturn: undefined })
  }, [])
  const [db, setDb] = useState(
    saved?.db || (databases.length === 1 ? databases[0] : '')
  )
  const [filter, setFilter] = useState(saved?.filter || '')
  const [order, setOrder] = useState(saved?.order || 'severity')
  const [page, setPage] = useState(saved?.page || 1)
  const [schedulePage, setSchedulePage] = useState(saved?.schedulePage || 1)
  const [historyPage, setHistoryPage] = useState(saved?.historyPage || 1)
  // A restored view does not implicitly open a potentially unavailable jobs
  // source. Only an explicit expansion starts the jobs request.
  const [jobsPage, setJobsPage] = useState<number | undefined>()
  const [expanded, setExpanded] = useState(saved?.expanded || '')
  const recent = useSystemRead(
    useCallback(
      (signal: AbortSignal) => readRecentActivity(baseUrl, db, token, signal),
      [baseUrl, db, token]
    ),
    0,
    !!db && canReadRuns
  )
  const approvals = useSystemRead(
    useCallback(
      (signal: AbortSignal) =>
        getSystemApprovals(baseUrl, { page, status: 'pending' }, token, signal),
      [baseUrl, page, token]
    ),
    0,
    caps.allowed('approvals')
  )
  const queue = useSystemRead(
    useCallback(
      (signal: AbortSignal) => getQueueStatsAPI(baseUrl, token, signal),
      [baseUrl, token]
    ),
    0,
    caps.allowed('queue')
  )
  const schedules = useSystemRead(
    useCallback(
      (signal: AbortSignal) =>
        getSystemSchedules(baseUrl, schedulePage, undefined, token, signal),
      [baseUrl, schedulePage, token]
    ),
    0,
    caps.allowed('schedules')
  )
  const jobs = useSystemRead(
    useCallback(
      (signal: AbortSignal) =>
        getQueueJobsAPI(baseUrl, jobsPage ?? 1, token, signal),
      [baseUrl, jobsPage, token]
    ),
    0,
    !!jobsPage && caps.allowed('jobs')
  )
  const pending =
    approvals.result.status === 'ready' ? approvals.result.data : undefined
  const queued =
    queue.result.status === 'ready'
      ? queue.result.data.counts.queued
      : undefined
  const list =
    schedules.result.status === 'ready' ? schedules.result.data : undefined
  const schedule = list?.records.find((s) => s.id === expanded)
  // An unavailable or removed schedule cannot authorize another history read.
  useEffect(() => {
    if (expanded && !schedule && schedules.result.status !== 'loading') {
      setExpanded('')
      setHistoryPage(1)
    }
  }, [expanded, schedule, schedules.result.status])
  // A refresh of the parent schedule list must not re-read the open history.
  const readHistory =
    !!schedule ||
    !!(expanded && !saved && schedules.result.status === 'loading')
  const history = useSystemRead(
    useCallback(
      (signal: AbortSignal) =>
        getSystemScheduleRuns(baseUrl, expanded, token, signal, historyPage),
      [baseUrl, expanded, token, historyPage]
    ),
    0,
    readHistory && caps.allowed('schedules') && caps.allowed('scheduleHistory')
  )
  const sample =
    recent.result.status === 'ready' ? recent.result.data : undefined
  useActivityIndex(
    canReadRuns ? db : undefined,
    sample,
    recent.result.status === 'error' ? recent.result.message : undefined
  )
  const unknown = sample?.filter((r) => !r.run?.status && !r.runError).length
  const failedPreviews = sample?.filter((r) => r.runError).length
  const events = buildEvents({
    db,
    activity: {
      data: sample,
      checked: recent.lastSuccess,
      retry: recent.refresh
    },
    approvals: { data: pending?.records, checked: approvals.lastSuccess },
    queue: {
      data: queue.result.status === 'ready' ? queue.result.data : undefined,
      checked: queue.lastSuccess
    },
    history: {
      data:
        history.result.status === 'ready'
          ? history.result.data.records
          : undefined,
      checked: history.lastSuccess
    },
    schedule
  })
  const sources = [
    ...(canReadRuns && db
      ? [
          {
            ...recent,
            label: 'Recent runs',
            scope:
              db +
              ' · ' +
              (sample?.length ?? '—') +
              ' sessions · ' +
              (unknown ?? '—') +
              ' unknown' +
              (failedPreviews ? ' · ' + failedPreviews + ' preview errors' : '')
          }
        ]
      : []),
    ...(caps.allowed('approvals') ? [{
      ...approvals,
      label: 'Approvals',
      scope:
        'Deployment · Page ' +
        page +
        ' · ' +
        (pending?.totalCount ?? '—') +
        ' pending'
    }] : []),
    ...(caps.allowed('queue') ? [{
      ...queue,
      label: 'Queue',
      scope: 'Deployment · ' + (queued ?? '—') + ' queued'
    }] : []),
    ...(jobsPage && caps.allowed('jobs')
      ? [
          {
            ...jobs,
            label: 'Queue jobs',
            scope: 'Deployment · Page ' + jobsPage
          }
        ]
      : []),
    ...(caps.allowed('schedules') ? [{
      ...schedules,
      label: 'Schedules',
      scope:
        'Deployment · Page ' +
        schedulePage +
        ' · ' +
        (list?.totalCount ?? '—') +
        ' total'
    }] : []),
    ...(schedule && caps.allowed('scheduleHistory')
      ? [
          {
            ...history,
            label: 'Schedule history',
            scope: 'Deployment · ' + schedule.id + ' · Page ' + historyPage
          }
        ]
      : [])
  ]
  const loading = sources.some((s) => s.result.status === 'loading')
  useEffect(() => {
    if (loading || !origin.current) return
    const previous = origin.current
    const heading = document.getElementById('attention-heading')
    const main = heading?.closest('main')
    const event = Array.from(
      main?.querySelectorAll<HTMLElement>('[data-origin]') || []
    ).find((el) => el.dataset.origin === previous.focus)
    const button = event?.querySelector<HTMLElement>('button:enabled')
    if (main && button) {
      main.scrollTop = previous.top
      button.focus({ preventScroll: true })
    } else heading?.focus()
    origin.current = undefined
    useStore.setState({ operationsReturn: undefined })
  }, [loading])
  function save(focus: string, runDb: string) {
    const top =
      document.getElementById('attention-heading')?.closest('main')
        ?.scrollTop ?? 0
    useStore.setState({
      operationsReturn: {
        db,
        filter,
        order,
        page,
        schedulePage,
        historyPage,
        expanded,
        jobsPage,
        focus,
        top,
        runDb
      }
    })
  }
  return (
    <>
      <section className="cp-panel">
        <div className="cp-head">
          <h2>
            <Server />
            Active deployment
          </h2>
          <strong>{row.name}</strong>
          <EnvironmentBadge env={row.environment} />
          <Link className="cp-link" href="/?view=overview">
            Overview
          </Link>
        </div>
        <div className="cp-metrics" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 10rem), 1fr))' }}>
          {[
            ...(caps.allowed('approvals') ? [['Pending approvals', pending?.totalCount]] : []),
            ...(caps.allowed('queue') ? [['Queued jobs', queued]] : []),
            ['Agno version', checks.info?.version],
            ['Last check', formatTime(checkedAt(checks))]
          ].map(([label, value]) => (
            <div key={label}>
              <p>{label}</p>
              <strong>{value ?? '—'}</strong>
            </div>
          ))}
        </div>
        <p className="cp-footnote">
          Read only · Deployment totals across visible records ·{' '}
          {row.managed ? 'Managed proxy · Vault credentials' : baseUrl}
        </p>
      </section>
      {(sources.length > 0 || canReadRuns) && <Attention
        events={events}
        sources={sources}
        canReadRuns={canReadRuns}
        db={db}
        databases={databases}
        changeDb={(v) => {
          origin.current = undefined
          useStore.setState({ operationsReturn: undefined })
          setDb(v)
        }}
        filter={filter}
        setFilter={setFilter}
        order={order}
        setOrder={setOrder}
        saved={saved}
        save={save}
      />}
      {(['sessions', 'approvals', 'queue', 'jobs', 'schedules', 'scheduleHistory'] as const).map((key) =>
        caps.visible(key) && (!caps.allowed(key) || caps.status(key) === 'notConfigured') && (
          <p key={key} className="cp-panel cp-footnote" role="status">
            {key === 'scheduleHistory' ? 'Schedule history' : key} · {caps.reason(key)}
          </p>
        )
      )}
      {(['approvals', 'schedules'] as const).map((key) => caps.status(key) === 'notConfigured' && (
        <section key={key} className="cp-panel" role="status">
          <div className="cp-item">
            <p>{key === 'approvals' ? 'Approvals' : 'Schedules'} · {caps.reason(key)}</p>
            <button className="cp-btn" onClick={() => recheckCapability(key)}>Recheck</button>
          </div>
        </section>
      ))}
      {caps.allowed('approvals') && <section className="cp-panel">
        <div className="cp-head">
          <h2>
            <FileCheck2 />
            Pending approvals
          </h2>
          <Link
            className="cp-link"
            href="/?view=system&system_section=approvals"
          >
            All approvals
          </Link>
          <Refresh name="approvals" refresh={approvals.refresh} />
        </div>
        <SourceResult
          {...approvals}
          label="approvals"
          onRetry={approvals.refresh}
        />
        {pending && !pending.records.length && (
          <p className="cp-footnote">No visible pending approvals.</p>
        )}
        {pending?.records.map((record) => (
          <div
            key={record.id}
            className="cp-item"
            data-origin={'approval-row-' + record.id}
          >
            <div>
              <strong>
                {record.sourceName || record.sourceType || record.id}
              </strong>
              <p>
                {record.approvalType || 'Approval'} ·{' '}
                {record.runId ?? 'Unknown run'}
              </p>
            </div>
            <span className="cp-tag warn">{record.status || 'Unknown'}</span>
            <RelatedRun
              {...record}
              initialDb={
                saved?.focus === 'approval-row-' + record.id
                  ? saved.runDb
                  : undefined
              }
              onVerified={(db) => save('approval-row-' + record.id, db)}
            />
          </div>
        ))}
        <Pagination
          page={page}
          totalPages={pending?.totalPages}
          onChange={setPage}
        />
      </section>}
      {caps.status('queue') === 'notConfigured' && <section className="cp-panel" role="status">
        <div className="cp-item">
          <p>{caps.reason('queue').startsWith('Enable a durable queue') ? 'Durable Queue is disabled for this connection' : 'Queue statistics are unavailable'}</p>
          <button className="cp-btn" onClick={recheckQueue}>Recheck</button>
        </div>
      </section>}
      {(caps.allowed('queue') || caps.allowed('jobs')) && <section className="cp-panel">
        <div className="cp-head">
          <h2>
            <Layers />
            Durable Queue
          </h2>
          <Link className="cp-link" href="/?view=system&system_section=queue">
            Open queue
          </Link>
          {caps.allowed('queue') && <Refresh name="queue" refresh={queue.refresh} />}
        </div>
        {caps.allowed('queue') && <SourceResult {...queue} label="queue" onRetry={queue.refresh} />}
        <div className="cp-item">
          {caps.allowed('queue') && <strong>{queued ?? '—'} queued</strong>}
          {caps.allowed('jobs') && <button
            className="cp-btn"
            aria-expanded={!!jobsPage}
            onClick={() => setJobsPage(jobsPage ? undefined : 1)}
          >
            {jobsPage ? 'Hide jobs' : 'View jobs'}
          </button>}
        </div>
        {caps.allowed('jobs') && jobsPage && <Jobs {...jobs} page={jobsPage} setPage={setJobsPage} />}
      </section>}
      {caps.allowed('schedules') && <section className="cp-panel">
        <div className="cp-head">
          <h2>
            <CalendarClock />
            Schedules
          </h2>
          <Link
            className="cp-link"
            href="/?view=system&system_section=schedules"
          >
            All schedules
          </Link>
          <Refresh name="schedules" refresh={schedules.refresh} />
        </div>
        <SourceResult
          {...schedules}
          label="schedules"
          onRetry={schedules.refresh}
        />
        {list && !list.records.length && (
          <p className="cp-footnote">No visible schedules.</p>
        )}
        {list?.records.map((schedule) => (
          <div key={schedule.id}>
            <div className="cp-item">
              <div>
                <strong>{schedule.name || schedule.id}</strong>
                <p>
                  {schedule.cron || 'Unknown'} ·{' '}
                  {schedule.timezone || 'Unknown time zone'}
                </p>
              </div>
              <span className="cp-tag">
                {schedule.enabled === undefined
                  ? 'Unknown'
                  : schedule.enabled
                    ? 'Enabled'
                    : 'Disabled'}
              </span>
              {caps.allowed('scheduleHistory') && <button
                className="cp-btn"
                aria-expanded={expanded === schedule.id}
                onClick={() => {
                  setHistoryPage(1)
                  setExpanded(expanded === schedule.id ? '' : schedule.id)
                }}
              >
                Run history
              </button>}
            </div>
            {caps.allowed('scheduleHistory') && expanded === schedule.id && (
              <History
                {...history}
                target={schedule.target}
                page={historyPage}
                setPage={setHistoryPage}
                saved={saved}
                save={save}
              />
            )}
          </div>
        ))}
        <Pagination
          page={schedulePage}
          totalPages={list?.totalPages}
          onChange={(v) => {
            setExpanded('')
            setSchedulePage(v)
          }}
        />
      </section>}
    </>
  )
}
