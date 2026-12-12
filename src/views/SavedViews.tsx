'use client'
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { useSearchParams } from 'next/navigation'
import { Bookmark, BookMarked, Pin } from 'lucide-react'
import { Dialog, EnvironmentBadge } from '@/components/control/Controls'
import { ConnectPrompt } from '@/components/control/ConnectionManager'
import { useStore } from '@/store'
import { getAgentOSConfigSummaryAPI } from '@/api/os'
import { newId, type Connection } from '@/control/connections'
import { useNavigate } from '@/control/useNavigate'
import { componentSource, savedViewIssue } from '@/control/workspaceRoutes'
import { useCapabilities } from '@/hooks/useCapabilities'
import {
  components,
  conditionsFrom,
  describe,
  destination,
  duplicate,
  share,
  sharedParams,
  targetProblem,
  types,
  validName,
  type Conditions,
  type DateMode,
  type SavedView
} from './conditions'
import { useLocalViews } from './useLocalViews'

type ViewListItem = Pick<SavedView, 'id' | 'name' | 'pinned'> & { dbId: string }
type Controls = {
  views: ViewListItem[]
  apply: (id: string) => void
  receive: (filters: Conditions) => void
  manage: () => void
  save: () => void
}
const Context = createContext<Controls | null>(null)
export const useViews = () => useContext(Context)!
const titles = {
  list: 'My views',
  save: 'Save view',
  rename: 'Rename view',
  update: 'Update filters',
  delete: 'Delete view',
  share: 'Share view',
  checking: 'Opening view',
  error: 'View unavailable'
}
type Panel = keyof typeof titles

function useActive() {
  return useStore((s) => s.connections.find((c) => c.id === s.activeId))
}
function Target({ row }: { row: Connection }) {
  return (
    <div className="cp-flex flex-wrap">
      <strong>{row.name}</strong>
      <EnvironmentBadge env={row.environment} />
    </div>
  )
}
function Filters({ filters }: { filters: Conditions }) {
  return (
    <div className="cp-target">
      <strong>DB · {filters.db_id}</strong>
      <p>{describe(filters)}</p>
      {filters.view === 'runs' && (
        <p>
          Choose a session when opening. Run filters apply only within that
          session.
        </p>
      )}
    </div>
  )
}

export function SaveViewButton() {
  const { save } = useViews()
  return (
    <button
      type="button"
      className="cp-btn"
      aria-label="Save view"
      onClick={save}
    >
      <Bookmark className="size-4" />
      Save view
    </button>
  )
}
export function MyViews() {
  const { manage } = useViews()
  return (
    <button
      type="button"
      className="inline-flex h-[34px] min-w-[34px] shrink-0 items-center justify-center gap-1.5 rounded-md border border-input px-2 text-xs font-medium text-primary hover:bg-primaryAccent focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
      aria-label="My views"
      title="My views"
      onClick={manage}
    >
      <BookMarked className="size-4" />
      <span className="hidden min-[1051px]:inline">My views</span>
    </button>
  )
}

