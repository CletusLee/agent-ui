import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import {
  Activity,
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Ellipsis,
  KeyRound,
  LayoutGrid,
  LockKeyhole,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  Star,
  Table2,
  Trash2,
  X
} from 'lucide-react'
import { useStore } from '@/store'
import {
  cancelChecks,
  runControlledBatchChecks,
  testSaved
} from '@/control/checks'
import {
  checkedAt,
  connectionStatus,
  environments,
  formatTime,
  type Connection,
  type Environment
} from '@/control/connections'
import {
  isFaultHealth,
  loadFleetPrefs,
  MAX_PINNED,
  prunePrefsIds,
  saveFleetPrefs,
  sortFleetItems,
  togglePinnedId,
  type FleetGroupBy,
  type FleetSortBy,
  type FleetUserPrefs,
  type FleetViewMode
} from '@/control/fleetPrefs'
import {
  CheckGrid,
  Dialog,
  EnvironmentBadge,
  ServerIcon,
  Status
} from './Controls'
import { useConnections } from './ConnectionManager'
import ConnectionFiles from './ConnectionFiles'
import MetadataSourcesPanel from './MetadataSourcesPanel'

const PREFS_EVENT = 'cp-fleet-prefs-changed'
const GROUP_ENV_ORDER: readonly Environment[] = ['PROD', 'UAT', 'DEV', 'LOCAL']

function directHealth(row: Connection, isActive: boolean): string {
  if (row.checks.config?.ok) return 'available'
  const label = connectionStatus(row, isActive)
  if (label === 'Token rejected') return 'unauthorized'
  if (label === 'Token required' || label === 'Reachable · token required')
    return 'missing_credential'
  if (label === 'Unreachable' || label === 'Timed out') return 'offline'
  if (label === 'Not tested' || label === 'Checking' || label === 'Cancelled')
    return 'unchecked'
  return 'error'
}

function More({ row }: { row: Connection }) {
  const { edit, dispose } = useConnections()
  const [anchor, setAnchor] = useState<HTMLButtonElement>()
  const close = () => setAnchor(undefined)
  return (
    <>
      <button
        className="cp-icon"
        aria-label={'More actions for ' + row.name}
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        onClick={(e) => setAnchor(e.currentTarget)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setAnchor(e.currentTarget)
          }
        }}
      >
        <Ellipsis />
      </button>
      {anchor && (
        <Dialog title={'Actions for ' + row.name} anchor={anchor} close={close}>
          <div className="cp-menu cp-actions" onClick={close}>
            <button onClick={() => edit(row)}>
              <Pencil />
              Edit connection
            </button>
            <button
              onClick={() => {
                useStore.setState({ selectedId: row.id })
                void testSaved(row)
              }}
            >
              <RefreshCw />
              Test connection
            </button>
            <button onClick={() => edit(row, true)}>
              <KeyRound />
              {row.token ? 'Replace token' : 'Add token'}
            </button>
            <button disabled={!row.token} onClick={() => dispose('clear', row)}>
              <LockKeyhole />
              Clear token
            </button>
            <button className="bad" onClick={() => dispose('remove', row)}>
              <Trash2 />
              Remove connection
            </button>
          </div>
        </Dialog>
      )}
    </>
  )
}

