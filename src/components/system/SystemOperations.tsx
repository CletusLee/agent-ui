'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useStore } from '@/store'
import {
  getSystemApprovals,
  getSystemScheduleRuns,
  getSystemSchedules,
  runHref,
  SystemReadError
} from './systemReads'

type Reader<T> = (signal: AbortSignal) => Promise<T>
type Request<T> =
  | { status: 'loading' }
  | { status: 'ready'; data: T }
  | { status: 'error'; message: string; httpStatus?: number; checkedAt: string }

const useSystemRead = <T,>(read: Reader<T>, refreshKey: number) => {
  const [retries, setRetries] = useState(0)
  const [settled, setSettled] = useState<{
    read: Reader<T>
    refreshKey: number
    retries: number
    result: Request<T>
  } | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    void read(controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return
        setSettled({
          read,
          refreshKey,
          retries,
          result: { status: 'ready', data }
        })
      },
      (error: unknown) => {
        if (controller.signal.aborted) return
        setSettled({
          read,
          refreshKey,
          retries,
          result: {
            status: 'error',
            message:
              error instanceof Error
                ? error.message
                : 'Unable to read this AgentOS source.',
            httpStatus:
              error instanceof SystemReadError ? error.httpStatus : undefined,
            checkedAt: new Date().toISOString()
          }
        })
      }
    )
    return () => controller.abort()
  }, [read, refreshKey, retries])

  const result: Request<T> =
    settled?.read === read &&
    settled.refreshKey === refreshKey &&
    settled.retries === retries
      ? settled.result
      : { status: 'loading' }
  return { result, refresh: () => setRetries((current) => current + 1) }
}

const formatDate = (value?: number, timeZone?: string) => {
  if (value === undefined) return 'Not returned'
  const date = new Date(value * 1000)
  if (Number.isNaN(date.getTime())) return 'Invalid timestamp'
  try {
    return date.toLocaleString(
      undefined,
      timeZone ? { timeZone, timeZoneName: 'short' } : undefined
    )
  } catch {
    return date.toISOString()
  }
}

const checkedStatus = (
  result: Request<{ httpStatus: number; checkedAt: string }>
) => {
  if (result.status === 'loading') return 'Checking AgentOS…'
  const { httpStatus, checkedAt } =
    result.status === 'ready' ? result.data : result
  return `${httpStatus === undefined ? 'Request failed' : `HTTP ${httpStatus}`} · Checked ${new Date(checkedAt).toLocaleString()}`
}

const SourceResult = ({
  result,
  label,
  onRetry
}: {
  result: Request<unknown>
  label: string
  onRetry: () => void
}) => {
  if (result.status === 'ready') return null
  if (result.status === 'loading') {
    return (
      <p
        role="status"
        className="rounded-lg border border-border bg-background p-5 text-sm text-muted"
      >
        Loading {label}…
      </p>
    )
  }
  return (
    <div
      role="alert"
      className="space-y-2 rounded-lg border border-destructive/25 bg-destructive/5 p-4"
    >
      <p className="text-sm text-destructive [overflow-wrap:anywhere]">
        {result.message}
      </p>
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>
        Retry {label}
      </Button>
    </div>
  )
}

const Pagination = ({
  page,
  totalPages,
  onChange
}: {
  page: number
  totalPages?: number
  onChange: (page: number) => void
}) => {
  if (page <= 1 && (totalPages ?? 1) <= 1) return null
  const pageCount = Math.max(1, totalPages ?? 1)
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2 text-xs text-muted">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={page <= 1}
        onClick={() => onChange(Math.max(1, page - 1))}
      >
        <ChevronLeft className="size-3.5" /> Previous
      </Button>
      <span>
        Page {page} of {pageCount}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={page >= pageCount}
        onClick={() => onChange(page + 1)}
      >
        Next <ChevronRight className="size-3.5" />
      </Button>
    </div>
  )
}

const sourceLabel = (count: number | undefined) =>
  count === undefined
    ? 'AgentOS'
    : `${count} ${count === 1 ? 'record' : 'records'}`

const tableHead = 'bg-background text-xs text-muted'
const cell = 'px-4 py-3 [overflow-wrap:anywhere]'