export function ViewsProvider({ children }: { children: ReactNode }) {
  const caps = useCapabilities()
  const row = useActive()
  const scope = useStore((s) => s.scope)
  const { items, warning, write } = useLocalViews()
  const [panel, setPanel] = useState<Panel>()
  const [chosen, setChosen] = useState<string>()
  const [error, setError] = useState('')
  const [name, setName] = useState('')
  const [mode, setMode] = useState<DateMode>('fixed')
  const [copied, setCopied] = useState(false)
  const [opened, setOpened] = useState(new Date())
  const [database, setDatabase] = useState('')
  const pending = useRef<AbortController | null>(null)
  const query = useSearchParams()
  const route = query.toString()
  const navigate = useNavigate()
  const profiles = useStore((s) => s.connections)
  const current = useMemo(
    () =>
      items
        .filter((v) => v.connectionId === row?.id)
        .sort(
          (a, b) =>
            Number(b.pinned) - Number(a.pinned) || a.name.localeCompare(b.name)
        ),
    [row?.id, items]
  )
  const views = useMemo(
    () =>
      current.filter((v) => !savedViewIssue(v.conditions, caps)).map(({ id, name, pinned, conditions }) => ({
        id,
        name,
        pinned,
        dbId: conditions.db_id
      })),
    [current, caps]
  )
  const selected = current.find((v) => v.id === chosen)
  const config = row?.checks.config?.ok ? row.checks.config.config : undefined
  const params = new URLSearchParams(query)
  if (!params.get('db_id') && database) params.set('db_id', database)
  const filters = params.has('shared_view')
    ? null
    : conditionsFrom(params, mode, opened)
  const problem = filters
    ? savedViewIssue(filters, caps) || targetProblem(filters, config)
    : 'Choose a database, component and valid filters in Runs, Traces or Metrics first.'
  const link =
    panel === 'share' && selected && !savedViewIssue(selected.conditions, caps) && !targetProblem(selected.conditions, config)
      ? location.origin + '/?' + share(selected.conditions)
      : ''
  const editing = panel === 'save' || panel === 'update'
  const metrics =
    query.get('view') === 'observability' &&
    query.get('observability_view') === 'metrics'
  useEffect(() => {
    setPanel(undefined)
    return () => pending.current?.abort()
  }, [scope, route])

  function open(next?: Panel, item?: SavedView) {
    pending.current?.abort()
    setPanel(next)
    setChosen(item?.id)
    setError('')
    setName(item?.name || '')
    setCopied(false)
    setMode(
      metrics && !query.get('metrics_start') && !query.get('metrics_end')
        ? 'last7'
        : 'fixed'
    )
    setOpened(new Date())
    setDatabase(
      config?.session_db_ids.length === 1 ? config.session_db_ids[0] : ''
    )
  }
  function unsafe(values: string[]) {
    return profiles.some(
      (p) => p.token && values.some((v) => v.includes(p.token))
    )
  }
  function commit() {
    if (!row || !panel) return
    const label = name.trim()
    if (!validName(label) || unsafe([label])) {
      setError(
        'Use a non-secret name of up to 100 characters without URLs or credentials.'
      )
      return
    }
    if (duplicate(items, row.id, label, selected?.id)) {
      setError('A view with this name already exists. Choose another name.')
      return
    }
    if (editing && (!filters || problem)) {
      setError(problem || 'Check the current filters.')
      return
    }
    const conditions = editing ? filters : selected?.conditions
    if (!conditions || unsafe(Object.values(conditions))) {
      setError('These filters cannot be saved safely.')
      return
    }
    if (panel === 'save')
      write([
        ...items,
        {
          connectionId: row.id,
          id: newId(),
          conditions,
          name: label,
          pinned: false
        }
      ])
    else if (selected)
      write(
        items.map((v) =>
          v.id === selected.id ? { ...v, name: label, conditions } : v
        )
      )
    open('list')
  }
  function failed(message: string) {
    open('error')
    setError(message)
  }
  async function applyConditions(c: Conditions) {
    if ((!row?.token && !row?.anonymous) || !config || scope.signal.aborted)
      return failed('Connect to the saved AgentOS first.')
    if (unsafe(Object.values(c))) return failed('Check your selected filters.')
    const unavailable = savedViewIssue(c, caps)
    if (unavailable) return failed(unavailable + ' Check System → Capabilities or choose another view.')
    open('checking')
    const request = new AbortController()
    pending.current = request
    const signal = AbortSignal.any([scope.signal, request.signal])
    try {
      const fresh = await getAgentOSConfigSummaryAPI(
        row.baseUrl,
        row.token,
        signal
      )
      if (signal.aborted || scope !== useStore.getState().scope) return
      const issue = targetProblem(c, fresh)
      if (issue) return failed(issue)
      setPanel(undefined)
      await navigate(destination(c))
    } catch (e) {
      if (signal.aborted) return
      const status =
        e instanceof Error && e.message.match(/403|404|5\d\d|timed out/i)?.[0]
      failed(
        'Could not verify access' +
          (status ? ' · ' + status : '') +
          '. Check the connection and try again.'
      )
    }
  }
  function apply(id: string) {
    const item = current.find((v) => v.id === id)
    if (!item)
      return failed('This view is not available for the active connection.')
    void applyConditions(item.conditions)
  }
  function cancel() {
    open(
      panel === 'list' ||
        panel === 'save' ||
        panel === 'checking' ||
        panel === 'error'
        ? undefined
        : 'list'
    )
  }
  return (
    <Context.Provider
      value={{
        views,
        apply,
        receive: applyConditions,
        manage: () => open('list'),
        save: () => open('save')
      }}
    >
      {children}
      {panel && (
        <Dialog key={panel} title={titles[panel]} close={() => open()}>
          <div className="cp-body">
            {row && <Target row={row} />}
            {warning && (
              <p role="status" className="cp-warning">
                {warning}
              </p>
            )}
            {panel === 'list' && (
              <>
                {!row ? (
                  <p>Select a connection to manage its views.</p>
                ) : !current.length ? (
                  <p>
                    Use Save view in Runs, Traces or Metrics to keep a set of
                    filters on this device.
                  </p>
                ) : (
                  current.map((item) => {
                    const shareProblem = targetProblem(item.conditions, config)
                    return (
                      <article
                        key={item.id}
                        className="space-y-2 rounded-lg border border-border p-3"
                      >
                        <div className="cp-flex flex-wrap">
                          {item.pinned && <Pin aria-label="Pinned" />}
                          <strong className="mr-auto">{item.name}</strong>
                          <button
                            className="cp-link"
                            onClick={() =>
                              write(
                                items.map((v) =>
                                  v.id === item.id
                                    ? { ...v, pinned: !v.pinned }
                                    : v
                                )
                              )
                            }
                          >
                            {item.pinned ? 'Unpin' : 'Pin'}
                          </button>
                        </div>
                        <p>
                          {item.conditions.db_id} · {describe(item.conditions)}
                        </p>
                        <div className="cp-flex flex-wrap gap-x-3">
                          <button
                            className="cp-btn primary"
                            onClick={() => apply(item.id)}
                          >
                            Open
                          </button>
                          <button
                            className="cp-link"
                            onClick={() => open('rename', item)}
                          >
                            Rename
                          </button>
                          <button
                            className="cp-link"
                            onClick={() => open('update', item)}
                          >
                            Update filters
                          </button>
                          <button
                            className="cp-link"
                            disabled={!!shareProblem}
                            title={shareProblem}
                            onClick={() => open('share', item)}
                          >
                            Share
                          </button>
                          <button
                            className="cp-link bad"
                            onClick={() => open('delete', item)}
                          >
                            Delete
                          </button>
                        </div>
                        {shareProblem && (
                          <p className="warn">
                            Sharing unavailable. {shareProblem}
                          </p>
                        )}
                      </article>
                    )
                  })
                )}
              </>
            )}
            {(panel === 'save' || panel === 'rename') && (
              <label>
                View name
                <input
                  data-start
                  aria-label="View name"
                  maxLength={100}
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value)
                    setError('')
                  }}
                  placeholder="Use a non-secret name"
                  autoComplete="off"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing)
                      commit()
                  }}
                />
              </label>
            )}
            {editing && (
              <>
                {panel === 'update' && selected && (
                  <p>
                    Replace the saved filters for{' '}
                    <strong>{selected.name}</strong> with the currently applied
                    filters?
                  </p>
                )}
                {!query.get('db_id') &&
                  config &&
                  config.session_db_ids.length > 1 && (
                    <label>
                      Database for this view
                      <select
                        aria-label="View database"
                        value={database}
                        onChange={(e) => setDatabase(e.target.value)}
                      >
                        <option value="">Choose DB</option>
                        {config.session_db_ids.map((id) => (
                          <option key={id}>{id}</option>
                        ))}
                      </select>
                    </label>
                  )}
                {metrics && (
                  <label>
                    Date range
                    <select
                      aria-label="Date range"
                      value={mode}
                      onChange={(e) => setMode(e.target.value as DateMode)}
                    >
                      <option value="fixed">Fixed dates (UTC)</option>
                      <option value="last7">Last 7 days (UTC)</option>
                    </select>
                  </label>
                )}
                {filters && <Filters filters={filters} />}
                {problem && <p role="alert">{problem}</p>}
                <p>
                  Excluded · Session, Run and Trace IDs, pages, cursors, search
                  text, table names, credentials and results.
                </p>
              </>
            )}
            {panel === 'delete' && selected && (
              <p>
                Remove <strong>{selected.name}</strong> from this browser?
              </p>
            )}
            {panel === 'share' && link && (
              <>
                <p>
                  Only the workspace, tab, status and dates are shared.
                  Recipients must choose and confirm their own target.
                </p>
                <label>
                  Share link
                  <input
                    data-start
                    aria-label="Share link"
                    readOnly
                    value={link}
                    onFocus={(e) => e.currentTarget.select()}
                  />
                </label>
              </>
            )}
            {panel === 'checking' && <p role="status">Checking visibility…</p>}
            {error && <p role="alert">{error}</p>}
          </div>
          {panel !== 'list' && (
            <div className="cp-footer">
              <button className="cp-btn" onClick={cancel}>
                {panel === 'error' ? 'Close' : 'Cancel'}
              </button>
              {(editing || panel === 'rename') && (
                <button
                  className="cp-btn primary"
                  disabled={editing && !!problem}
                  onClick={commit}
                >
                  {panel === 'update' ? 'Update' : 'Save'}
                </button>
              )}
              {panel === 'delete' && selected && (
                <button
                  className="cp-btn danger"
                  onClick={() => {
                    write(items.filter((v) => v.id !== selected.id))
                    open('list')
                  }}
                >
                  Delete view
                </button>
              )}
              {panel === 'share' && link && (
                <button
                  className="cp-btn primary"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(link)
                      setCopied(true)
                    } catch {
                      setError('Select the link and copy it manually.')
                    }
                  }}
                >
                  {copied ? 'Copied' : 'Copy link'}
                </button>
              )}
            </div>
          )}
        </Dialog>
      )}
    </Context.Provider>
  )
}