export default function Connections() {
  const { active, choose, edit, dispose } = useConnections()
  const connections = useStore((s) => s.connections)
  const selected = useStore((s) =>
    s.connections.find((row) => row.id === s.selectedId)
  )
  const [text, setText] = useState('')
  const [env, setEnv] = useState('')
  const [prefs, setPrefs] = useState<FleetUserPrefs>(() =>
    loadFleetPrefs('direct')
  )
  const [pinNotice, setPinNotice] = useState<string | null>(null)
  const [pageSize, setPageSize] = useState<20 | 50 | 'all'>(20)
  const [page, setPage] = useState(1)
  const [batch, setBatch] = useState<{
    running: boolean
    done: number
    total: number
    label: string
  } | null>(null)
  const batchAbortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    const sync = () => setPrefs(loadFleetPrefs('direct'))
    window.addEventListener(PREFS_EVENT, sync)
    return () => window.removeEventListener(PREFS_EVENT, sync)
  }, [])

  useEffect(() => {
    return () => {
      batchAbortRef.current?.abort()
    }
  }, [])

  const updatePrefs = (updater: (prev: FleetUserPrefs) => FleetUserPrefs) => {
    setPrefs((prev) => {
      const next = updater(prev)
      saveFleetPrefs('direct', next)
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event(PREFS_EVENT))
      }
      return next
    })
  }

  const togglePin = (row: Connection) => {
    const validIds = new Set(connections.map((c) => c.id))
    const pruned = prunePrefsIds(prefs, validIds)
    const result = togglePinnedId(pruned.pinnedIds, row.id)
    if (result.limitReached) {
      setPinNotice(`Up to ${MAX_PINNED} pinned connections.`)
      return
    }
    setPinNotice(null)
    updatePrefs(() => ({ ...pruned, pinnedIds: result.pinnedIds }))
  }

  const viewMode: FleetViewMode = prefs.viewMode
  const groupBy: FleetGroupBy =
    prefs.groupBy === 'environment' ? 'environment' : 'none'
  const sortBy: FleetSortBy = prefs.sortBy
  const pinnedSet = useMemo(() => new Set(prefs.pinnedIds), [prefs.pinnedIds])

  const kpi = useMemo(() => {
    let fault = 0
    let available = 0
    let pendingOrToken = 0
    for (const row of connections) {
      const h = directHealth(row, row.id === active?.id)
      if (h === 'available') available++
      else if (h === 'offline' || h === 'error' || h === 'unauthorized') fault++
      else pendingOrToken++
    }
    return {
      fault,
      available,
      pendingOrToken,
      total: connections.length
    }
  }, [connections, active?.id])

  const filtered = useMemo(() => {
    const q = text.trim().toLowerCase()
    return connections.filter(
      (row) =>
        (!env || env === row.environment) &&
        (!q || (row.name + ' ' + row.baseUrl).toLowerCase().includes(q))
    )
  }, [connections, env, text])

  const sorted = useMemo(() => {
    const annotated = filtered.map((row) => ({
      row,
      name: row.name,
      environment: row.environment,
      health: directHealth(row, row.id === active?.id),
      checkedAt: checkedAt(row.checks)
    }))
    return sortFleetItems(annotated, sortBy).map((item) => item.row)
  }, [filtered, active?.id, sortBy])

  const pinnedConnections = useMemo(
    () => connections.filter((c) => pinnedSet.has(c.id)),
    [connections, pinnedSet]
  )

  useEffect(() => {
    setPage(1)
  }, [text, env, sortBy, groupBy, pageSize])

  const showPagination = sorted.length > 20
  const effectivePageSize =
    !showPagination || pageSize === 'all' ? sorted.length || 1 : pageSize
  const totalPages = Math.max(1, Math.ceil(sorted.length / effectivePageSize))
  const safePage = Math.min(page, totalPages)
  const startIdx = (safePage - 1) * effectivePageSize
  const pageRows =
    !showPagination || pageSize === 'all'
      ? sorted
      : sorted.slice(startIdx, startIdx + effectivePageSize)

  const groupedRows = useMemo(() => {
    if (groupBy !== 'environment') return null
    const map = new Map<Environment, Connection[]>()
    for (const e of GROUP_ENV_ORDER) map.set(e, [])
    for (const row of pageRows) {
      const list = map.get(row.environment)
      if (list) list.push(row)
    }
    return GROUP_ENV_ORDER.map((e) => {
      const items = map.get(e) ?? []
      const faultCount = items.filter((row) => {
        const h = directHealth(row, row.id === active?.id)
        return isFaultHealth(h) && h !== 'missing_credential'
      }).length
      return { env: e, items, faultCount }
    }).filter((g) => g.items.length > 0)
  }, [groupBy, pageRows, active?.id])

  const startBatchCheck = async (rows: Connection[], label: string) => {
    if (!rows.length) return
    batchAbortRef.current?.abort()
    const controller = new AbortController()
    batchAbortRef.current = controller
    setBatch({ running: true, done: 0, total: rows.length, label })
    try {
      await runControlledBatchChecks(rows, {
        concurrency: 4,
        signal: controller.signal,
        onProgress: (done, total) => {
          setBatch((prev) =>
            prev ? { ...prev, done, total } : { running: true, done, total, label }
          )
        }
      })
    } finally {
      if (batchAbortRef.current === controller) {
        batchAbortRef.current = null
        setBatch(null)
      }
    }
  }

  const cancelBatchCheck = () => {
    batchAbortRef.current?.abort()
    batchAbortRef.current = null
    setBatch(null)
  }

  if (!connections.length)
    return (
      <section className="cp-panel cp-empty">
        <Server size={32} />
        <h2>Add your first AgentOS</h2>
        <p>
          Add an AgentOS URL or use Import above to restore saved connections.
          You can supply a token when you’re ready to connect.
        </p>
        <button className="cp-btn primary" onClick={() => edit()}>
          <Plus />
          Add AgentOS
        </button>
      </section>
    )

  const renderActionCell = (row: Connection, activeRow: boolean) => (
    <div className="cp-flex cp-row-actions">
      <button
        type="button"
        className={'cp-pin-btn' + (pinnedSet.has(row.id) ? ' pinned' : '')}
        aria-label={(pinnedSet.has(row.id) ? 'Unpin ' : 'Pin ') + row.name}
        aria-pressed={pinnedSet.has(row.id)}
        title={pinnedSet.has(row.id) ? 'Unpin' : `Pin (max ${MAX_PINNED})`}
        onClick={() => togglePin(row)}
      >
        <Star size={14} fill={pinnedSet.has(row.id) ? 'currentColor' : 'none'} />
      </button>
      {activeRow && row.checks.config?.ok ? (
        <span className="cp-flex cp-active">
          <Check />
          Active
        </span>
      ) : (
        <button
          className="cp-btn"
          disabled={row.checks.config?.pending}
          onClick={() => choose(row)}
        >
          {!row.token && (!row.anonymous || row.checks.config?.status === 401)
            ? 'Add token'
            : row.checks.config && !row.checks.config.ok
              ? 'Retry'
              : 'Switch'}
        </button>
      )}
      <More row={row} />
    </div>
  )

  const renderSplitRow = (row: Connection) => {
    const activeRow = row.id === active?.id
    return (
      <div
        className="cp-row"
        key={row.id}
        data-selected={row.id === selected?.id}
      >
        <button
          className="cp-name"
          aria-pressed={row.id === selected?.id}
          onClick={() => useStore.setState({ selectedId: row.id })}
        >
          <ServerIcon env={row.environment} />
          <span className="min-w-0 flex-1">
            <strong className="block truncate" title={row.name}>
              {row.name}
            </strong>
            <code className="truncate" title={row.baseUrl}>
              {row.baseUrl}
            </code>
          </span>
        </button>
        <EnvironmentBadge env={row.environment} />
        <Status row={row} active={activeRow} />
        <span className="cp-flex">
          {row.token ? (
            <>
              <KeyRound />
              In memory
            </>
          ) : row.anonymous ? (
            'Public'
          ) : (
            '—  Not set'
          )}
        </span>
        <span>
          <span className="cp-mobile">Checked </span>
          {formatTime(checkedAt(row.checks))}
        </span>
        {renderActionCell(row, activeRow)}
      </div>
    )
  }

  const renderTableRows = (rows: Connection[]) => (
    <div className="cp-table-scroll">
      <table className="cp-table cp-fleet-table">
        <thead>
          <tr>
            <th>AgentOS</th>
            <th>Env</th>
            <th>Status</th>
            <th>Agno</th>
            <th>Auth</th>
            <th>Checked</th>
            <th className="text-right">Actions</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const activeRow = row.id === active?.id
            return (
              <tr
                key={row.id}
                data-selected={row.id === selected?.id}
                onClick={() => useStore.setState({ selectedId: row.id })}
              >
                <td>
                  <button
                    type="button"
                    className="cp-table-name"
                    aria-pressed={row.id === selected?.id}
                    onClick={() => useStore.setState({ selectedId: row.id })}
                  >
                    <strong className="block truncate" title={row.name}>
                      {row.name}
                    </strong>
                    <code className="block truncate" title={row.baseUrl}>
                      {row.baseUrl}
                    </code>
                  </button>
                </td>
                <td>
                  <EnvironmentBadge env={row.environment} />
                </td>
                <td>
                  <Status row={row} active={activeRow} />
                </td>
                <td>{row.checks.info?.version ?? '—'}</td>
                <td>
                  {row.token
                    ? 'In memory'
                    : row.anonymous
                      ? 'Public'
                      : 'Not set'}
                </td>
                <td>{formatTime(checkedAt(row.checks))}</td>
                <td
                  onClick={(e) => e.stopPropagation()}
                  className="cp-fleet-table-actions"
                >
                  {renderActionCell(row, activeRow)}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )

  const renderCardGrid = (rows: Connection[]) => (
    <div className="cp-cards-grid">
      {rows.map((row) => {
        const activeRow = row.id === active?.id
        return (
          <article
            key={row.id}
            className="cp-status-card"
            data-selected={row.id === selected?.id}
          >
            <div className="cp-status-card-head">
              <button
                type="button"
                className="cp-name min-w-0 flex-1"
                aria-pressed={row.id === selected?.id}
                onClick={() => useStore.setState({ selectedId: row.id })}
              >
                <ServerIcon env={row.environment} />
                <span className="min-w-0 flex-1">
                  <strong className="block truncate" title={row.name}>
                    {row.name}
                  </strong>
                  <code className="truncate" title={row.baseUrl}>
                    {row.baseUrl}
                  </code>
                </span>
              </button>
              <button
                type="button"
                className={'cp-pin-btn' + (pinnedSet.has(row.id) ? ' pinned' : '')}
                aria-label={(pinnedSet.has(row.id) ? 'Unpin ' : 'Pin ') + row.name}
                aria-pressed={pinnedSet.has(row.id)}
                title={pinnedSet.has(row.id) ? 'Unpin' : `Pin (max ${MAX_PINNED})`}
                onClick={() => togglePin(row)}
              >
                <Star
                  size={14}
                  fill={pinnedSet.has(row.id) ? 'currentColor' : 'none'}
                />
              </button>
            </div>
            <div className="cp-status-card-meta">
              <EnvironmentBadge env={row.environment} />
              <Status row={row} active={activeRow} />
              {row.checks.info?.version && (
                <span className="cp-tag">Agno {row.checks.info.version}</span>
              )}
            </div>
            <div className="cp-status-card-foot">
              <small>
                {row.token ? 'Token in memory' : row.anonymous ? 'Public' : 'No token'} ·{' '}
                {formatTime(checkedAt(row.checks))}
              </small>
              <div className="cp-flex">
                <button
                  type="button"
                  className="cp-icon"
                  aria-label={'Test ' + row.name}
                  title="Test connection"
                  onClick={() => {
                    useStore.setState({ selectedId: row.id })
                    void testSaved(row)
                  }}
                >
                  <RefreshCw />
                </button>
                {activeRow && row.checks.config?.ok ? (
                  <span className="cp-flex cp-active">
                    <Check />
                    Active
                  </span>
                ) : (
                  <button
                    className="cp-btn"
                    disabled={row.checks.config?.pending}
                    onClick={() => choose(row)}
                  >
                    {!row.token &&
                    (!row.anonymous || row.checks.config?.status === 401)
                      ? 'Add token'
                      : row.checks.config && !row.checks.config.ok
                        ? 'Retry'
                        : 'Switch'}
                  </button>
                )}
                <More row={row} />
              </div>
            </div>
          </article>
        )
      })}
    </div>
  )

  const renderListBody = (rows: Connection[]) => {
    if (!rows.length) {
      return <div className="cp-empty">No matching connections.</div>
    }
    if (viewMode === 'table') return renderTableRows(rows)
    if (viewMode === 'cards') return renderCardGrid(rows)
    return (
      <>
        <div className="cp-row cp-columns" aria-hidden>
          <span>AgentOS</span>
          <span>Environment</span>
          <span>Last status</span>
          <span>Auth token</span>
          <span>Checked</span>
          <span className="text-right">Actions</span>
        </div>
        {rows.map(renderSplitRow)}
      </>
    )
  }

  const listPanel = (
    <section className="cp-panel" aria-label="Saved connections">
      <div className="cp-filters">
        <div>
          <Search />
          <input
            type="search"
            aria-label="Search name or URL"
            placeholder="Search name or URL"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </div>
        <select
          aria-label="Environment filter"
          value={env}
          onChange={(e) => setEnv(e.target.value)}
        >
          <option value="">All environments</option>
          {environments.map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
        <select
          aria-label="Sort connections"
          value={sortBy}
          onChange={(e) =>
            updatePrefs((prev) => ({
              ...prev,
              sortBy: e.target.value as FleetSortBy
            }))
          }
        >
          <option value="fault_first">Sort: Fault first</option>
          <option value="environment">Sort: Environment</option>
          <option value="name">Sort: Name</option>
          <option value="checked_at">Sort: Last checked</option>
        </select>
        {(env || text) && (
          <button
            className="cp-link"
            onClick={() => {
              setText('')
              setEnv('')
            }}
          >
            Clear filters
          </button>
        )}
        <button
          className="cp-link ml-auto"
          disabled={!connections.some((c) => c.token)}
          onClick={() => dispose('all')}
        >
          <LockKeyhole />
          Clear all tokens
        </button>
      </div>

      <div className="cp-fleet-toolbar">
        <div className="cp-segmented" role="group" aria-label="View mode">
          <button
            type="button"
            className={viewMode === 'split' ? 'active' : ''}
            aria-pressed={viewMode === 'split'}
            onClick={() =>
              updatePrefs((prev) => ({ ...prev, viewMode: 'split' }))
            }
          >
            <Columns2 size={14} />
            Split + Sticky
          </button>
          <button
            type="button"
            className={viewMode === 'table' ? 'active' : ''}
            aria-pressed={viewMode === 'table'}
            onClick={() =>
              updatePrefs((prev) => ({ ...prev, viewMode: 'table' }))
            }
          >
            <Table2 size={14} />
            Overview Table
          </button>
          <button
            type="button"
            className={viewMode === 'cards' ? 'active' : ''}
            aria-pressed={viewMode === 'cards'}
            onClick={() =>
              updatePrefs((prev) => ({ ...prev, viewMode: 'cards' }))
            }
          >
            <LayoutGrid size={14} />
            Status Cards
          </button>
        </div>

        <div className="cp-segmented" role="group" aria-label="Grouping">
          <button
            type="button"
            className={groupBy === 'none' ? 'active' : ''}
            aria-pressed={groupBy === 'none'}
            onClick={() =>
              updatePrefs((prev) => ({ ...prev, groupBy: 'none' }))
            }
          >
            List
          </button>
          <button
            type="button"
            className={groupBy === 'environment' ? 'active' : ''}
            aria-pressed={groupBy === 'environment'}
            onClick={() =>
              updatePrefs((prev) => ({ ...prev, groupBy: 'environment' }))
            }
          >
            Group by Environment
          </button>
        </div>

        <div className="cp-flex cp-batch-actions">
          <button
            type="button"
            className="cp-btn"
            disabled={batch?.running || !sorted.length}
            onClick={() => void startBatchCheck(sorted, 'visible')}
          >
            <RefreshCw />
            Check visible (max 4)
          </button>
          {pinnedConnections.length > 0 && (
            <button
              type="button"
              className="cp-btn"
              disabled={batch?.running}
              onClick={() => void startBatchCheck(pinnedConnections, 'pinned')}
            >
              <Star size={13} />
              Check pinned ({pinnedConnections.length})
            </button>
          )}
          {batch?.running && (
            <button
              type="button"
              className="cp-btn danger"
              onClick={cancelBatchCheck}
            >
              <X />
              Cancel all
            </button>
          )}
        </div>
      </div>

      {batch?.running && (
        <div className="cp-batch-progress" role="status" aria-live="polite">
          <div className="cp-flex justify-between">
            <span>
              Checking {batch.label} connections: {batch.done} / {batch.total}
            </span>
            <span>
              {batch.total > 0
                ? Math.round((batch.done / batch.total) * 100)
                : 0}
              %
            </span>
          </div>
          <div className="cp-progress-track">
            <div
              className="cp-progress-fill"
              style={{
                width: `${batch.total > 0 ? Math.round((batch.done / batch.total) * 100) : 0}%`
              }}
            />
          </div>
        </div>
      )}

      {pinNotice && (
        <div className="cp-pin-banner" role="status">
          <span>{pinNotice}</span>
          <button
            type="button"
            className="cp-icon"
            aria-label="Dismiss notice"
            onClick={() => setPinNotice(null)}
          >
            <X />
          </button>
        </div>
      )}

      {groupedRows ? (
        groupedRows.length === 0 ? (
          <div className="cp-empty">No matching connections.</div>
        ) : (
          groupedRows.map((group) => (
            <details key={group.env} className="cp-group" open>
              <summary className="cp-group-summary">
                <EnvironmentBadge env={group.env} />
                <strong>{group.items.length} connections</strong>
                {group.faultCount > 0 && (
                  <span className="cp-tag bad">{group.faultCount} fault</span>
                )}
              </summary>
              {renderListBody(group.items)}
            </details>
          ))
        )
      ) : (
        renderListBody(pageRows)
      )}

      {showPagination && (
        <div className="cp-pagination" aria-label="Pagination">
          <span>
            Showing {startIdx + 1}–
            {Math.min(startIdx + pageRows.length, sorted.length)} of{' '}
            {sorted.length}
          </span>
          <div className="cp-flex">
            <label className="cp-flex">
              <span>Per page</span>
              <select
                aria-label="Connections per page"
                value={String(pageSize)}
                onChange={(e) => {
                  const val = e.target.value
                  setPageSize(val === 'all' ? 'all' : (Number(val) as 20 | 50))
                }}
              >
                <option value="20">20</option>
                <option value="50">50</option>
                <option value="all">All</option>
              </select>
            </label>
            {pageSize !== 'all' && (
              <>
                <button
                  type="button"
                  className="cp-btn"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft />
                  Prev
                </button>
                <span className="cp-page-num">
                  {safePage} / {totalPages}
                </span>
                <button
                  type="button"
                  className="cp-btn"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  Next
                  <ChevronRight />
                </button>
              </>
            )}
          </div>
        </div>
      )}

      <div className="cp-footnote">
        <ShieldCheck />
        Settings are saved locally. Tokens clear on reload.
      </div>
    </section>
  )

  const detailPanels = selected ? (
    <>
      <section className="cp-panel" aria-label="Connection checks">
        <div className="cp-head">
          <h2>
            <Activity />
            Connection checks
          </h2>
          {active?.id === selected.id && selected.checks.config?.ok && (
            <Link className="cp-link" href="/?view=overview">
              <ArrowUpRight />
              Open overview
            </Link>
          )}
          <button className="cp-btn" onClick={() => edit(selected)}>
            <Pencil />
            Edit
          </button>
          <button className="cp-btn" onClick={() => void testSaved(selected)}>
            <RefreshCw />
            Test connection
          </button>
        </div>
        <div className="cp-meta">
          <span className="truncate" title={`${selected.name} · ${selected.baseUrl}`}>
            {selected.name} · {selected.baseUrl}
          </span>
          <span>
            Last checked at {formatTime(checkedAt(selected.checks))}
          </span>
        </div>
        <CheckGrid
          checks={selected.checks}
          retry={(source) => void testSaved(selected, source)}
          cancel={(source) => cancelChecks(selected.id, source)}
        />
      </section>
    </>
  ) : viewMode === 'split' ? (
    <section className="cp-panel cp-empty" aria-label="Connection checks">
      <Activity size={24} />
      <p>Select a connection to inspect health checks and metadata sources.</p>
    </section>
  ) : null

  return (
    <>
      <section className="cp-panel cp-fleet-kpi" aria-label="Fleet status summary">
        <div className="cp-metrics">
          <div>
            <small>Fault / Offline</small>
            <strong className={kpi.fault > 0 ? 'bad block' : 'block'}>
              {kpi.fault}
            </strong>
          </div>
          <div>
            <small>Connected / Available</small>
            <strong className={kpi.available > 0 ? 'good block' : 'block'}>
              {kpi.available}
            </strong>
          </div>
          <div>
            <small>Token Required / Unchecked</small>
            <strong className={kpi.pendingOrToken > 0 ? 'warn block' : 'block'}>
              {kpi.pendingOrToken}
            </strong>
          </div>
          <div>
            <small>Total</small>
            <strong className="block">{kpi.total}</strong>
          </div>
        </div>
      </section>

      {viewMode === 'split' ? (
        <div className="cp-split-layout">
          <div className="min-w-0">{listPanel}</div>
          <div className="cp-split-sticky min-w-0">{detailPanels}</div>
        </div>
      ) : (
        <>
          {listPanel}
          {detailPanels}
        </>
      )}
      {selected && <MetadataSourcesPanel key={selected.id} connection={selected} />}
    </>
  )
}

export function ConnectionHeader({
  showFiles,
  imported
}: {
  showFiles: boolean
  imported: () => void
}) {
  const { edit } = useConnections()
  return (
    <div className="cp-title">
      <div>
        <h1>Control Plane</h1>
        <p>
          Manage AgentOS connections and choose the environment for all
          workspaces.
        </p>
      </div>
      <div className="cp-flex cp-file-actions">
        {showFiles && <ConnectionFiles imported={imported} />}
        <button className="cp-btn primary" onClick={() => edit()}>
          <Plus />
          Add AgentOS
        </button>
      </div>
    </div>
  )
}
