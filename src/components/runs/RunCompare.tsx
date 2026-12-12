import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, GitCompareArrows } from 'lucide-react'
import {
  AgentOSReadError,
  getSessionRunAPI,
  getSessionRunsPageAPI,
  getAllSessionsAPI
} from '@/api/os'
import { useStore } from '@/store'
import { useCapabilities } from '@/hooks/useCapabilities'
import type {
  SessionEntry,
  SessionRunRecord,
  WorkflowStepResult
} from '@/types/os'
import { runHref } from '../system/systemReads'
import {
  SourceResult,
  useSystemRead,
  Pagination
} from '../system/SystemOperations'
import BackToOperations from '../control/BackToOperations'
import {
  type Identity,
  matchesRun,
  displayNumber,
  delta,
  duration,
  durationLabel,
  tokens,
  stepStatus,
  pairSteps,
  publicText,
  toolCalls
} from './compare'

function useRun({ type, component, session, run, db }: Identity) {
  const { selectedEndpoint, authToken } = useStore()
  return useSystemRead(
    useCallback(
      async (signal: AbortSignal) => {
        const r = await getSessionRunAPI(
          selectedEndpoint,
          type,
          session,
          run,
          db,
          authToken,
          signal
        )
        if (!matchesRun(r, { type, component, session, run, db }))
          throw new AgentOSReadError(
            'Run identity could not be verified in this database.'
          )
        return r
      },
      [selectedEndpoint, type, component, session, run, db, authToken]
    ),
    0,
    !!session && !!run
  )
}

function count(r?: SessionRunRecord) {
  const value = tokens(r)
  return value !== undefined ? displayNumber(value) : 'Unavailable'
}

function runStatus(run?: SessionRunRecord) {
  return typeof run?.status === 'string' && run.status.trim()
    ? run.status
    : undefined
}

function Evidence({ run }: { run?: SessionRunRecord | WorkflowStepResult }) {
  const calls = toolCalls(run?.tools)
  const fields = [
    ['Tool calls', calls?.length === 0 ? 'None' : calls?.join('\n')],
    ['Error', publicText(run?.error ?? run?.error_message)],
    ['Input', publicText(run?.run_input)],
    ['Output', publicText(run?.content)]
  ]
  return (
    <dl>
      {fields.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value ?? 'Unavailable'}</dd>
        </div>
      ))}
    </dl>
  )
}