export function SharedView() {
  const params = useSearchParams()
  const scope = useStore((s) => s.authVersion)
  const active = useActive()
  const safe = sharedParams(new URLSearchParams(params))
  return (
    <main className="cp cp-page">
      <section aria-label="Shared view" className="cp-panel mx-auto max-w-2xl">
        <div className="cp-head">
          <h2>
            <BookMarked />
            Shared view
          </h2>
        </div>
        {!safe ? (
          <p className="cp-footnote" role="alert">
            This link contains unsupported or invalid filters.
          </p>
        ) : !active?.checks.config?.ok ? (
          <ConnectPrompt />
        ) : (
          <SharedFilters key={scope + ':' + safe} row={active} query={safe} />
        )}
      </section>
    </main>
  )
}

function SharedFilters({
  row,
  query
}: {
  row: Connection
  query: URLSearchParams
}) {
  const { receive } = useViews()
  const caps = useCapabilities()
  const config = row.checks.config!.config!
  const [db, setDb] = useState('')
  const [type, setType] = useState<(typeof types)[number]>(() =>
    caps.allowed('workflows') ? 'workflow' : types.find((t) => caps.allowed(componentSource[t])) ?? 'workflow'
  )
  const [component, setComponent] = useState('')
  const runs = query.get('view') === 'runs'
  const options = components(config, type)
  const params = new URLSearchParams(query)
  params.set('db_id', db)
  if (runs) {
    params.set('session_type', type)
    params.set('component_id', component)
  }
  const filters = conditionsFrom(params)
  const problem = !config.session_db_ids.length
    ? 'No visible databases. Check the active connection.'
    : runs && !options.length
      ? 'No visible components of this type. Choose another type.'
      : filters
        ? savedViewIssue(filters, caps) || targetProblem(filters, config)
        : undefined
  return (
    <div className="cp-body">
      <Target row={row} />
      <p>Confirm the target before querying. This will not add a saved view.</p>
      <p>
        {[...query]
          .filter(([k]) => k !== 'shared_view')
          .map(([, v]) => (v === 'last7' ? 'Last 7 days (UTC)' : v))
          .join(' · ')}
      </p>
      <label>
        Database
        <select
          aria-label="Shared database"
          value={db}
          onChange={(e) => setDb(e.target.value)}
        >
          <option value="">Choose DB</option>
          {config.session_db_ids.map((id) => (
            <option key={id}>{id}</option>
          ))}
        </select>
      </label>
      {runs && (
        <>
          <label>
            Component type
            <select
              aria-label="Shared component type"
              value={type}
              onChange={(e) => {
                setType(e.target.value as typeof type)
                setComponent('')
              }}
            >
              {types.filter((t) => caps.allowed(componentSource[t])).map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <label>
            Component
            <select
              aria-label="Shared component"
              value={component}
              onChange={(e) => setComponent(e.target.value)}
            >
              <option value="">Choose component</option>
              {options.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} · {item.id}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      {filters && <Filters filters={filters} />}
      {problem && <p role="alert">{problem}</p>}
      <button
        className="cp-btn primary self-start"
        disabled={!filters || !!problem}
        onClick={() => filters && receive(filters)}
      >
        Apply shared filters
      </button>
    </div>
  )
}
