'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode
} from 'react'
import {
  ChevronDown,
  ChevronsUpDown,
  Network,
  Plus,
  Search,
  Server,
  Star
} from 'lucide-react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import {
  commitConnections,
  cleanWorkspaceRoute,
  previousResource,
  hydrateConnections,
  useStore
} from '@/store'
import {
  CheckRunner,
  discardChecks,
  rejectSavedToken,
  withChecks
} from '@/control/checks'
import {
  connectionStatus,
  newId,
  settlePending,
  type Connection,
  type Environment
} from '@/control/connections'
import {
  loadFleetPrefs,
  MAX_PINNED,
  prunePrefsIds,
  recordRecentId,
  saveFleetPrefs,
  togglePinnedId,
  type FleetUserPrefs
} from '@/control/fleetPrefs'
import {
  hydrateProviderStore,
  purgeConnectionProviderData
} from '@/providers/store'
import { Dialog, EnvironmentBadge, Status } from './Controls'
import Editor from './Editor'
import { useManaged } from '@/components/managed/ManagedContext'

const PREFS_EVENT = 'cp-fleet-prefs-changed'

function scopeFor(mode: 'direct' | 'managed', userId?: string | null): 'direct' | `managed:${string}` {
  return mode === 'managed' && userId ? `managed:${userId}` : 'direct'
}

function notifyPrefsChanged() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(PREFS_EVENT))
  }
}

type Action = 'switch' | 'remove' | 'clear' | 'all'
type Decision = {
  title: string
  row?: Connection
  action: Action
  proceed: () => void
}
type Management = {
  active?: Connection
  edit: (row?: Connection, tokenOnly?: boolean) => void
  choose: (row: Connection) => void
  dispose: (action: Exclude<Action, 'switch'>, row?: Connection) => void
}
const Context = createContext<Management | null>(null)
export const useConnections = () => useContext(Context)!

export function impact() {
  return {
    draft: Boolean(document.querySelector('[data-unsent="true"]')),
    streaming:
      useStore.getState().isStreaming ||
      Boolean(document.querySelector('[data-receiving="true"]'))
  }
}

function Confirmation({
  decision,
  close
}: {
  decision: Decision
  close: () => void
}) {
  const { row, title, proceed, action } = decision
  const leaving =
    action === 'all' ||
    action === 'switch' ||
    row?.id === useStore.getState().activeId
  const { draft, streaming } = impact()
  return (
    <Dialog title={title} close={close}>
      <div className="cp-body">
        {row && (
          <div>
            <div className="cp-flex">
              <strong>{row.name}</strong>
              <EnvironmentBadge env={row.environment} />
            </div>
            <code>{row.baseUrl}</code>
          </div>
        )}
        {row?.environment === 'PROD' && (
          <p className="cp-warning">Production environment</p>
        )}
        {action === 'all' && (
          <p>
            Remove all tokens from this tab. Saved names and URLs will remain.
          </p>
        )}
        {action === 'remove' && (
          <p>Remove this saved connection and its token from this browser?</p>
        )}
        {action === 'clear' && (
          <p>Remove this token from memory and keep the connection settings?</p>
        )}
        {leaving && (
          <p>
            Workspace selections will reset.{' '}
            {draft && 'Unsent drafts and attachments will be discarded. '}
            {streaming &&
              'This tab will stop receiving events. The remote run will not be cancelled.'}
          </p>
        )}
      </div>
      <div className="cp-footer">
        <button className="cp-btn" data-start onClick={close}>
          Cancel
        </button>
        <button
          className={'cp-btn ' + (action === 'switch' ? 'primary' : 'danger')}
          onClick={() => {
            close()
            proceed()
          }}
        >
          {action === 'switch' ? 'Confirm switch' : title}
        </button>
      </div>
    </Dialog>
  )
}

