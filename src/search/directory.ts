import type {
  AgentOSConfigSummary,
  AgentOSModelSummary,
  SessionComponentType
} from '@/types/os'

export function modelCatalogId(model: AgentOSModelSummary) {
  return JSON.stringify([model.provider, model.id, model.name, model.model])
}

export const labels = {
  agent: 'Agent',
  team: 'Team',
  workflow: 'Workflow',
  tool: 'Tool',
  skill: 'Skill',
  model: 'Model',
  session: 'Session',
  run: 'Run',
  trace: 'Trace'
}
export type Kind = keyof typeof labels
export const kinds = Object.keys(labels) as Kind[]
export type SearchItem = {
  type: Kind
  id: string
  name?: string
  db?: string
  component?: string
  componentType?: SessionComponentType
  catalogId?: string
  session?: string
  run?: string
  page?: number
}
export type IndexInput = {
  [P in keyof Omit<SearchItem, 'type'>]: SearchItem[P] | null
} & { type?: Kind }
export type Status = 'loading' | 'ready' | 'restricted' | 'error' | 'idle'
export type Source = { status: Status; items: SearchItem[] }
export type Directory = {
  db?: string
  sources: Partial<Record<Kind, Source>>
  recent: string[]
}
export type Destination =
  | SearchItem
  | { type: 'view'; id: string; name: string; pinned: boolean; db: string }
  | { type: 'workspace'; id: string; name: string }
const workspaces: Record<string, string> = {
  overview: 'Overview',
  chat: 'Chat',
  workflows: 'Workflows',
  runs: 'Runs',
  agents: 'Agents & Teams',
  tools: 'Tools, Skills & Models',
  data: 'Data',
  observability: 'Observe',
  system: 'System',
  control: 'Control Plane'
}
export const workspaceItems = Object.entries(workspaces).map(([id, name]) => ({
  type: 'workspace' as const,
  id,
  name
}))
export const emptyDirectory: Directory = { sources: {}, recent: [] }
export const isRecordKind = (type: Kind) =>
  type === 'session' || type === 'run' || type === 'trace'
const clean = (s: unknown) =>
  typeof s === 'string' && s.trim() ? s.trim() : undefined
export const validPathId = (s?: string) =>
  !!s && s !== '.' && s !== '..' && !/[\\/\u0000-\u001f]/.test(s)

// Only primitive public labels and identifiers may leave a workspace.
export function project(
  type: Kind,
  rows: readonly IndexInput[],
  db?: string,
  token?: string
) {
  const results = new Map<string, SearchItem>()
  for (const row of rows) {
    const id = clean(row.id)
    if (!id || (isRecordKind(type) && (!db || (row.db && row.db !== db))))
      continue
    const componentType =
      row.componentType === 'agent' ||
      row.componentType === 'team' ||
      row.componentType === 'workflow'
        ? row.componentType
        : undefined
    const item: SearchItem = {
      type,
      id,
      name: clean(row.name),
      component: clean(row.component),
      componentType,
      db: isRecordKind(type) ? db : undefined,
      catalogId: clean(row.catalogId),
      session: clean(row.session),
      run: clean(row.run),
      page:
        typeof row.page === 'number' &&
        Number.isSafeInteger(row.page) &&
        row.page > 0
          ? row.page
          : undefined
    }
    if (
      token &&
      Object.values(item).some(
        (v) => typeof v === 'string' && v.includes(token)
      )
    )
      continue
    if (type === 'session' && (!item.component || !componentType)) continue
    results.set(keyOf(item), item)
  }
  return [...results.values()]
}

export function keyOf(item: Destination) {
  if (item.type === 'workspace' || item.type === 'view')
    return JSON.stringify([item.type, item.id])
  return JSON.stringify([
    item.type,
    item.id,
    item.db,
    item.componentType,
    item.component,
    item.session,
    item.run,
    item.catalogId
  ])
}

export function switchDatabase(dir: Directory, db?: string): Directory {
  if (dir.db === db) return dir
  const sources = { ...dir.sources }
  const remove = new Set<string>()
  for (const type of kinds) {
    if (!isRecordKind(type)) continue
    sources[type]?.items.forEach((i) => remove.add(keyOf(i)))
    delete sources[type]
  }
  return { db, sources, recent: dir.recent.filter((k) => !remove.has(k)) }
}

export function remember(dir: Directory, item: Destination) {
  const key = keyOf(item)
  if (dir.recent[0] === key) return dir
  return {
    ...dir,
    recent: [key, ...dir.recent.filter((v) => v !== key)].slice(0, 8)
  }
}

export function publish(
  dir: Directory,
  type: Kind,
  status: Status,
  items: SearchItem[],
  currentId?: string | null
) {
  if (status === 'idle') return dir
  const visible = status === 'ready' ? items : []
  const ids = new Set(visible.map(keyOf))
  const removed = new Set(
    dir.sources[type]?.items.map(keyOf).filter((k) => !ids.has(k))
  )
  const next = {
    ...dir,
    sources: { ...dir.sources, [type]: { status, items: visible } },
    recent: dir.recent.filter((k) => !removed.has(k))
  }
  const current = currentId
    ? visible.filter((i) => i.id === currentId || i.catalogId === currentId)
    : []
  return current.length === 1 ? remember(next, current[0]) : next
}

