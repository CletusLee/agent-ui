import { useEffect, useRef, useState, useMemo } from 'react'
import { GitCompareArrows, Network } from 'lucide-react'
import { useStore } from '@/store'
import type { Connection } from '@/control/connections'
import { capture } from '@/control/capture'
import {
  covers,
  difference,
  impact,
  keyOf,
  kinds,
  reverseIndex,
  type Snapshot,
  type Scope
} from '@/control/configDiff'
import { ConnectPrompt } from './ConnectionManager'
import { EnvironmentBadge } from './Controls'

function Values({ items }: { items?: string[] }) {
  if (!items) return <span className="text-muted">Unknown</span>
  return (
    <>{items.length ? items.map((v, i) => <div key={i}>{v}</div>) : 'None'}</>
  )
}

function Results({ a, b }: { a: Snapshot; b: Snapshot }) {
  const [filter, setFilter] = useState('')
  const [search, setSearch] = useState('')
  const { items, indexA, indexB } = useMemo(() => {
    const left = new Map(a.entries.map((e) => [keyOf(e), e]))
    const right = new Map(b.entries.map((e) => [keyOf(e), e]))
    const keys = Array.from(new Set([...left.keys(), ...right.keys()]))
    return {
      items: keys.map((key) => {
        const first = left.get(key),
          second = right.get(key)
        const kind = (first || second)!.kind
        const missingFromScope =
          (!first && !covers(a, kind)) || (!second && !covers(b, kind))
        return {
          key,
          first,
          second,
          ...difference(first, second, missingFromScope)
        }
      }),
      indexA: reverseIndex(a),
      indexB: reverseIndex(b)
    }
  }, [a, b])
  const visible = items.filter(
    (item) =>
      (!filter ||
        item.state === filter ||
        item.rows.some((r) => r.state === filter)) &&
      [
        item.key,
        item.first?.name,
        item.second?.name,
        ...item.tools.map((t) => t.label)
      ]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase())
  )
  return (
    <section className="cp-panel" aria-label="Configuration differences">
      <div className="cp-head">
        <h2>
          <GitCompareArrows />
          Configuration Diff
        </h2>
        <span>
          {visible.length} of {items.length} components
        </span>
      </div>
      <div className="cp-filters">
        <input
          className="max-w-full flex-1"
          type="search"
          aria-label="Find component or tool"
          placeholder="Find component or tool"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          aria-label="Difference filter"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        >
          <option value="">All fields</option>
          {['Different', 'Unknown', 'A only', 'B only', 'Same'].map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
      </div>
      <p className="cp-footnote">
        Visibility can differ by permission and scope. Current settings cannot
        establish the cause of a historical run failure.
      </p>
      {!visible.length && (
        <p className="cp-footnote">
          No matching components in the captured scope.
        </p>
      )}
      {visible.map(({ key, first, second, rows, state, tools }) => (
        <details className="cp-disclosure" key={key}>
          <summary>
            <strong>{second?.name || first?.name || key}</strong>{' '}
            <code>{key}</code>{' '}
            <span
              className={'cp-tag ' + (state === 'Same' ? 'active' : 'warn')}
            >
              {state}
            </span>
          </summary>
          {(first?.gap || second?.gap) && (
            <p className="cp-footnote warn">
              {first?.gap && 'A · ' + first.gap}{' '}
              {second?.gap && 'B · ' + second.gap}
            </p>
          )}
          <table className="cp-table" aria-label={'Settings for ' + key}>
            <thead>
              <tr>
                <th>Setting</th>
                <th>A · {a.environment}</th>
                <th>B · {b.environment}</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  <th scope="row">{r.label}</th>
                  <td>
                    <Values items={r.left} />
                  </td>
                  <td>
                    <Values items={r.right} />
                  </td>
                  <td className={r.state === 'Different' ? 'warn' : ''}>
                    {r.state}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {tools.map((t) => (
            <details key={t.key} className="cp-disclosure cp-impact">
              <summary>
                <Network className="inline" /> Tool impact · {t.label}
              </summary>
              <div className="cp-pair">
                {[
                  impact(indexA, first, t.key),
                  impact(indexB, second, t.key)
                ].map((paths, i) => (
                  <div key={i}>
                    <strong>
                      {i ? 'B' : 'A'} · {i ? b.name : a.name}
                    </strong>
                    {paths.map((p) => (
                      <p key={p}>{p}</p>
                    ))}
                    {!paths.length && <p>No confirmed path</p>}
                    {paths.length === 100 && <p>Limited to 100 paths</p>}
                  </div>
                ))}
              </div>
              <p className="cp-footnote">
                Only confirmed references in the captured scope. Name-only tools
                are local to their owner. Missing or ambiguous links are
                excluded.
              </p>
            </details>
          ))}
        </details>
      ))}
    </section>
  )
}