function useRouteGuard() {
  const { mode } = useManaged()
  const params = useSearchParams()
  const scope = useStore((s) => s.cursorScope)
  const fence = useStore((s) => s.routeFence)
  const blocked = useStore((s) => s.blockedView)
  useEffect(() => {
    if (mode !== 'managed') hydrateConnections()
    hydrateProviderStore()
    const onHistory = (event: PopStateEvent) => {
      const state = useStore.getState()
      const params = new URLSearchParams(location.search)
      if (
        event.state?.agentScope !== state.cursorScope &&
        !params.has('shared_view') &&
        [...params.keys()].some((k) => k !== 'view' && k !== 'control_tab')
      ) {
        // Next must only restore the sanitized URL, never the old resource tree.
        event.stopImmediatePropagation()
        // replaceState can synchronously render the new route inside popstate.
        useStore.setState({ routeFence: 'pending' })
        const routeFence = cleanWorkspaceRoute()
        useStore.setState({
          routeFence,
          blockedView: new URLSearchParams(routeFence).get('view')
        })
      } else {
        useStore.setState({ blockedView: null })
      }
    }
    window.addEventListener('popstate', onHistory, true)
    return () => window.removeEventListener('popstate', onHistory, true)
  }, [mode])
  useEffect(() => {
    if (params.toString() !== new URLSearchParams(location.search).toString())
      return
    if (fence !== null && params.toString() !== fence) return
    if (previousResource(scope)) return
    history.replaceState({ ...history.state, agentScope: scope }, '')
    if (fence !== null) useStore.setState({ routeFence: null })
    if (blocked && params.get('view') !== blocked)
      useStore.setState({ blockedView: null })
  }, [scope, params, fence, blocked])
}

export default function ConnectionManager({
  children
}: {
  children: ReactNode
}) {
  useRouteGuard()
  const { mode, session } = useManaged()
  const prefsScope = scopeFor(mode, session?.user?.id)
  const recordRecent = useCallback(
    (id: string) => {
      if (!id) return
      const current = loadFleetPrefs(prefsScope)
      saveFleetPrefs(prefsScope, {
        ...current,
        recentIds: recordRecentId(current.recentIds, id)
      })
      notifyPrefsChanged()
    },
    [prefsScope]
  )
  const active = useStore((s) =>
    s.connections.find((row) => row.id === s.activeId)
  )
  const [editor, setEditor] = useState<{
    row?: Connection
    tokenOnly: boolean
  }>()
  const [decision, setDecision] = useState<Decision>()
  const [pending, setPending] = useState<{
    row: Connection
    runner: CheckRunner
    error?: string
  }>()
  const edit: Management['edit'] = (row, tokenOnly = false) =>
    setEditor({ row, tokenOnly: !!row && tokenOnly })

  function confirm(row: Connection, proceed: () => void, force = false) {
    const { draft, streaming } = impact()
    if (force || row.environment === 'PROD' || draft || streaming) {
      setDecision({ title: 'Switch AgentOS?', action: 'switch', row, proceed })
    } else proceed()
  }

  function save(row: Connection, activate: boolean, bookmark = false) {
    const { connections, activeId } = useStore.getState()
    const existing = connections.find((c) => c.id === row.id)
    discardChecks(row.id)
    // A changed origin or base path must not inherit the old endpoint's views,
    // even if a separate browser storage write to remove them fails.
    const saved =
      existing && existing.baseUrl !== row.baseUrl
        ? { ...row, id: newId() }
        : row
    const rows = existing
      ? connections.map((c) => (c.id === row.id ? settlePending(saved) : c))
      : [...connections, saved]
    const nextActive = activate || activeId === row.id ? saved.id : activeId
    commitConnections(rows, nextActive, saved.id, bookmark)
    if (activate) recordRecent(saved.id)
    setEditor(undefined)
  }

  function choose(row: Connection) {
    if (!row.token && (!row.anonymous || connectionStatus(row, false) === 'Token required')) return edit(row, true)
    if (active?.id === row.id && row.checks.config?.ok) {
      recordRecent(row.id)
      return useStore.setState({ blockedView: null })
    }
    confirm(row, async () => {
      const runner = new CheckRunner()
      const { scope, connections } = useStore.getState()
      if (
        !connections.some(
          (c) =>
            c.id === row.id &&
            c.revision === row.revision &&
            c.baseUrl === row.baseUrl
        )
      )
        return
      setPending({ row, runner })
      const checks = await runner.run(row, (source, check) => {
        if (scope.signal.aborted) return
        const rejected = rejectSavedToken(row, source, check)
        if (!rejected) return
        // A delayed health or info check must not keep a rejected token alive.
        runner.dispose()
        setPending({
          row: rejected,
          runner,
          error: connectionStatus(rejected, false)
        })
      })
      if (!checks.config) return
      const state = useStore.getState()
      const current = state.connections.find((c) => c.id === row.id)
      if (scope.signal.aborted || current?.revision !== row.revision) {
        setPending(undefined)
        return
      }
      const tested = withChecks(current, checks)
      if (!checks.config.ok) {
        discardChecks(row.id)
        commitConnections(
          state.connections.map((c) => (c.id === row.id ? tested : c)),
          state.activeId,
          row.id
        )
        setPending({
          row: tested,
          runner,
          error: connectionStatus(tested, false)
        })
        return
      }
      setPending(undefined)
      save(tested, true)
    })
  }

  const dispose: Management['dispose'] = (action, row) => {
    const title = {
      remove: 'Remove connection',
      clear: 'Clear token',
      all: 'Clear all tokens'
    }[action]
    setDecision({
      title,
      action,
      row,
      proceed() {
        const { connections, activeId, selectedId } = useStore.getState()
        const rows = connections.flatMap((c) => {
          if (action !== 'all' && c.id !== row?.id) return [c]
          discardChecks(c.id)
          if (action === 'remove') purgeConnectionProviderData(c.id)
          return action === 'remove'
            ? []
            : [{ ...c, token: '', revision: c.revision + 1, checks: {} }]
        })
        commitConnections(
          rows,
          rows.some((c) => c.id === activeId) ? activeId : null,
          rows.some((c) => c.id === selectedId)
            ? selectedId
            : (rows[0]?.id ?? null)
        )
      }
    })
  }
  const dismiss = () => {
    pending?.runner.dispose()
    setPending(undefined)
  }
  return (
    <Context.Provider value={{ active, edit, choose, dispose }}>
      {children}
      {editor && (
        <Editor
          {...editor}
          confirm={confirm}
          save={save}
          close={() => setEditor(undefined)}
        />
      )}
      {decision && (
        <Confirmation
          decision={decision}
          close={() => setDecision(undefined)}
        />
      )}
      {pending && (
        <Dialog
          title={pending.error ? 'Connection failed' : 'Checking connection'}
          close={dismiss}
        >
          <div className="cp-body">
            <strong>{pending.row.name}</strong>
            <code>{pending.row.baseUrl}</code>
            {pending.error && (
              <p role="alert">
                {pending.error}. The workspace was not switched.
              </p>
            )}
          </div>
          <div className="cp-footer">
            <button className="cp-btn" onClick={dismiss}>
              {pending.error ? 'Close' : 'Cancel'}
            </button>
            {pending.error && (
              <button
                className="cp-btn primary"
                onClick={() => {
                  dismiss()
                  edit(pending.row)
                }}
              >
                Edit connection
              </button>
            )}
          </div>
        </Dialog>
      )}
    </Context.Provider>
  )
}

