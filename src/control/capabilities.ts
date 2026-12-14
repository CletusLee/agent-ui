import type { Checks, Extension } from './connections'

export const statusLabels = {
  unknown: 'Unknown',
  checking: 'Checking',
  available: 'Available',
  unsupported: 'Unsupported',
  notConfigured: 'Not configured',
  restricted: 'Restricted',
  error: 'Error'
}
export type CapabilityStatus = keyof typeof statusLabels
export type Visibility = 'automatic' | 'all' | 'developer'

type Operation = {
  title: string
  path: string
  workspace: string
  fallback: string
  method: 'GET' | 'POST' | 'DELETE' | 'Local'
  extension?: Extension
}

function entry(
  title: string,
  path: string,
  workspace: string,
  fallback: string,
  method: Operation['method'] = 'GET',
  extension?: Extension
): Operation {
  return { title, path, workspace, fallback, method, extension }
}

const storage = 'Select a configured session database or use live chat.'
const catalog = 'Check the registered components in System.'
const inspect = 'Open the component details without starting a run.'
const operations = 'Check other operational sources or contact the operator.'
const trace = 'Inspect the original run in Runs.'
const data = 'Check the database and other Data sources.'
const factory = (
  title: string,
  key: Extension,
  path: string,
  workspace: string,
  fallback: string
) => entry(title, '/factory/' + path, workspace, fallback, 'GET', key)