export function sourcesFor(
  dir: Directory,
  config: AgentOSConfigSummary,
  token: string
) {
  const sources = { ...dir.sources }
  for (const type of ['agent', 'team', 'workflow'] as const) {
    const list = (type + 's') as 'agents' | 'teams' | 'workflows'
    if (!sources[type])
      sources[type] = {
        status: config.incomplete?.includes(list) ? 'idle' : 'ready',
        items: project(type, config[list], undefined, token)
      }
  }
  if (!sources.model && config.available_models)
    sources.model = {
      status: 'ready',
      items: project(
        'model',
        config.available_models.map((m) => ({
          name: m.name || m.model,
          id: m.id || m.model || m.name || '',
          component: m.provider,
          catalogId: modelCatalogId(m)
        })),
        undefined,
        token
      )
    }
  return sources
}

const normalized = (s?: string) => s?.trim().toLowerCase() || ''
export function matches(query: string, items: Destination[], recent: string[]) {
  const q = normalized(query)
  if (!q) {
    const lookup = new Map(items.map((i) => [keyOf(i), i]))
    const pinned = items.filter((i) => i.type === 'view' && i.pinned)
    const work = items.filter((i) => i.type === 'workspace')
    const seen = new Set([...pinned, ...work].map(keyOf))
    return [
      ...work.map((item) => ({ item, group: 'Workspaces' })),
      ...pinned.map((item) => ({ item, group: 'Pinned views' })),
      ...recent.flatMap((k) => {
        const item = lookup.get(k)
        return item && !seen.has(k) ? [{ item, group: 'Recently visited' }] : []
      })
    ]
  }
  return items
    .flatMap((item) => {
      const name = normalized(item.name),
        id = normalized(item.id)
      const rank =
        id === q
          ? 0
          : name.startsWith(q)
            ? 1
            : name.includes(q)
              ? 2
              : id.startsWith(q)
                ? 3
                : id.includes(q)
                  ? 4
                  : -1
      if (rank < 0) return []
      const group =
        item.type === 'workspace'
          ? 'Workspaces'
          : item.type === 'view'
            ? item.pinned
              ? 'Pinned views'
              : 'Saved views'
            : labels[item.type]
      return [{ item, group, rank }]
    })
    .sort((a, b) => a.rank - b.rank || a.group.localeCompare(b.group))
}

export function exactReady(item: SearchItem, dbs: string[]) {
  if (!item.db || !dbs.includes(item.db) || !validPathId(item.id)) return false
  if (item.type === 'trace') return !item.run || validPathId(item.run)
  return (
    item.type === 'run' &&
    !!item.componentType &&
    validPathId(item.component) &&
    validPathId(item.session)
  )
}

export function verified(item: SearchItem, raw: unknown) {
  if (!raw || typeof raw !== 'object') return false
  const r = raw as Record<string, unknown>
  if ('db_id' in r && r.db_id !== item.db) return false
  if (item.session && r.session_id !== item.session) return false
  if (item.type === 'trace')
    return r.trace_id === item.id && (!item.run || r.run_id === item.run)
  return (
    item.type === 'run' &&
    !!item.session &&
    !!item.componentType &&
    !!item.component &&
    !r.parent_run_id &&
    r.run_id === item.id &&
    r[item.componentType + '_id'] === item.component
  )
}

export function destination(item: Exclude<Destination, { type: 'view' }>) {
  const q = new URLSearchParams()
  if (item.type === 'workspace') {
    if (!Object.hasOwn(workspaces, item.id)) return
    q.set('view', item.id)
  } else if (
    item.type === 'agent' ||
    item.type === 'team' ||
    item.type === 'workflow'
  ) {
    q.set('view', item.type === 'workflow' ? 'workflows' : 'agents')
    q.set('factory_kind', item.type)
    q.set('factory_id', item.id)
  } else if (
    item.type === 'tool' ||
    item.type === 'skill' ||
    item.type === 'model'
  ) {
    q.set('view', 'tools')
    q.set('catalog', item.type + 's')
    if (item.catalogId) q.set('catalog_item', item.catalogId)
  } else if (item.type === 'trace' && item.db) {
    q.set('view', 'observability')
    q.set('observability_view', 'traces')
    q.set('db_id', item.db)
    q.set('trace_id', item.id)
    if (item.run) q.set('trace_run_id', item.run)
    if (item.session) q.set('trace_session_id', item.session)
  } else if (
    (item.type === 'session' || item.type === 'run') &&
    item.db &&
    item.componentType &&
    item.component
  ) {
    if (item.type === 'run' && !item.session) return
    q.set('view', 'runs')
    q.set('db_id', item.db)
    q.set('session_type', item.componentType)
    q.set('component_id', item.component)
    q.set('session_id', item.type === 'session' ? item.id : item.session!)
    if (item.page) q.set('runs_page', String(item.page))
    if (item.type === 'run') q.set('run_id', item.id)
  } else return
  return q
}
