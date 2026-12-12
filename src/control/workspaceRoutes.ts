import type { useCapabilities } from '@/hooks/useCapabilities'
import type { Conditions } from '@/views/conditions'

export type WorkspaceView =
  | 'overview'
  | 'chat'
  | 'workflows'
  | 'agents'
  | 'tools'
  | 'runs'
  | 'data'
  | 'observability'
  | 'system'
  | 'control'

type Capabilities = ReturnType<typeof useCapabilities>
type Capability = Parameters<Capabilities['allowed']>[0]

export const componentSource = {
  agent: 'agents',
  team: 'teams',
  workflow: 'workflows'
} as const

// Use the same entry points for both sidebar layouts, search and bookmarks.
// Single-run links can use an exact lookup even without the session list.
const entryPoints: Partial<Record<WorkspaceView, Capability[]>> = {
  agents: ['agents', 'teams'],
  chat: ['agents', 'teams'],
  workflows: ['workflows'],
  runs: ['sessions', 'runDetail'],
  data: ['knowledge', 'knowledgeContent', 'memories', 'learnings', 'files', 'fileList', 'fileSearch'],
  observability: ['traces', 'metrics', 'evaluations', 'experiments'],
  tools: ['agentDetail', 'teamDetail', 'models', 'catalog']
}

export function workspaceAccess(view: WorkspaceView, caps: Capabilities) {
  const keys = entryPoints[view]
  const allowed = !keys || keys.some((key) => caps.allowed(key))
  return {
    allowed,
    visible: !keys || keys.some((key) => caps.visible(key)),
    reason: allowed ? '' : caps.reason(keys[0])
  }
}

export function workspaceName(view: WorkspaceView, caps: Capabilities) {
  if (view === 'agents') {
    if (!caps.visible('agents')) return 'Teams'
    if (!caps.visible('teams')) return 'Agents'
    return 'Agents & Teams'
  }
  if (view === 'tools') {
    const labels = []
    if (caps.visible('agentDetail') || caps.visible('teamDetail')) labels.push('Tools')
    if (caps.visible('catalog')) labels.push('Skills')
    if (caps.visible('models')) labels.push('Models')
    return labels.length > 1
      ? labels.slice(0, -1).join(', ') + ' & ' + labels.at(-1)
      : labels[0]
  }
}

export function savedViewIssue(view: Conditions, caps: Capabilities) {
  const keys: Capability[] =
    view.view === 'runs'
      ? ['sessions', 'history', componentSource[view.session_type]]
      : [view.observability_view]
  const blocked = keys.find(
    (key) => !caps.allowed(key) || caps.status(key) === 'notConfigured'
  )
  return blocked && caps.reason(blocked)
}

export function runsIssue(params: Pick<URLSearchParams, 'get'>, caps: Capabilities) {
  if (caps.allowed('sessions') && caps.status('sessions') !== 'notConfigured') return
  const canLookUp = caps.allowed('runDetail') && caps.status('runDetail') !== 'notConfigured'
  if (canLookUp && params.get('session_id') && params.get('run_id') && params.get('component_id')) return
  return caps.reason('sessions') + (canLookUp ? ' Use Search → Find Run ID for a known run.' : '')
}

export function chatHistoryIssue(caps: Capabilities) {
  for (const key of ['sessions', 'history'] as const) {
    if (!caps.allowed(key) || caps.status(key) === 'notConfigured')
      return caps.reason(key)
  }
}