// Paths are templates, never user-provided URLs. An operation may have several
// callers, but a successful read grants no permission to perform a write.
export const registry = {
  health: entry(
    'Health',
    '/health',
    'Overview · System',
    'Check connection settings.'
  ),
  info: entry(
    'Deployment',
    '/info',
    'Overview · System',
    'Check the AgentOS version.'
  ),
  config: entry(
    'Configuration',
    '/config',
    'Connections',
    'Check authentication and CORS.'
  ),
  agents: entry('Agents', '/agents', 'Chat · Agents · Tools', catalog),
  teams: entry('Teams', '/teams', 'Chat · Agents · Tools', catalog),
  workflows: entry('Workflows', '/workflows', 'Workflows', catalog),
  agentDetail: entry(
    'Agent details',
    '/agents/{agent_id}',
    'Agents · Tools',
    catalog
  ),
  teamDetail: entry(
    'Team details',
    '/teams/{team_id}',
    'Agents · Tools',
    catalog
  ),
  workflowDetail: entry(
    'Workflow graph',
    '/workflows/{workflow_id}',
    'Workflows',
    catalog
  ),
  agentRun: entry(
    'Agent run',
    '/agents/{agent_id}/runs',
    'Chat',
    inspect,
    'POST'
  ),
  teamRun: entry('Team run', '/teams/{team_id}/runs', 'Chat', inspect, 'POST'),
  workflowRun: entry(
    'Workflow run',
    '/workflows/{workflow_id}/runs',
    'Workflows',
    inspect,
    'POST'
  ),
  sessions: entry('Sessions', '/sessions', 'Overview · Chat · Runs', storage),
  history: entry(
    'Run history',
    '/sessions/{session_id}/runs',
    'Chat · Workflows · Runs',
    storage
  ),
  previews: entry(
    'Run previews',
    '/sessions/{session_id}/run-previews',
    'Overview · Operations',
    storage
  ),
  runDetail: entry(
    'Run details',
    '/sessions/{session_id}/runs/{run_id}',
    'Runs · Workflows',
    storage
  ),
  compare: entry(
    'Run comparison',
    'Run identity',
    'Runs',
    'Choose two runs with complete, matching component and session identities.',
    'Local'
  ),
  compactions: entry(
    'Compactions',
    '/sessions/{session_id}/compactions',
    'Runs',
    storage
  ),
  models: entry(
    'Models',
    '/models',
    'Tools · System',
    'Check component models or configuration.'
  ),
  memories: entry('Memory', '/memories', 'Data', data),
  learnings: entry('Learnings', '/learnings', 'Data', data),
  knowledge: entry('Knowledge', '/knowledge/config', 'Data', data),
  knowledgeContent: entry(
    'Knowledge content',
    '/knowledge/content',
    'Data',
    data
  ),
  knowledgeSearch: entry(
    'Knowledge search',
    '/knowledge/search',
    'Data',
    data,
    'POST'
  ),
  files: entry('File entries', '/filesystem/entries', 'Data', data),
  fileList: entry('File list', '/filesystem/files', 'Data', data),
  fileContent: entry('File contents', '/filesystem/content', 'Data', data),
  fileSearch: entry('File search', '/filesystem/search', 'Data', data),
  traces: entry('Traces', '/traces', 'Observe', trace),
  traceStats: entry(
    'Trace statistics',
    '/trace_session_stats',
    'Observe',
    trace
  ),
  traceDetail: entry('Trace details', '/traces/{trace_id}', 'Observe', trace),
  metrics: entry('Metrics', '/metrics', 'Observe', trace),
  osMetrics: entry('OS metrics', '/os/metrics/{metric}', 'Observe', trace),
  evaluations: entry('Evaluations', '/eval-runs', 'Observe', trace),
  evaluationDetail: entry(
    'Evaluation details',
    '/eval-runs/{eval_run_id}',
    'Observe',
    trace
  ),
  approvals: entry(
    'Approvals',
    '/approvals',
    'Overview · Operations · System',
    operations
  ),
  schedules: entry(
    'Schedules',
    '/schedules',
    'Overview · Operations · System',
    operations
  ),
  scheduleHistory: entry(
    'Schedule history',
    '/schedules/{schedule_id}/runs',
    'Operations · System',
    operations
  ),
  queue: entry(
    'Durable Queue statistics',
    '/queue/stats',
    'Overview · Operations · System',
    operations
  ),
  jobs: entry('Queue jobs', '/queue/jobs', 'Operations · System', operations),
  registry: entry('Registry', '/registry', 'System', catalog),
  components: entry('Components', '/components', 'System', catalog),
  serviceAccounts: entry(
    'Service accounts',
    '/service-accounts',
    'System',
    operations
  ),
  factoryAgents: factory(
    'Agent definitions',
    'agents',
    'agents/{id}',
    'Agents',
    'Use native agent details.'
  ),
  factoryTeams: factory(
    'Team definitions',
    'teams',
    'teams/{id}',
    'Agents',
    'Use native team details.'
  ),
  factoryWorkflows: factory(
    'Workflow definitions',
    'workflows',
    'workflows/{id}',
    'Workflows',
    'Use the native graph.'
  ),
  revision: factory(
    'Definition revision',
    'revision',
    'revision',
    'Overview · System · Workflows',
    'Use the AgentOS version.'
  ),
  catalog: factory(
    'Skills',
    'catalog',
    'catalog',
    'Tools',
    'Inspect tools and models.'
  ),
  'work-items': factory(
    'Work items',
    'work-items',
    'work-items',
    'Workflows',
    'Enter a manual message.'
  ),
  experiments: factory(
    'Langfuse A/B',
    'experiments',
    'experiments/runs',
    'Observe',
    'Use native Evaluations.'
  ),
  experimentDetail: factory(
    'Experiment details',
    'experiments',
    'experiments/runs/{dataset}/{run}',
    'Observe',
    'Inspect the experiment list.'
  )
}
export type Capability = keyof typeof registry
export const keys = Object.keys(registry) as Capability[]
const routes = keys.map((key) => ({
  key,
  method: registry[key].method,
  pattern: new RegExp(
    '^' + registry[key].path.replace(/\{\w+\}/g, '[^/]+') + '/?$'
  )
}))
export function operation(method: string, path: string) {
  return routes.find((r) => r.method === method && r.pattern.test(path))?.key
}

export type Evidence = {
  status: CapabilityStatus
  reason: string
  source: string
  time?: number
  http?: number
  dbScope?: string
}
export type EvidenceMap = Partial<Record<Capability, Evidence>>

export const databaseScopedReads: readonly Capability[] = [
  'knowledge', 'knowledgeContent', 'metrics', 'traces', 'traceStats'
]

// DB-scoped observations must never deny a different database's operation.
export const databaseEvidenceKey = (key: Capability, db: string) => JSON.stringify([key, db])

