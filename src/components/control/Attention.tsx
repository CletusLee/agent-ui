import { ListChecks } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useCapabilities } from '@/hooks/useCapabilities'
import {
  eventTypes,
  orderedEvents,
  waiting,
  type ActionEvent,
  type OperationsReturn
} from '@/control/events'
import RelatedRun from '../system/RelatedRun'

type Source = {
  label: string
  scope: string
  lastSuccess?: number
  result: {
    status: string
    message?: string
    checkedAt?: string
    httpStatus?: number
  }
  refresh: () => void
}

const time = (t?: number) =>
  t === undefined ? '—' : new Date(t).toLocaleTimeString()

type Save = (key: string, runDb: string) => void

function EventRow({
  event: e,
  save,
  initialDb
}: {
  event: ActionEvent
  save: Save
  initialDb?: string
}) {
  const [open, setOpen] = useState(!!initialDb)
  return (
    <details
      className="cp-disclosure cp-event"
      data-event={e.key}
      data-origin={e.key}
      open={open}
      onToggle={(ev) => setOpen(ev.currentTarget.open)}
    >
      <summary>
        <span
          className={'cp-tag ' + (e.kind.endsWith('failed') ? 'bad' : 'warn')}
        >
          {e.kind}
        </span>
        <strong>{e.title}</strong>
        {['Pending approval', 'Queued jobs'].includes(e.kind) && (
          <span>{waiting(e.wait)}</span>
        )}
        <small>Checked {time(e.checked)}</small>
      </summary>
      {open && (
        <div className="cp-item">
          <div>
            <strong>{e.source}</strong>
            <p>{e.evidence}</p>
            {e.related && (
              <p>
                {[
                  e.related.dbId,
                  e.related.target?.type,
                  e.related.target?.id,
                  e.related.sessionId,
                  e.related.runId
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            )}
          </div>
          {e.related && (
            <RelatedRun
              {...e.related}
              initialDb={initialDb}
              onVerified={(runDb) => save(e.key, runDb)}
            />
          )}
          {e.retry && (
            <button className="cp-btn" onClick={e.retry}>
              Retry source
            </button>
          )}
        </div>
      )}
    </details>
  )
}

export default function Attention({
  events,
  sources,
  canReadRuns,
  db,
  databases,
  changeDb,
  filter,
  setFilter,
  order,
  setOrder,
  save,
  saved
}: {
  events: ActionEvent[]
  sources: Source[]
  canReadRuns: boolean
  db: string
  databases: string[]
  changeDb: (db: string) => void
  filter: string
  setFilter: (v: string) => void
  order: string
  setOrder: (v: string) => void
  save: Save
  saved?: OperationsReturn
}) {
  const caps = useCapabilities()
  const filters = eventTypes.filter((kind) => {
    switch (kind) {
      case 'Run failed':
      case 'Run paused': return canReadRuns
      case 'Schedule failed': return caps.allowed('schedules') && caps.allowed('scheduleHistory')
      case 'Pending approval': return caps.allowed('approvals')
      case 'Queued jobs': return caps.allowed('queue')
      default: return true
    }
  })
  const filterAvailable = !filter || filters.some((kind) => kind === filter)
  useEffect(() => {
    if (!filterAvailable) setFilter('')
  }, [filterAvailable, setFilter])
  const errors: ActionEvent[] = sources
    .filter((s) => s.result.status === 'error')
    .map((s) => ({
      key: 'error-' + s.label,
      kind: 'Source unavailable',
      title: s.label,
      source: s.scope,
      checked: Date.parse(s.result.checkedAt!),
      evidence: [s.result.httpStatus, s.result.message]
        .filter(Boolean)
        .join(' · '),
      retry: s.refresh
    }))
  const rows = orderedEvents([...events, ...errors], filter, order)
  const loading = sources.some((s) => s.result.status === 'loading')
  return (
    <section className="cp-panel" aria-label="Needs attention">
      <div className="cp-head">
        <h2 tabIndex={-1} id="attention-heading">
          <ListChecks />
          Needs attention
        </h2>
        {canReadRuns && <label>
          Recent runs DB{' '}
          <select value={db} onChange={(e) => changeDb(e.target.value)}>
            {databases.length !== 1 && (
              <option value="">
                {databases.length ? 'Choose DB' : 'No confirmed DB'}
              </option>
            )}
            {databases.map((id) => (
              <option key={id}>{id}</option>
            ))}
          </select>
        </label>}
      </div>
      <div className="cp-sources">
        {sources.map(({ label, scope, lastSuccess, result, refresh }) => (
          <div key={label}>
            <strong>{label}</strong>
            <button
              className="cp-link"
              onClick={refresh}
              aria-label={'Recheck ' + label}
            >
              {result.status === 'error' ? 'Retry' : 'Refresh'}
            </button>
            <p>{scope}</p>
            <small>Last success · {time(lastSuccess)}</small>
            {result.status !== 'ready' && (
              <p className="warn">
                {result.status === 'loading'
                  ? 'Checking…'
                  : 'Read failed · ' + time(Date.parse(result.checkedAt!))}
              </p>
            )}
          </div>
        ))}
      </div>
      <div className="cp-filters">
        <select
          aria-label="Event type"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        >
          <option value="">All event types</option>
          {filters.map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
        <select
          aria-label="Event order"
          value={order}
          onChange={(e) => setOrder(e.target.value)}
        >
          <option value="severity">Failures first</option>
          <option value="wait">Longest wait first</option>
        </select>
        <small>Loaded pages only · Counts can overlap</small>
      </div>
      {!rows.length && (
        <p className="cp-footnote">
          {loading
            ? 'Checking sources…'
            : !sources.length
              ? 'Choose a session database to check recent runs.'
              : 'No matching events in the loaded data.'}
        </p>
      )}
      {rows.map((e) => (
        <EventRow
          key={e.key}
          event={e}
          save={save}
          initialDb={saved?.focus === e.key ? saved.runDb : undefined}
        />
      ))}
      <p className="cp-footnote">
        {canReadRuns && 'Recent activity samples the last five updated sessions, one latest parent run per session. '}
        {caps.allowed('schedules') && caps.allowed('scheduleHistory') && 'Expand Run history below to include its loaded page.'}
      </p>
    </section>
  )
}