export default function ConfigurationDiff({ row }: { row?: Connection }) {
  const snapshots = useStore((s) => s.snapshots)
  const [scope, setScope] = useState<Scope>(snapshots.A?.scope || 'all')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  const cancel = () => {
    request.current?.abort()
    setBusy('')
    setError('')
  }
  const start = async (side: 'A' | 'B') => {
    if (!row || busy || (side === 'B' && !snapshots.A)) return
    const controller = new AbortController()
    const owner = useStore.getState().scope
    const signal = AbortSignal.any([owner.signal, controller.signal])
    request.current = controller
    setBusy(side)
    setError('')
    try {
      const result = await capture(row, scope, signal)
      const state = useStore.getState()
      if (
        signal.aborted ||
        state.activeId !== row.id ||
        state.scope !== owner ||
        (side === 'B' && state.snapshots.A !== snapshots.A)
      )
        return
      useStore.setState({ snapshots: { ...state.snapshots, [side]: result } })
    } catch (e) {
      if (!signal.aborted) {
        const reason =
          e instanceof Error && e.message.match(/403|404|5\d\d|timed out/i)?.[0]
        setError(
          'Capture failed' +
            (reason ? ' · ' + reason : '') +
            '. Check access and retry.'
        )
      }
    } finally {
      if (!signal.aborted) setBusy('')
    }
  }
  return (
    <>
      <section className="cp-panel">
        <div className="cp-head">
          <h2>
            <GitCompareArrows />
            Configuration snapshots
          </h2>
          {row && (
            <>
              <strong>{row.name}</strong>
              <EnvironmentBadge env={row.environment} />
            </>
          )}
        </div>
        <p className="cp-footnote">
          Keep A, then switch AgentOS in the header and capture B. Only A
          survives a switch. Both clear on reload. Credentials and prompts are
          excluded.
        </p>
        {row && (
          <div className="cp-filters">
            <label>
              Capture scope{' '}
              <select
                disabled={!!busy}
                value={scope}
                onChange={(e) => setScope(e.target.value as Scope)}
              >
                <option value="all">All visible components</option>
                {kinds.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>
            </label>
            {busy && (
              <>
                <span role="status">Capturing {busy}…</span>
                <button className="cp-btn" onClick={cancel}>
                  Cancel capture
                </button>
              </>
            )}
            {error && <span role="alert">{error}</span>}
          </div>
        )}
        <div className="cp-pair">
          {(['A', 'B'] as const).map((side) => {
            const item = snapshots[side]
            return (
              <div key={side}>
                <h3>
                  <strong>
                    {side} ·{' '}
                    {item?.name || (side === 'A' ? 'Baseline' : 'Comparison')}
                  </strong>{' '}
                  {item && <EnvironmentBadge env={item.environment} />}
                </h3>
                {item ? (
                  <>
                    <p>
                      {new Date(item.time).toLocaleString()} · {item.scope} ·{' '}
                      {item.entries.length} visible
                    </p>
                    <p>
                      {kinds
                        .map(
                          (k) =>
                            k +
                            ' ' +
                            (covers(item, k)
                              ? item.entries.filter((e) => e.kind === k).length
                              : item.incomplete.includes(k)
                                ? 'unknown'
                                : 'outside scope')
                        )
                        .join(' · ')}
                    </p>
                    {item.gaps.map((g) => (
                      <p className="warn" key={g}>
                        {g}
                      </p>
                    ))}
                    <button
                      className="cp-link mt-2"
                      onClick={() => {
                        cancel()
                        useStore.setState({
                          snapshots: { ...snapshots, [side]: undefined }
                        })
                      }}
                    >
                      Clear {side}
                    </button>
                  </>
                ) : (
                  <button
                    className="cp-btn primary mt-2"
                    disabled={!row || !!busy || (side === 'B' && !snapshots.A)}
                    onClick={() => void start(side)}
                  >
                    {side === 'A' ? 'Capture & keep A' : 'Capture B'}
                  </button>
                )}
              </div>
            )
          })}
        </div>
      </section>
      {!row && <ConnectPrompt />}
      {snapshots.A && snapshots.B && (
        <Results a={snapshots.A} b={snapshots.B} />
      )}
    </>
  )
}