export function evidenceForDatabase(evidence: EvidenceMap, db: string, observations?: ReadonlyMap<string, Evidence>): EvidenceMap {
  const scoped = { ...evidence }
  for (const key of databaseScopedReads) {
    const observed = observations?.get(databaseEvidenceKey(key, db))
    if (observed) { scoped[key] = observed; continue }
    const value = scoped[key]
    if (value?.dbScope !== undefined && value.dbScope !== db) delete scoped[key]
  }
  return scoped
}

export function seedEvidence(checks: Checks): EvidenceMap {
  const result: EvidenceMap = {}
  for (const key of ['health', 'info', 'config'] as const) {
    const check = checks[key]
    if (!check) continue
    result[key] = {
      source: 'Connection check',
      time: check.time,
      http: check.status,
      reason: check.label,
      status: check.pending
        ? 'checking'
        : check.ok
          ? 'available'
          : check.status === 403
            ? 'restricted'
            : 'error'
    }
  }
  const config = checks.config?.config
  if (!config || !checks.config?.ok || checks.config.pending) return result
  const hint = { time: checks.config.time, http: checks.config.status }
  for (const key of ['agents', 'teams', 'workflows'] as const) {
    if (config[key] && !config.incomplete?.includes(key)) {
      result[key] = {
        ...hint,
        status: 'unknown',
        source: 'Configuration · ' + key,
        reason: 'Listed in configuration. Open the directory to confirm access.'
      }
    }
  }
  if (config.sessionStorageConfigured === false) {
    for (const key of [
      'sessions',
      'history',
      'previews',
      'runDetail',
      'compactions',
      'compare'
    ] as const)
      result[key] = {
        ...hint,
        status: 'notConfigured',
        source: 'Configuration · session.dbs',
        reason: 'No session database is configured.'
      }
  }
  return result
}