export function Switcher({
  sidebar = false,
  onManage
}: {
  sidebar?: boolean
  onManage?: () => void
}) {
  const { mode, session } = useManaged()
  const { active, edit, choose } = useConnections()
  const connections = useStore((s) => s.connections)
  const [anchor, setAnchor] = useState<HTMLButtonElement>()
  const [query, setQuery] = useState('')
  const [envFilter, setEnvFilter] = useState<'ALL' | Environment>('ALL')
  const [pinNotice, setPinNotice] = useState<string | null>(null)
  const prefsScope = scopeFor(mode, session?.user?.id)
  const [prefs, setPrefs] = useState<FleetUserPrefs>(() =>
    loadFleetPrefs(prefsScope)
  )

  useEffect(() => {
    const sync = () => setPrefs(loadFleetPrefs(prefsScope))
    sync()
    window.addEventListener(PREFS_EVENT, sync)
    return () => window.removeEventListener(PREFS_EVENT, sync)
  }, [prefsScope])

  const envPills: readonly ('ALL' | Environment)[] =
    mode === 'managed'
      ? (['ALL', 'PROD', 'UAT', 'DEV'] as const)
      : (['ALL', 'PROD', 'UAT', 'DEV', 'LOCAL'] as const)

  const close = (restoreFocus = true) => {
    const prev = anchor
    setAnchor(undefined)
    setQuery('')
    setEnvFilter('ALL')
    setPinNotice(null)
    if (restoreFocus && prev) {
      requestAnimationFrame(() => prev.focus())
    }
  }

  const togglePin = (row: Connection) => {
    const validIds = new Set(connections.map((c) => c.id))
    const pruned = prunePrefsIds(prefs, validIds)
    const result = togglePinnedId(pruned.pinnedIds, row.id)
    if (result.limitReached) {
      setPinNotice(`Up to ${MAX_PINNED} pinned connections`)
      return
    }
    setPinNotice(null)
    const next: FleetUserPrefs = { ...pruned, pinnedIds: result.pinnedIds }
    setPrefs(next)
    saveFleetPrefs(prefsScope, next)
    notifyPrefsChanged()
  }

  const { pinnedRows, recentRows, otherRows, totalMatched } = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = connections.filter((row) => {
      if (envFilter !== 'ALL' && row.environment !== envFilter) return false
      if (!q) return true
      return (row.name + ' ' + row.environment + ' ' + row.baseUrl)
        .toLowerCase()
        .includes(q)
    })
    const byId = new Map(filtered.map((row) => [row.id, row]))
    const pinnedSet = new Set<string>()
    const pinned: Connection[] = []
    for (const id of prefs.pinnedIds) {
      const match = byId.get(id)
      if (match) {
        pinned.push(match)
        pinnedSet.add(id)
      }
    }
    const recentSet = new Set<string>()
    const recent: Connection[] = []
    for (const id of prefs.recentIds) {
      if (pinnedSet.has(id)) continue
      const match = byId.get(id)
      if (match) {
        recent.push(match)
        recentSet.add(id)
      }
    }
    const others = filtered.filter(
      (row) => !pinnedSet.has(row.id) && !recentSet.has(row.id)
    )
    return {
      pinnedRows: pinned,
      recentRows: recent,
      otherRows: others,
      totalMatched: filtered.length
    }
  }, [connections, query, envFilter, prefs.pinnedIds, prefs.recentIds])

  const pinnedIdSet = useMemo(() => new Set(prefs.pinnedIds), [prefs.pinnedIds])

  const renderItem = (row: Connection) => {
    const isPinned = pinnedIdSet.has(row.id)
    const isActive = active?.id === row.id
    return (
      <div key={row.id} className="cp-switcher-item">
        <button
          type="button"
          className="cp-switcher-choice"
          aria-current={isActive ? 'true' : undefined}
          onClick={() => {
            close(false)
            choose(row)
          }}
        >
          <span className="min-w-0 flex-1">
            <span className="cp-switcher-title">
              <strong className="truncate" title={row.name}>
                {row.name}
              </strong>
              <EnvironmentBadge env={row.environment} />
            </span>
            <code
              className="block truncate"
              title={row.managed ? 'Managed proxy (Vault)' : row.baseUrl}
            >
              {row.managed ? 'Managed proxy (Vault)' : row.baseUrl}
            </code>
          </span>
          <Status row={row} active={isActive} />
        </button>
        <button
          type="button"
          className={'cp-pin-btn' + (isPinned ? ' pinned' : '')}
          aria-label={(isPinned ? 'Unpin ' : 'Pin ') + row.name}
          aria-pressed={isPinned}
          title={isPinned ? 'Unpin' : `Pin (max ${MAX_PINNED})`}
          onClick={() => togglePin(row)}
        >
          <Star size={13} fill={isPinned ? 'currentColor' : 'none'} />
        </button>
      </div>
    )
  }

  return (
    <div className={sidebar ? 'cp-side' : 'cp-switch'}>
      {sidebar && (
        <div className="mb-2 text-xs font-medium uppercase text-white">
          AgentOS
        </div>
      )}
      <button
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        className="cp-selector"
        onClick={(e) => {
          setPrefs(loadFleetPrefs(prefsScope))
          setAnchor(e.currentTarget)
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setPrefs(loadFleetPrefs(prefsScope))
            setAnchor(e.currentTarget)
          }
        }}
      >
        {sidebar ? (
          <span
            className={'cp-dot ' + (active?.checks.config?.ok ? 'good' : '')}
          />
        ) : (
          <Server size={14} />
        )}
        <span className="min-w-0 flex-1 truncate text-left">
          {active?.name || 'Select AgentOS'}
          {sidebar && active && (
            <code className="block truncate text-[10px]">
              {active.managed ? `Managed · ${active.environment}` : active.baseUrl}
            </code>
          )}
        </span>
        {!sidebar && active && <EnvironmentBadge env={active.environment} />}
        {sidebar ? <ChevronsUpDown size={14} /> : <ChevronDown size={14} />}
      </button>
      {anchor && (
        <Dialog title="Select AgentOS" anchor={anchor} close={() => close(true)}>
          <div className="cp-menu cp-switcher-menu">
            <div className="cp-switcher-header">
              <div className="cp-switcher-search">
                <Search size={14} />
                <input
                  type="search"
                  data-start
                  aria-label="Search AgentOS"
                  placeholder="Search AgentOS…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Home' || e.key === 'End') {
                      e.stopPropagation()
                    }
                  }}
                />
              </div>
              <div className="cp-pill-row" role="group" aria-label="Filter by environment">
                {envPills.map((pill) => (
                  <button
                    key={pill}
                    type="button"
                    className={'cp-pill' + (envFilter === pill ? ' active' : '')}
                    aria-pressed={envFilter === pill}
                    onClick={() => setEnvFilter(pill)}
                  >
                    {pill}
                  </button>
                ))}
              </div>
              {pinNotice && (
                <div className="cp-pin-notice" role="status">
                  {pinNotice}
                </div>
              )}
            </div>
            <div className="cp-switcher-list">
              {totalMatched === 0 ? (
                <div className="cp-switcher-empty">
                  {connections.length === 0
                    ? 'No saved AgentOS connections.'
                    : 'No matching AgentOS.'}
                </div>
              ) : (
                <>
                  {pinnedRows.length > 0 && (
                    <div className="cp-switcher-section">
                      <div className="cp-switcher-label">Pinned</div>
                      {pinnedRows.map(renderItem)}
                    </div>
                  )}
                  {recentRows.length > 0 && (
                    <div className="cp-switcher-section">
                      <div className="cp-switcher-label">Recent</div>
                      {recentRows.map(renderItem)}
                    </div>
                  )}
                  {otherRows.length > 0 && (
                    <div className="cp-switcher-section">
                      <div className="cp-switcher-label">All connections</div>
                      {otherRows.map(renderItem)}
                    </div>
                  )}
                </>
              )}
            </div>
            <div className="cp-switcher-footer">
              {mode !== 'managed' && (
                <button
                  type="button"
                  onClick={() => {
                    close(false)
                    edit()
                  }}
                >
                  <Plus />
                  Add AgentOS
                </button>
              )}
              <Link
                href="/?view=control"
                onClick={() => {
                  close(false)
                  onManage?.()
                }}
              >
                <Network />
                {mode === 'managed' ? 'AgentOS Management' : 'Manage connections'}
              </Link>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  )
}

