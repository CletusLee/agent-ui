'use client'
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent
} from 'react'
import { useSearchParams } from 'next/navigation'
import { ArrowUpRight, Search, X } from 'lucide-react'
import { getSessionRunAPI, getTraceDetailsAPI } from '@/api/os'
import { useStore } from '@/store'
import { useNavigate } from '@/control/useNavigate'
import { componentSource, workspaceAccess, workspaceName, type WorkspaceView } from '@/control/workspaceRoutes'
import { useCapabilities } from '@/hooks/useCapabilities'
import { useViews } from '@/views/SavedViews'
import { Dialog } from '@/components/control/Controls'
import {
  destination,
  exactReady,
  keyOf,
  kinds,
  labels,
  matches,
  sourcesFor,
  verified,
  workspaceItems,
  type Destination,
  type Kind,
  type SearchItem,
  type Source,
  type Status
} from './directory'
import { useDirectory, useSearchDatabase } from './useSearchIndex'
import styles from './search.module.css'

const statusNames = {
  loading: 'Loading',
  idle: 'Not loaded',
  restricted: 'Restricted',
  error: 'Unavailable'
}

function searchable(type: Kind, caps: ReturnType<typeof useCapabilities>) {
  switch (type) {
    case 'agent':
    case 'team':
    case 'workflow':
      return caps.allowed(componentSource[type])
    case 'tool':
      return caps.allowed('agentDetail') || caps.allowed('teamDetail')
    case 'skill':
      return caps.allowed('catalog')
    case 'model':
      return caps.allowed('models')
    case 'session':
      return caps.allowed('sessions') && caps.status('sessions') !== 'notConfigured'
    case 'run':
      return caps.allowed('runDetail') && caps.status('runDetail') !== 'notConfigured'
    case 'trace':
      return caps.allowed('traceDetail') && caps.allowed('traces')
  }
}

function Coverage({
  sources
}: {
  sources: Partial<Record<keyof typeof labels, Source>>
}) {
  const groups = new Map<Status, string[]>()
  const caps = useCapabilities()
  for (const type of kinds) {
    if (!searchable(type, caps)) continue
    const status = sources[type]?.status ?? 'idle'
    if (status !== 'ready')
      groups.set(status, [...(groups.get(status) || []), labels[type]])
  }
  return (
    <div className={styles.coverage}>
      {[...groups.entries()].map(
        ([state, types]) =>
          state !== 'ready' && (
            <p key={state}>
              {statusNames[state]} · {types.join(', ')}
            </p>
          )
      )}
    </div>
  )
}

function details(item: Destination) {
  if (item.type === 'workspace') return 'Workspace'
  if (item.type === 'view')
    return (item.pinned ? 'Pinned view' : 'Saved view') + ' · ' + item.db
  return [
    labels[item.type],
    item.db,
    item.name && item.name !== item.id ? item.id : null,
    item.componentType,
    item.component,
    item.session,
    item.run
  ]
    .filter(Boolean)
    .join(' · ')
}

function failure(error: unknown) {
  const message = error instanceof Error ? error.message : ''
  if (/403/.test(message)) return '403 · Access restricted in this scope.'
  if (/404|not found/i.test(message)) return '404 · Not found in this scope.'
  if (/timed out|timeout/i.test(message))
    return 'Request timed out. Check the scope and retry.'
  return 'Unable to verify this record. Check the connection and retry.'
}