export function describeAccess(
  evidence: EvidenceMap,
  enabled: readonly Extension[],
  mode: Visibility
) {
  // These deployment-wide optional endpoints can be suppressed after a
  // definitive configuration response. DB-scoped sources stay independent.
  const optionalReads: readonly Capability[] = ['queue', 'jobs', 'approvals', 'schedules', 'scheduleHistory', ...databaseScopedReads]
  const queueMissing = [evidence.queue, evidence.jobs].find((item) =>
    item?.status === 'notConfigured' && item.reason === 'Enable a durable queue in AgentOS.')
  const status = (key: Capability) =>
    (key === 'queue' || key === 'jobs') && queueMissing ? 'notConfigured' : evidence[key]?.status ?? 'unknown'
  const selected = (key: Capability) => {
    const ext = registry[key].extension
    return !ext || enabled.includes(ext)
  }
  const allowed = (key: Capability) =>
    selected(key) && status(key) !== 'unsupported' &&
    !(optionalReads.includes(key) && status(key) === 'notConfigured')
  const visible = (key: Capability) =>
    mode === 'automatic' ? allowed(key) : selected(key)
  const reason = (key: Capability) => {
    const item = registry[key]
    if (!selected(key))
      return 'Optional extension is off for this connection. ' + item.fallback
    const state = (key === 'queue' || key === 'jobs') && queueMissing ? queueMissing : evidence[key]
    if (!state)
      return item.method === 'POST'
        ? 'Only checked on explicit submission.'
        : 'Not checked yet.'
    return (
      state.reason +
      (['available', 'unknown', 'checking'].includes(state.status)
        ? ''
        : ' ' + item.fallback)
    )
  }
  return { status, selected, allowed, visible, reason }
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const withIds = (list: unknown) =>
  Array.isArray(list) &&
  list.every((row) => typeof row?.id === 'string' && row.id.trim()) &&
  new Set(list.map((row) => row.id)).size === list.length

function validRead(key: Capability, body: unknown) {
  if (key === 'agents' || key === 'teams' || key === 'workflows')
    return withIds(body)
  const value = record(body) ? body : {}
  const rows = Array.isArray(body) ? body : value.data
  switch (key) {
    case 'health':
      return typeof value.status === 'string'
    case 'config':
      return [
        value.agents,
        value.teams,
        value.workflows,
        record(value.session) && value.session.dbs
      ].some(Array.isArray)
    case 'models':
      return Array.isArray(rows) && rows.every(record)
    case 'compactions':
      return Array.isArray(rows)
    case 'previews':
    case 'history':
      return (
        Array.isArray(rows) &&
        rows.every(
          (row) => typeof row?.run_id === 'string' && row.run_id.trim()
        )
      )
    case 'sessions':
      return (
        Array.isArray(value.data) &&
        value.data.every(
          (row) => typeof row?.session_id === 'string' && row.session_id.trim()
        )
      )
    case 'approvals':
    case 'schedules':
    case 'scheduleHistory':
    case 'jobs':
      return withIds(value.data) && record(value.meta)
    case 'metrics':
      return Array.isArray(value.metrics)
    case 'traces':
    case 'traceStats':
    case 'evaluations':
      return Array.isArray(value.data) && record(value.meta)
    case 'memories':
    case 'learnings':
    case 'knowledgeContent':
    case 'registry':
    case 'experiments':
      return Array.isArray(value.data)
    case 'queue':
      return record(value.counts) && Object.values(value.counts).every(
        (count) => typeof count === 'number' && Number.isSafeInteger(count) && count >= 0
      )
    case 'revision':
      return typeof value.revision === 'string'
    case 'catalog':
      return withIds(value.skills)
    case 'work-items':
      return withIds(value.work_items)
    case 'factoryAgents':
      return !!value.id && withIds(value.skills)
    case 'factoryTeams':
      return !!value.id && withIds(value.members)
    case 'factoryWorkflows':
      return !!value.id && Array.isArray(value.steps)
    case 'experimentDetail':
      return Array.isArray(value.items) && record(value.meta)
    case 'agentDetail':
    case 'teamDetail':
    case 'workflowDetail':
      return typeof value.id === 'string'
    case 'runDetail':
      return typeof value.run_id === 'string'
    default:
      return record(body) || Array.isArray(body)
  }
}

// Only fixed, local labels reach the inspector. A missing resource, a missing
// OpenAPI path and a generic 503 are not evidence of an unsupported operation.
export function evidenceFor(
  key: Capability,
  http?: number,
  body?: unknown,
  allow?: string | null,
  version?: string
): Evidence | undefined {
  const item = registry[key]
  const result = (status: CapabilityStatus, reason: string) => ({
    status,
    reason,
    http,
    source: item.method === 'GET' ? 'Workspace read' : 'User action',
    time: Date.now()
  })
  if (http === 401) return
  if (http === 403)
    return result('restricted', 'Access denied for this request.')
  if (http && http >= 200 && http < 300) {
    if (item.method !== 'GET')
      return result(
        'unknown',
        'Request accepted. Check the run result in its workspace.'
      )
    return validRead(key, body)
      ? result('available', 'Read succeeded.')
      : result('error', 'Unexpected response format. Retry in the workspace.')
  }
  const detail = record(body) && record(body.detail) ? body.detail : body
  if (http === 503 && record(body) && typeof body.detail === 'string') {
    if (
      (key === 'queue' || key === 'jobs') &&
      version === '3.2.1' &&
      body.detail.startsWith(
        'Queue not available: pass a `queue=QueueConfig(durable=True)` to AgentOS'
      )
    )
      return result('notConfigured', 'Enable a durable queue in AgentOS.')
    if (
      (key === 'knowledge' || key === 'knowledgeContent') &&
      version === '3.2.1' &&
      body.detail.startsWith('No knowledge base is available on this AgentOS.')
    )
      return result(
        'notConfigured',
        'Configure Knowledge with a contents database.'
      )
  }
  const code =
    record(detail) && typeof detail.code === 'string'
      ? detail.code.toLowerCase()
      : ''
  if (code === 'not_configured' && (http === 503 || http === 404))
    return result('notConfigured', 'The service reports missing configuration.')
  if (http === 404)
    return result(
      'unknown',
      'Not found for this request. Support is unconfirmed.'
    )
  const excludesMethod =
    http === 405 &&
    allow?.trim() &&
    !allow
      .toUpperCase()
      .split(/\s*,\s*/)
      .includes(item.method)
  if (
    (http === 501 && code === 'unsupported_operation' && key !== 'osMetrics') ||
    (excludesMethod && !item.path.includes('{'))
  )
    return result(
      'unsupported',
      'The service explicitly excludes this operation.'
    )
  return result(
    'error',
    http
      ? 'Request failed. Retry in the workspace.'
      : 'Network error or timeout. Retry in the workspace.'
  )
}
