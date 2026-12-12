import type { AgentOSConfigSummary, SessionComponentType } from '@/types/os'

export type DateMode = 'fixed' | 'last7'
export const types = ['agent', 'team', 'workflow'] as const
type Runs = {
  view: 'runs'
  session_type: SessionComponentType
  component_id: string
  runs_status?: string
  runs_created_after?: string
  runs_created_before?: string
}
type Observe = { view: 'observability' } & (
  | { observability_view: 'traces'; trace_status?: string }
  | ({ observability_view: 'metrics' } & (
      | { metrics_relative: 'last7' }
      | { metrics_start: string; metrics_end: string }
    ))
)
export type Conditions = { db_id: string } & (Runs | Observe)

export function week(now = new Date()) {
  const end = new Date(now)
  const start = new Date(end)
  start.setUTCDate(start.getUTCDate() - 6)
  return {
    metrics_start: start.toISOString().slice(0, 10),
    metrics_end: end.toISOString().slice(0, 10)
  }
}

export const isPlain = (value: unknown): value is string =>
  typeof value === 'string' &&
  !!value.trim() &&
  value.trim() === value &&
  !/[\p{Cc}\p{Cf}]|:\/\/|^bearer\s/iu.test(value)
const identifier = (value: unknown): value is string =>
  isPlain(value) && value !== '.' && value !== '..'
function day(v: string) {
  return (
    /^\d{4}-\d\d-\d\d$/.test(v) &&
    Number.isFinite(Date.parse(v)) &&
    new Date(v).toISOString().startsWith(v)
  )
}
function timestamp(value: string) {
  return (
    day(value.slice(0, 10)) &&
    /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?Z$/.test(
      value
    )
  )
}
const statuses = [
  'CANCELLED',
  'COMPLETED',
  'ERROR',
  'PAUSED',
  'PENDING',
  'REGENERATED',
  'RUNNING'
]

// Read the applied query only. Drop all page, detail, cursor, free-text and table selections.
export function conditionsFrom(
  params: URLSearchParams,
  mode?: DateMode,
  now = new Date()
): Conditions | null {
  const db_id = params.get('db_id')
  if (!identifier(db_id)) return null
  const view = params.get('view')
  if (view === 'runs') {
    const component_id = params.get('component_id')
    const session_type = params.get('session_type') || 'workflow'
    if (
      !identifier(component_id) ||
      (session_type !== 'agent' &&
        session_type !== 'team' &&
        session_type !== 'workflow')
    )
      return null
    const runs_status = params.get('runs_status')?.toUpperCase()
    const runs_created_after = params.get('runs_created_after')
    const runs_created_before = params.get('runs_created_before')
    if (
      (runs_status && !statuses.includes(runs_status)) ||
      (runs_created_after && !timestamp(runs_created_after)) ||
      (runs_created_before && !timestamp(runs_created_before)) ||
      (runs_created_after &&
        runs_created_before &&
        Date.parse(runs_created_after) > Date.parse(runs_created_before))
    )
      return null
    return {
      view,
      db_id,
      session_type,
      component_id,
      ...(runs_status ? { runs_status } : {}),
      ...(runs_created_after ? { runs_created_after } : {}),
      ...(runs_created_before ? { runs_created_before } : {})
    }
  }
  if (view !== 'observability') return null
  const observability_view = params.get('observability_view') || 'traces'
  if (observability_view === 'traces') {
    const trace_status = params.get('trace_status')?.toUpperCase()
    if (trace_status && !['ERROR', 'OK', 'UNSET'].includes(trace_status))
      return null
    return {
      view,
      db_id,
      observability_view,
      ...(trace_status ? { trace_status } : {})
    }
  }
  if (observability_view !== 'metrics') return null
  if (
    mode === 'last7' ||
    (!mode && params.get('metrics_relative') === 'last7')
  ) {
    return { view, db_id, observability_view, metrics_relative: 'last7' }
  }
  const defaults = week(now)
  const metrics_start = params.get('metrics_start') || defaults.metrics_start
  const metrics_end = params.get('metrics_end') || defaults.metrics_end
  if (!day(metrics_start) || !day(metrics_end) || metrics_start > metrics_end)
    return null
  return { view, db_id, observability_view, metrics_start, metrics_end }
}