function Comparison({
  a,
  b,
  workflow
}: {
  a?: SessionRunRecord
  b?: SessionRunRecord
  workflow: boolean
}) {
  const pairs = workflow ? pairSteps(a, b) : []
  const statusA = runStatus(a)
  const statusB = runStatus(b)
  const summary = [
    [
      'Result',
      statusA,
      statusB,
      statusA && statusB
        ? statusA === statusB
          ? 'Same'
          : 'Changed'
        : 'Unavailable'
    ],
    [
      'Total duration',
      durationLabel(a),
      durationLabel(b),
      delta(duration(a), duration(b), ' s')
    ],
    ['Tokens', count(a), count(b), delta(tokens(a), tokens(b))]
  ]
  return (
    <>
      <section className="cp-panel">
        <div className="cp-head">
          <h2>Run results</h2>
          <small>Parent runs only · B − A</small>
        </div>
        <table className="cp-table">
          <thead>
            <tr>
              <th>Metric</th>
              <th>A</th>
              <th>B</th>
              <th>B − A</th>
            </tr>
          </thead>
          <tbody>
            {summary.map(([label, left, right, diff]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                <td>{left ?? 'Unavailable'}</td>
                <td>{right ?? 'Unavailable'}</td>
                <td>{diff}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      {workflow && (
        <section className="cp-panel">
          <div className="cp-head">
            <h2>Workflow steps</h2>
            <small>Matched by path, step ID and attempt</small>
          </div>
          {pairs.length ? (
            <table className="cp-table">
              <thead>
                <tr>
                  <th>Step</th>
                  <th>A</th>
                  <th>B</th>
                  <th>B − A</th>
                </tr>
              </thead>
              <tbody>
                {pairs.map(({ left, right, state }, i) => (
                  <tr key={JSON.stringify([a?.run_id, b?.run_id, i])}>
                    <th scope="row">
                      {(left || right)?.label}
                      {left &&
                        right &&
                        left.label !== right.label &&
                        ' → ' + right.label}
                      {state !== 'Paired' && (
                        <div className="warn">{state}</div>
                      )}
                    </th>
                    {[left, right].map((row, n) => (
                      <td key={n}>
                        {row ? (
                          <>
                            <small>{stepStatus(row.step)}</small>
                            <div>{durationLabel(row.step)}</div>
                            {(Array.isArray(row.step.tools) ||
                              publicText(row.step.content) ||
                              publicText(row.step.run_input)) && (
                              <details className="cp-step">
                                <summary>Evidence</summary>
                                <Evidence run={row.step} />
                              </details>
                            )}
                            {publicText(row.step.error) && (
                              <p className="bad">
                                {publicText(row.step.error)}
                              </p>
                            )}
                          </>
                        ) : (
                          '—'
                        )}
                      </td>
                    ))}
                    <td>
                      {delta(duration(left?.step), duration(right?.step), ' s')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="cp-footnote">No step results available.</p>
          )}
          <p className="cp-footnote">
            Nested durations are shown individually. Missing or ambiguous IDs,
            attempts and incompatible versions stay unpaired.
          </p>
        </section>
      )}
      <details className="cp-panel cp-disclosure" open>
        <summary>
          <strong>Tool calls, errors and public input / output</strong>
        </summary>
        <div className="cp-pair">
          {[a, b].map((item, i) => (
            <div key={i}>
              <strong>
                {i ? 'B' : 'A'} · {item?.run_id || 'Unavailable'}
              </strong>
              <Evidence run={item} />
            </div>
          ))}
        </div>
      </details>
    </>
  )
}

type Props = {
  current: Identity
  sessions: SessionEntry[]
  page: number
  pageCount: number
  pageSize: number
  storage?: string
  openTraces: (id: Identity) => void
  exit: () => void
}

export default function RunCompare({
  current,
  sessions,
  page,
  pageCount,
  pageSize,
  storage,
  openTraces,
  exit
}: Props) {
  const caps = useCapabilities()
  const { type, component, db } = current
  const { selectedEndpoint, authToken, connections, activeId, comparison } =
    useStore()
  const source = connections.find((c) => c.id === activeId)
  const [session, setSession] = useState(comparison?.session || '')
  const [run, setRun] = useState(comparison?.run || '')
  const [cursor, setCursor] = useState<number[]>(comparison?.cursors || [])
  const before = cursor.at(-1)
  const [sessionPage, setPage] = useState(comparison?.page || page)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    heading.current?.focus()
  }, [])
  const workflow = type === 'workflow'
  const otherPage = !workflow && sessionPage !== page
  const more = useSystemRead(
    useCallback(
      (signal: AbortSignal) =>
        getAllSessionsAPI(selectedEndpoint, type, component, db, authToken, {
          page: sessionPage,
          limit: pageSize,
          signal
        }),
      [selectedEndpoint, type, component, db, authToken, sessionPage, pageSize]
    ),
    0,
    otherPage
  )
  const options = (
    workflow
      ? sessions.slice((sessionPage - 1) * pageSize, sessionPage * pageSize)
      : otherPage
        ? more.result.status === 'ready'
          ? more.result.data.data
          : []
        : sessions
  ).filter(
    (s) =>
      !!s.session_id &&
      (!s.db_id || s.db_id === db) &&
      (!s[type + '_id'] || s[type + '_id'] === component)
  )
  const selected = options.find((s) => s.session_id === session)
  const runs = useSystemRead(
    useCallback(
      (signal: AbortSignal) =>
        getSessionRunsPageAPI(
          selectedEndpoint,
          type,
          session,
          db,
          authToken,
          signal,
          { limit: 10, beforeRunIndex: before }
        ),
      [selectedEndpoint, type, session, db, authToken, before]
    ),
    0,
    !!selected
  )
  const records =
    selected && runs.result.status === 'ready' ? runs.result.data : undefined
  const parents = records?.data.filter((r) => !r.parent_run_id) || []
  const candidates = parents.filter(
    (r) =>
      (session !== current.session || r.run_id !== current.run) &&
      (!r.session_id || r.session_id === session) &&
      (!r.db_id || r.db_id === db) &&
      (!r[type + '_id'] || r[type + '_id'] === component)
  )
  const indices = parents
    .map((r) => r.run_index)
    .filter(
      (i): i is number =>
        typeof i === 'number' && Number.isSafeInteger(i) && i >= 0
    )
  const oldest = indices.length ? Math.min(...indices) : undefined
  const canPage =
    oldest !== undefined && (before === undefined || oldest < before)
  const baseline = {
    ...current,
    session,
    run: candidates.some((r) => r.run_id === run) ? run : ''
  }
  const a = useRun(baseline)
  const b = useRun(current)
  const first =
    a.result.status === 'ready' && baseline.run ? a.result.data : undefined
  const second = b.result.status === 'ready' ? b.result.data : undefined
  function changeSession(id: string) {
    setSession(id)
    setRun('')
    setCursor([])
  }
  function rememberSelection() {
    useStore.setState({
      comparison: {
        origin: current,
        session,
        run,
        page: sessionPage,
        cursors: cursor
      }
    })
  }
  function trace(id: Identity) {
    rememberSelection()
    openTraces(id)
  }
  return (
    <main className="cp cp-page cp-compare">
      <BackToOperations db={db} />
      <div className="cp-title">
        <div>
          <h1 ref={heading} tabIndex={-1}>
            Run Compare
          </h1>
          <p>
            {source?.name} · {source?.environment} / {db} · {type} / {component}
          </p>
        </div>
        <button className="cp-btn" onClick={exit}>
          <ArrowLeft />
          Exit comparison
        </button>
      </div>
      <section className="cp-panel">
        <div className="cp-head">
          <h2>
            <GitCompareArrows />
            Choose a baseline
          </h2>
          <small>Read only · No runs or tools will be started</small>
        </div>
        <div className="cp-pair">
          <div>
            <label htmlFor="compare-session">Session for A</label>
            <select
              id="compare-session"
              aria-label="Baseline session"
              value={session}
              onChange={(e) => changeSession(e.target.value)}
            >
              <option value="">Choose session</option>
              {options.map((s) => (
                <option key={s.session_id} value={s.session_id}>
                  {s.session_name || s.session_id} · {s.session_id} ·{' '}
                  {s.session_type || type}
                </option>
              ))}
            </select>
            {otherPage && (
              <SourceResult
                result={more.result}
                label="sessions"
                onRetry={more.refresh}
              />
            )}
            <Pagination
              page={sessionPage}
              totalPages={pageCount}
              onChange={(v) => {
                changeSession('')
                setPage(v)
              }}
            />
          </div>
          <div>
            <label htmlFor="compare-run">Parent run for A</label>
            <select
              id="compare-run"
              aria-label="Baseline run"
              disabled={!selected || !records}
              value={baseline.run}
              onChange={(e) => setRun(e.target.value)}
            >
              <option value="">
                {records && !candidates.length
                  ? 'No other matching run'
                  : 'Choose run'}
              </option>
              {candidates.map((r) => (
                <option key={r.run_id} value={r.run_id}>
                  {r.run_id} · {runStatus(r) || 'Unknown'}
                </option>
              ))}
            </select>
            {selected && (
              <SourceResult
                result={runs.result}
                label="runs"
                onRetry={runs.refresh}
              />
            )}
            <span className="cp-flex">
              {!!cursor.length && (
                <button
                  className="cp-link"
                  onClick={() => {
                    setRun('')
                    setCursor(cursor.slice(0, -1))
                  }}
                >
                  Newer runs
                </button>
              )}
              {records?.hasMore &&
                (canPage ? (
                  <button
                    className="cp-link"
                    onClick={() => {
                      setRun('')
                      setCursor([...cursor, oldest])
                    }}
                  >
                    Older runs
                  </button>
                ) : (
                  <small>Cursor unavailable</small>
                ))}
            </span>
          </div>
        </div>
        <div className="cp-pair">
          {[baseline, current].map((id, i) => {
            const side = i ? 'B' : 'A'
            const request = i ? b : a
            const href = runHref(
              { type, id: component },
              id.session,
              id.run,
              db
            )
            return (
              <div key={side}>
                <strong>
                  {side} · {id.run || 'Select a baseline'}
                </strong>
                {id.run && (
                  <>
                    <p>
                      {id.session} ·{' '}
                      {(i ? storage : selected?.session_type) || 'Unknown'}{' '}
                      storage
                    </p>
                    <SourceResult
                      result={request.result}
                      label={'run ' + side}
                      onRetry={request.refresh}
                    />
                    {request.result.status === 'ready' && href && (
                      <div className="cp-flex mt-2 flex-wrap">
                        {i ? (
                          <button className="cp-link" onClick={exit}>
                            View run B
                          </button>
                        ) : (
                          <Link
                            className="cp-link"
                            href={
                              sessionPage > 1
                                ? href + '&runs_page=' + sessionPage
                                : href
                            }
                            onClick={rememberSelection}
                          >
                            View run A
                          </Link>
                        )}
                        {caps.visible('traces') && <button className="cp-btn" disabled={!caps.allowed('traces')} onClick={() => trace(id)}>
                          Traces {side}
                        </button>}
                      </div>
                    )}
                  </>
                )}
              </div>
            )
          })}
        </div>
      </section>
      <Comparison a={first} b={second} workflow={workflow} />
    </main>
  )
}