export function ConnectPrompt() {
  const { active, edit, choose } = useConnections()
  const count = useStore((s) => s.connections.length)
  return (
    <section className="cp cp-panel cp-empty">
      <Server size={30} />
      <h2>
        {active ? active.name : count ? 'Select AgentOS' : 'Connect to AgentOS'}
      </h2>
      {active && <code>{active.baseUrl}</code>}
      <p>
        {active ? connectionStatus(active, true) + ' · ' : ''}Choose a
        connection to open this workspace. Tokens clear on reload.
      </p>
      <div className="cp-flex">
        <button
          className="cp-btn primary"
          onClick={() => (active ? choose(active) : edit())}
        >
          {active ? (active.token ? 'Reconnect' : 'Add token') : 'Add AgentOS'}
        </button>
        <Link href="/?view=control" className="cp-btn">
          Manage connections
        </Link>
      </div>
    </section>
  )
}

export function HistoryPrompt() {
  const { active } = useConnections()
  return (
    <main className="cp cp-page">
      <section className="cp-panel cp-empty">
        <Network />
        <h2>Choose where to continue</h2>
        <p>
          This history entry belongs to a previous connection. Its resource
          selections were cleared.
        </p>
        <code>{active?.baseUrl}</code>
        <button
          className="cp-btn primary"
          onClick={() => useStore.setState({ blockedView: null })}
        >
          Open workspace on {active?.name}
        </button>
        <Link className="cp-link" href="/?view=control">
          Manage connections
        </Link>
      </section>
    </main>
  )
}