export const ROUTE_QUERY_KEYS = [
  'view',
  'shared_view',
  'metrics_relative',
  'catalog_item',
  'runs_pick',
  'exact_record',
  'control_tab',
  'overview_db',
  'db_id',
  'agent',
  'team',
  'session',
  'session_type',
  'component_id',
  'session_id',
  'run_id',
  'runs_page',
  'runs_created_after',
  'runs_created_before',
  'runs_status',
  'catalog',
  'factory_kind',
  'factory_id',
  'factory_return_team',
  'trace_page',
  'trace_run_id',
  'trace_session_id',
  'trace_status',
  'trace_id',
  'metrics_start',
  'metrics_end',
  'metrics_table',
  'data_type',
  'data_page',
  'knowledge_view',
  'observability_view',
  'eval_source',
  'eval_page',
  'eval_type',
  'eval_component_type',
  'eval_component_id',
  'eval_model_id',
  'eval_run_id',
  'experiment_a',
  'experiment_b',
  'experiment_score',
  'experiment_filter',
  'experiment_case',
  'system_section',
  'registry_page',
  'registry_type',
  'registry_name'
] as const
export type RouteQueryKey = (typeof ROUTE_QUERY_KEYS)[number]
export type RouteQueryValues = Record<RouteQueryKey, string | null>

export const ROUTE_QUERY_RESET = Object.fromEntries(
  ROUTE_QUERY_KEYS.map((key) => [key, null])
) as RouteQueryValues
const VIEW_QUERY_ALLOWLIST: Record<WorkspaceView, readonly RouteQueryKey[]> = {
  overview: ['overview_db'],
  control: ['control_tab'],
  chat: ['db_id', 'agent', 'team', 'session', 'run_id'],
  workflows: ['factory_kind', 'factory_id', 'db_id', 'session_id', 'run_id'],
  agents: ['factory_kind', 'factory_id', 'factory_return_team'],
  tools: ['catalog', 'catalog_item', 'factory_kind', 'factory_id'],
  runs: [
    'exact_record',
    'runs_pick',
    'db_id',
    'session_type',
    'component_id',
    'runs_page',
    'runs_created_after',
    'runs_created_before',
    'runs_status',
    'session_id',
    'run_id'
  ],
  data: ['db_id', 'data_type', 'data_page', 'knowledge_view'],
  observability: [
    'exact_record',
    'db_id',
    'trace_page',
    'trace_run_id',
    'trace_session_id',
    'trace_status',
    'trace_id',
    'metrics_start',
    'metrics_end',
    'metrics_table',
    'observability_view',
    'eval_source',
    'eval_page',
    'eval_type',
    'eval_component_type',
    'eval_component_id',
    'eval_model_id',
    'eval_run_id',
    'experiment_a',
    'experiment_b',
    'experiment_score',
    'experiment_filter',
    'experiment_case'
  ],
  system: ['system_section', 'registry_page', 'registry_type', 'registry_name']
}

export const getCanonicalViewQuery = (
  view: WorkspaceView,
  current: RouteQueryValues,
  overviewDb?: string | null
): RouteQueryValues => {
  const next: RouteQueryValues = { ...ROUTE_QUERY_RESET, view }
  // A sidebar switch starts a new selection. Explicit links already name
  // their destination view and retain that view's own resource identifiers.
  if ((current.view || 'chat') === view) {
    VIEW_QUERY_ALLOWLIST[view].forEach((key) => {
      next[key] = current[key] ?? null
    })
  }
  if (
    (view === 'agents' &&
      next.factory_kind &&
      !['agent', 'team'].includes(next.factory_kind)) ||
    (view === 'workflows' &&
      next.factory_kind &&
      next.factory_kind !== 'workflow')
  ) {
    next.factory_kind = next.factory_id = next.factory_return_team = null
  }
  if (view === 'overview') {
    next.overview_db =
      overviewDb ?? current.overview_db ?? current.db_id ?? null
  }
  return next
}

export function workspaceTarget(params: URLSearchParams) {
  const view = params.get('view')
  if (!view || !Object.hasOwn(VIEW_QUERY_ALLOWLIST, view)) return null
  const target = new URLSearchParams({ view })
  for (const key of VIEW_QUERY_ALLOWLIST[view as WorkspaceView]) {
    const value = params.get(key)
    if (value !== null) target.set(key, value)
  }
  return target
}
