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