export function targetProblem(c: Conditions, config?: AgentOSConfigSummary) {
  if (!config) return 'Connect to AgentOS before opening this view.'
  if (!config.session_db_ids.includes(c.db_id))
    return 'Database not visible. Choose an available database and update the filters.'
  if (c.view === 'runs') {
    const group = components(config, c.session_type)
    if (group.filter((item) => item.id === c.component_id).length !== 1)
      return 'Component missing or ambiguous. Choose a visible component and update the filters.'
  }
}
export function components(
  config: AgentOSConfigSummary,
  type: SessionComponentType
) {
  return type === 'agent'
    ? config.agents
    : type === 'team'
      ? config.teams
      : config.workflows
}
export function destination(c: Conditions, now = new Date()) {
  const params = new URLSearchParams(c)
  if ('metrics_relative' in c) {
    params.delete('metrics_relative')
    for (const [key, value] of Object.entries(week(now))) params.set(key, value)
  }
  if (c.view === 'runs') params.set('runs_pick', '1')
  return params
}
export function share(c: Conditions) {
  const params = new URLSearchParams({ shared_view: '1', view: c.view })
  if (c.view === 'runs') {
    if (c.runs_status) params.set('runs_status', c.runs_status)
    if (c.runs_created_after)
      params.set('runs_created_after', c.runs_created_after)
    if (c.runs_created_before)
      params.set('runs_created_before', c.runs_created_before)
  } else {
    params.set('observability_view', c.observability_view)
    if (c.observability_view === 'traces') {
      if (c.trace_status) params.set('trace_status', c.trace_status)
    } else if ('metrics_relative' in c) params.set('metrics_relative', 'last7')
    else {
      params.set('metrics_start', c.metrics_start)
      params.set('metrics_end', c.metrics_end)
    }
  }
  return params
}
function identical(input: URLSearchParams, canonical: URLSearchParams) {
  return (
    [...input].length === [...canonical].length &&
    [...canonical].every(([k, v]) => input.get(k) === v)
  )
}

// Never let imported JSON or a link smuggle resource IDs or fallback defaults into a query.
export function sharedParams(input: URLSearchParams) {
  if (input.get('shared_view') !== '1') return null
  const probe = new URLSearchParams(input)
  probe.set('db_id', 'placeholder')
  probe.set('component_id', 'placeholder')
  const c = conditionsFrom(probe)
  if (!c) return null
  const clean = share(c)
  return identical(input, clean) ? clean : null
}

export function parseConditions(value: unknown) {
  if (
    typeof value !== 'object' ||
    !value ||
    Array.isArray(value) ||
    !Object.values(value).every(isPlain)
  )
    return null
  const params = new URLSearchParams(Object.entries(value))
  const result = conditionsFrom(params)
  return result && identical(params, new URLSearchParams(result))
    ? result
    : null
}

export function describe(c: Conditions) {
  if (c.view === 'runs')
    return [
      'Runs',
      c.session_type,
      c.component_id,
      c.runs_status || 'All statuses',
      c.runs_created_after && 'From ' + c.runs_created_after,
      c.runs_created_before && 'To ' + c.runs_created_before
    ]
      .filter(Boolean)
      .join(' · ')
  if (c.observability_view === 'traces')
    return 'Traces · ' + (c.trace_status || 'All statuses')
  return (
    'Metrics · ' +
    ('metrics_relative' in c
      ? 'Last 7 days including today'
      : c.metrics_start + ' – ' + c.metrics_end) +
    ' · UTC'
  )
}

export type SavedView = {
  id: string
  name: string
  pinned: boolean
  connectionId: string
  conditions: Conditions
}
export const storageKey = 'agent-ui:saved-views'
export function validName(name: unknown): name is string {
  return isPlain(name) && name.length <= 100
}
export function duplicate(
  views: SavedView[],
  connectionId: string,
  name: string,
  except?: string
) {
  const normal = (value: string) => value.normalize('NFC').toLowerCase()
  return views.some(
    (v) =>
      v.connectionId === connectionId &&
      v.id !== except &&
      normal(v.name) === normal(name)
  )
}
export function parseViews(raw: string): SavedView[] {
  const data = JSON.parse(raw)
  if (
    data?.version !== 1 ||
    !Array.isArray(data.views) ||
    Object.keys(data).length !== 2
  )
    throw Error('Unsupported views')
  const result: SavedView[] = []
  const ids = new Set<string>()
  for (const item of data.views) {
    const conditions = parseConditions(item?.conditions)
    if (
      !conditions ||
      Object.keys(item).length !== 5 ||
      !identifier(item.id) ||
      !identifier(item.connectionId) ||
      !validName(item.name) ||
      typeof item.pinned !== 'boolean' ||
      ids.has(item.id) ||
      duplicate(result, item.connectionId, item.name)
    )
      throw Error('Invalid views')
    const { name, pinned, connectionId, id } = item
    ids.add(id)
    result.push({ id, name, pinned, connectionId, conditions })
  }
  return result
}