export const ApprovalsPanel = ({ refreshKey }: { refreshKey: number }) => {
  const { selectedEndpoint, authToken } = useStore()
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(1)
  const read = useCallback(
    (signal: AbortSignal) =>
      getSystemApprovals(
        selectedEndpoint,
        { page, status: status || undefined },
        authToken,
        signal
      ),
    [selectedEndpoint, page, status, authToken]
  )
  const { result, refresh } = useSystemRead(read, refreshKey)
  const data = result.status === 'ready' ? result.data : null

  return (
    <div className="min-w-0 overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border p-4">
        <div>
          <h3 className="text-base font-semibold text-primary">
            Central approval records
          </h3>
          <p className="mt-1 text-xs text-muted">
            GET /approvals · {checkedStatus(result)}
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid gap-1 text-xs text-muted">
            Status
            <select
              value={status}
              onChange={(event) => {
                setStatus(event.target.value)
                setPage(1)
              }}
              className="h-9 rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="">All statuses</option>
              {['pending', 'approved', 'rejected', 'expired', 'cancelled'].map(
                (value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                )
              )}
            </select>
          </label>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={refresh}
            disabled={result.status === 'loading'}
            aria-label="Refresh approvals"
          >
            <RefreshCw className="size-3.5" /> Refresh
          </Button>
        </div>
      </div>
      {!data ? (
        <div className="p-4">
          <SourceResult result={result} label="approvals" onRetry={refresh} />
        </div>
      ) : (
        <>
          {data.records.length === 0 ? (
            <p className="p-5 text-sm text-muted">
              {page > 1
                ? 'No approval records on this page.'
                : status
                  ? 'No central approvals match this status.'
                  : 'No central approval records were returned.'}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className={tableHead}>
                  <tr>
                    {[
                      'Approval / source',
                      'Status',
                      'Target',
                      'Created',
                      'Related run'
                    ].map((label) => (
                      <th scope="col" key={label} className={cell}>
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.records.map((record) => (
                    <tr key={record.id}>
                      <td className={cell}>
                        <span className="block font-semibold text-primary">
                          {record.sourceName || record.sourceType || 'Approval'}
                        </span>
                        <span className="text-xs text-muted">
                          {[
                            record.sourceType,
                            record.approvalType,
                            record.pauseType
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </td>
                      <td className={cell}>
                        {record.status ?? 'Not returned'}
                      </td>
                      <td className={cell}>
                        {record.target
                          ? `${record.target.type} · ${record.target.id}`
                          : 'Not identified'}
                      </td>
                      <td className={cell}>{formatDate(record.sourceAt)}</td>
                      <td className={cell}>
                        {record.href && (
                          <Link
                            href={record.href}
                            className="font-semibold text-brand underline underline-offset-2"
                          >
                            View run
                          </Link>
                        )}
                        {record.runStatus && (
                          <p className="text-xs text-muted">
                            {record.runStatus}
                          </p>
                        )}
                        {!record.href && !record.runStatus && 'Not identified'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="border-t border-border px-4 py-2 text-xs text-muted">
            {sourceLabel(data.totalCount)}
          </div>
          <Pagination
            page={page}
            totalPages={data.totalPages}
            onChange={setPage}
          />
        </>
      )}
    </div>
  )
}

type Schedule = Awaited<
  ReturnType<typeof getSystemSchedules>
>['records'][number]

const ScheduleHistory = ({
  schedule,
  refreshKey
}: {
  schedule: Schedule
  refreshKey: number
}) => {
  const { selectedEndpoint, authToken } = useStore()
  const read = useCallback(
    (signal: AbortSignal) =>
      getSystemScheduleRuns(selectedEndpoint, schedule.id, authToken, signal),
    [selectedEndpoint, schedule.id, authToken]
  )
  const { result, refresh } = useSystemRead(read, refreshKey)
  const data = result.status === 'ready' ? result.data : null
  const records = data?.records.filter(
    (record) => record.scheduleId === schedule.id
  )

  return (
    <div className="space-y-3 border-t border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h4 className="text-sm font-semibold text-primary">
            Schedule run history
          </h4>
          <p className="mt-1 text-xs text-muted">{checkedStatus(result)}</p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={refresh}
          disabled={result.status === 'loading'}
          aria-label="Refresh schedule run history"
        >
          <RefreshCw className="size-3.5" /> Refresh
        </Button>
      </div>
      <SourceResult
        result={result}
        label="schedule history"
        onRetry={refresh}
      />
      {data && records && records.length !== data.records.length && (
        <p role="alert" className="text-sm text-destructive">
          AgentOS returned history for a different schedule.
        </p>
      )}
      {records?.length === 0 && data?.records.length === 0 && (
        <p className="text-sm text-muted">
          No run history was returned for this schedule.
        </p>
      )}
      {records && records.length > 0 && (
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className={tableHead}>
              <tr>
                {[
                  'Attempt',
                  'Status',
                  'Triggered',
                  'Completed',
                  'AgentOS run'
                ].map((label) => (
                  <th scope="col" key={label} className={cell}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {records.map((record) => {
                const href = runHref(
                  schedule.target,
                  record.sessionId,
                  record.runId
                )
                return (
                  <tr key={record.id}>
                    <td className={cell}>{record.attempt ?? 'Not returned'}</td>
                    <td className={cell}>
                      {record.status || 'Not returned'}
                      {record.httpStatus !== undefined &&
                        ` · HTTP ${record.httpStatus}`}
                    </td>
                    <td className={cell}>
                      {formatDate(record.triggeredAt, schedule.timezone)}
                    </td>
                    <td className={cell}>
                      {formatDate(record.completedAt, schedule.timezone)}
                    </td>
                    <td className={cell}>
                      {href ? (
                        <Link
                          href={href}
                          className="font-semibold text-brand underline underline-offset-2"
                        >
                          View run
                        </Link>
                      ) : (
                        'Not identified'
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {data &&
            data.totalCount !== undefined &&
            data.totalCount > records.length && (
              <p className="pt-2 text-xs text-muted">
                Showing {records.length} of {data.totalCount} schedule runs.
              </p>
            )}
        </div>
      )}
    </div>
  )
}

export const SchedulesPanel = ({ refreshKey }: { refreshKey: number }) => {
  const { selectedEndpoint, authToken } = useStore()
  const [enabled, setEnabled] = useState('')
  const [page, setPage] = useState(1)
  const [openScheduleId, setOpenScheduleId] = useState<string | null>(null)
  const read = useCallback(
    (signal: AbortSignal) =>
      getSystemSchedules(
        selectedEndpoint,
        page,
        enabled ? enabled === 'enabled' : undefined,
        authToken,
        signal
      ),
    [selectedEndpoint, page, enabled, authToken]
  )
  const { result, refresh } = useSystemRead(read, refreshKey)
  const data = result.status === 'ready' ? result.data : null

  return (
    <div className="min-w-0 overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border p-4">
        <div>
          <h3 className="text-base font-semibold text-primary">
            Schedule definitions
          </h3>
          <p className="mt-1 text-xs text-muted">
            GET /schedules · {checkedStatus(result)}
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid gap-1 text-xs text-muted">
            State
            <select
              value={enabled}
              onChange={(event) => {
                setEnabled(event.target.value)
                setPage(1)
                setOpenScheduleId(null)
              }}
              className="h-9 rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="">All schedules</option>
              <option value="enabled">Enabled</option>
              <option value="disabled">Disabled</option>
            </select>
          </label>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={refresh}
            disabled={result.status === 'loading'}
            aria-label="Refresh schedules"
          >
            <RefreshCw className="size-3.5" /> Refresh
          </Button>
        </div>
      </div>
      {!data ? (
        <div className="p-4">
          <SourceResult result={result} label="schedules" onRetry={refresh} />
        </div>
      ) : (
        <>
          {data.records.length === 0 ? (
            <p className="p-5 text-sm text-muted">
              {page > 1
                ? 'No schedules on this page.'
                : enabled
                  ? `No ${enabled} schedules were returned.`
                  : 'No schedules were returned.'}
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {data.records.map((schedule) => {
                const open = openScheduleId === schedule.id
                return (
                  <li key={schedule.id} className="min-w-0">
                    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 p-4">
                      <div className="min-w-0 [overflow-wrap:anywhere]">
                        <p className="font-semibold text-primary">
                          {schedule.name || schedule.id}
                        </p>
                        <p className="mt-1 text-xs text-muted">
                          {schedule.enabled === undefined
                            ? 'State not returned'
                            : schedule.enabled
                              ? 'Enabled'
                              : 'Disabled'}{' '}
                          · {schedule.cron || 'No cron expression'} ·{' '}
                          {schedule.timezone || 'Time zone not returned'}
                        </p>
                        <p className="mt-1 text-xs text-muted">
                          Next run{' '}
                          {formatDate(schedule.nextRunAt, schedule.timezone)}
                        </p>
                        {schedule.target && (
                          <p className="mt-1 text-xs text-muted">
                            {schedule.target.type} · {schedule.target.id}
                          </p>
                        )}
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        aria-expanded={open}
                        onClick={() =>
                          setOpenScheduleId(open ? null : schedule.id)
                        }
                      >
                        {open ? 'Hide history' : 'View history'}
                      </Button>
                    </div>
                    {open && (
                      <ScheduleHistory
                        schedule={schedule}
                        refreshKey={refreshKey}
                      />
                    )}
                  </li>
                )
              })}
            </ul>
          )}
          <div className="border-t border-border px-4 py-2 text-xs text-muted">
            {sourceLabel(data.totalCount)}
          </div>
          <Pagination
            page={page}
            totalPages={data.totalPages}
            onChange={(nextPage) => {
              setPage(nextPage)
              setOpenScheduleId(null)
            }}
          />
        </>
      )}
    </div>
  )
}