function SearchPanel({ close }: { close: () => void }) {
  const caps = useCapabilities()
  const owner = useStore((s) => s.scope)
  const profile = useStore((s) =>
    s.isEndpointActive
      ? s.connections.find((c) => c.id === s.activeId)
      : undefined
  )
  const config = profile?.checks.config?.config
  const databases = config?.session_db_ids ?? []
  const { data, visit } = useDirectory()
  const { views, apply } = useViews()
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [exact, setExact] = useState<SearchItem>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const controller = useRef<AbortController | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const scope = useRef<HTMLFormElement>(null)
  const results = useRef<HTMLDivElement>(null)
  const sources =
    profile && config ? sourcesFor(data, config, profile.token) : {}
  const items: Destination[] = workspaceItems.flatMap((item) => {
    const view = item.id as WorkspaceView
    if (!workspaceAccess(view, caps).visible) return []
    return [{ ...item, name: workspaceName(view, caps) || item.name }]
  })
  if (profile && config) {
    items.push(
      ...views.map((v) => ({
        type: 'view' as const,
        id: v.id,
        name: v.name,
        pinned: v.pinned,
        db: v.dbId
      }))
    )
    for (const type of kinds) {
      if (searchable(type, caps)) {
        items.push(...(sources[type]?.items ?? []).filter((item) =>
          !item.componentType || caps.allowed(componentSource[item.componentType])
        ))
      }
    }
  }
  const list = matches(query, items, data.recent)
  const selected = active < list.length ? active : 0
  const term = query.trim()
  const mode = exact?.type
  useLayoutEffect(() => {
    if (!mode) input.current?.focus()
    else scope.current?.querySelector('select')?.focus()
  }, [mode])
  useLayoutEffect(() => () => controller.current?.abort(), [])
  useEffect(() => {
    results.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest' })
  }, [selected, query])
  function reset(next?: SearchItem) {
    controller.current?.abort()
    setBusy(false)
    setError('')
    setExact(next)
  }
  function type(text: string) {
    setQuery(text)
    setActive(0)
    setError('')
  }

  async function open(item: Destination) {
    if (owner.signal.aborted) return
    if (item.type === 'view') {
      close()
      apply(item.id)
      return
    }
    const params = destination(item)
    if (!params) {
      setError('Incomplete identity. Choose a record with a confirmed scope.')
      return
    }
    if (item.type === 'run' || item.type === 'trace') {
      params.set('exact_record', '1')
    }
    close()
    if (await navigate(params)) visit(item)
  }

  async function verify(item: SearchItem) {
    if (
      !profile ||
      busy ||
      owner.signal.aborted ||
      !exactReady(item, databases)
    )
      return
    if (!searchable(item.type, caps) || (item.componentType && !caps.allowed(componentSource[item.componentType]))) {
      setError('This lookup is unavailable. Check System → Capabilities.')
      return
    }
    if (
      profile.token &&
      Object.values(item).some(
        (v) => typeof v === 'string' && v.includes(profile.token)
      )
    ) {
      setError('Remove credentials from the lookup fields.')
      return
    }
    const request = new AbortController()
    controller.current?.abort()
    controller.current = request
    setBusy(true)
    setError('')
    const { baseUrl, token } = profile
    try {
      const raw =
        item.type === 'run'
          ? await getSessionRunAPI(
              baseUrl,
              item.componentType!,
              item.session!,
              item.id,
              item.db,
              token,
              request.signal
            )
          : await getTraceDetailsAPI(
              baseUrl,
              item.id,
              item.db,
              item.run,
              token,
              request.signal
            )
      if (request.signal.aborted || owner.signal.aborted) return
      if (!verified(item, raw)) {
        setError('Record identity does not match the selected scope.')
        return
      }
      await open(item)
    } catch (reason) {
      if (!request.signal.aborted && !owner.signal.aborted)
        setError(failure(reason))
    } finally {
      if (!request.signal.aborted && !owner.signal.aborted) setBusy(false)
    }
  }

  function choose(item: Destination) {
    if (item.type === 'run' || item.type === 'trace') {
      reset(item)
      if (exactReady(item, databases)) void verify(item)
    } else void open(item)
  }
  function onKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape') {
      event.preventDefault()
      close()
      return
    }
    if (!list.length) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setActive(
        (selected + (event.key === 'ArrowDown' ? 1 : -1) + list.length) %
          list.length
      )
    } else if (event.key === 'Enter') {
      event.preventDefault()
      choose(list[selected].item)
    }
  }
  const update = (changes: Partial<SearchItem>) =>
    reset({ ...exact!, ...changes })
  const choices = exact?.componentType
    ? (config?.[
        exact.componentType === 'workflow'
          ? 'workflows'
          : exact.componentType === 'team'
            ? 'teams'
            : 'agents'
      ] ?? [])
    : []
  return (
    <Dialog title="Global Search" close={close}>
      <div className={styles.panel}>
        <p className={styles.scope}>
          {profile
            ? profile.name +
              ' · ' +
              profile.environment +
              (data.db ? ' / ' + data.db : '')
            : 'Offline · Local navigation only'}
        </p>
        {!exact ? (
          <>
            <div className={styles.input}>
              <Search aria-hidden />
              <input
                ref={input}
                data-start
                role="combobox"
                aria-label="Search by name or ID"
                placeholder="Search by name or ID"
                autoComplete="off"
                spellCheck={false}
                aria-expanded="true"
                aria-controls="global-search-results"
                aria-activedescendant={
                  list.length ? 'global-result-' + selected : undefined
                }
                value={query}
                onChange={(e) => type(e.target.value)}
                onKeyDown={onKey}
              />
              {query && (
                <button
                  className="cp-icon"
                  aria-label="Clear search"
                  onClick={() => {
                    type('')
                    input.current?.focus()
                  }}
                >
                  <X />
                </button>
              )}
            </div>
            <div className={styles.info}>
              <span role="status">{list.length} results</span>
              <small>↑ ↓ Select · Enter Open · Esc Close</small>
            </div>
            {profile && term && (
              <div className={styles.actions}>
                {searchable('run', caps) && <button
                  className="cp-btn"
                  onClick={() => reset({ type: 'run', id: term })}
                >
                  Find Run ID
                </button>}
                {searchable('trace', caps) && <button
                  className="cp-btn"
                  onClick={() => reset({ type: 'trace', id: term })}
                >
                  Find Trace ID
                </button>}
              </div>
            )}
            {!list.length && (
              <p className={styles.empty}>No matches in this scope</p>
            )}
            <div
              ref={results}
              className={styles.list}
              role="listbox"
              aria-label="Search results"
              id="global-search-results"
            >
              {list.map(({ item, group }, index) => (
                <div key={keyOf(item)} role="presentation">
                  {group !== list[index - 1]?.group && (
                    <div className={styles.group} aria-hidden>
                      {group}
                    </div>
                  )}
                  <button
                    type="button"
                    role="option"
                    id={'global-result-' + index}
                    aria-selected={selected === index}
                    tabIndex={-1}
                    onClick={() => choose(item)}
                  >
                    <span>
                      <strong>{item.name || item.id}</strong>
                      <small>{details(item)}</small>
                    </span>
                    <ArrowUpRight aria-hidden />
                  </button>
                </div>
              ))}
            </div>
            {profile && <Coverage sources={sources} />}
          </>
        ) : (
          <form
            ref={scope}
            className={styles.form}
            onSubmit={(e) => {
              e.preventDefault()
              void verify(exact)
            }}
          >
            <h3>
              Find {exact.type === 'run' ? 'Run' : 'Trace'} ID · {exact.id}
            </h3>
            <label>
              Database
              <select
                aria-label="Search database"
                value={exact.db || ''}
                onChange={(e) => update({ db: e.target.value })}
              >
                <option value="">Choose DB</option>
                {databases.map((db) => (
                  <option key={db}>{db}</option>
                ))}
              </select>
            </label>
            {!databases.length && (
              <p>No confirmed databases in this connection.</p>
            )}
            {exact.type === 'run' ? (
              <>
                <label>
                  Component type
                  <select
                    aria-label="Component type"
                    value={exact.componentType || ''}
                    onChange={(e) =>
                      update({
                        componentType: e.target
                          .value as SearchItem['componentType'],
                        component: undefined
                      })
                    }
                  >
                    <option value="">Choose type</option>
                    {caps.allowed('workflows') && <option value="workflow">Workflow</option>}
                    {caps.allowed('agents') && <option value="agent">Agent</option>}
                    {caps.allowed('teams') && <option value="team">Team</option>}
                  </select>
                </label>
                <label>
                  Component ID
                  <input
                    aria-label="Component ID"
                    autoComplete="off"
                    list="search-component-options"
                    value={exact.component || ''}
                    onChange={(e) =>
                      update({ component: e.target.value.trim() })
                    }
                  />
                </label>
                <datalist id="search-component-options">
                  {choices.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </datalist>
                <label>
                  Session ID
                  <input
                    aria-label="Session ID"
                    autoComplete="off"
                    value={exact.session || ''}
                    onChange={(e) => update({ session: e.target.value.trim() })}
                  />
                </label>
                <small>
                  For a workflow parent run, choose Workflow even when the
                  session uses agent or team storage.
                </small>
              </>
            ) : (
              <label>
                Related Run ID (optional)
                <input
                  aria-label="Related Run ID"
                  autoComplete="off"
                  value={exact.run || ''}
                  onChange={(e) =>
                    update({ run: e.target.value.trim() || undefined })
                  }
                />
              </label>
            )}
            {busy && <p role="status">Verifying identity…</p>}
            <div className={styles.actions}>
              <button
                className="cp-btn primary"
                type="submit"
                disabled={busy || !exactReady(exact, databases)}
              >
                Verify &amp; open
              </button>
              <button className="cp-btn" type="button" onClick={() => reset()}>
                Back to search
              </button>
            </div>
          </form>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </Dialog>
  )
}

export default function GlobalSearch() {
  const owner = useStore((s) => s.scope)
  const params = useSearchParams()
  const overview = params.get('overview_db')
  const hasDatabase = [
    'overview',
    'chat',
    'workflows',
    'data',
    'runs',
    'observability'
  ].includes(params.get('view') || 'overview')
  const db =
    overview === 'default'
      ? null
      : overview || params.get('db_id') || (hasDatabase ? null : undefined)
  useSearchDatabase(db)
  const [opened, setOpened] = useState<AbortController>()
  const open = opened === owner
  const workspace = params.get('view')
  useLayoutEffect(() => {
    const close = () => setOpened(undefined)
    close()
    window.addEventListener('popstate', close)
    return () => window.removeEventListener('popstate', close)
  }, [owner, workspace, db])
  useEffect(() => {
    function shortcut(event: globalThis.KeyboardEvent) {
      if (
        open ||
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.repeat ||
        event.shiftKey ||
        event.altKey ||
        !(event.ctrlKey || event.metaKey) ||
        event.key.toLowerCase() !== 'k' ||
        document.querySelector(
          'dialog[open],[role="dialog"][aria-modal="true"]'
        )
      )
        return
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.closest(
            'input,textarea,select,[role="textbox"],[role="combobox"]'
          ))
      )
        return
      event.preventDefault()
      setOpened(owner)
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [open, owner])
  return (
    <>
      <button
        className={styles.trigger}
        type="button"
        aria-label="Search"
        aria-keyshortcuts="Control+k Meta+k"
        aria-haspopup="dialog"
        title="Search (Ctrl + K / ⌘ K)"
        onClick={() => setOpened(owner)}
      >
        <Search size={16} />
        <span>Search</span>
        <kbd>Ctrl K</kbd>
      </button>
      {open && <SearchPanel key={db} close={() => setOpened(undefined)} />}
    </>
  )
}
