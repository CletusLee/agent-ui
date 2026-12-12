// Public, deterministic records for the UI matrix. No real AgentOS is contacted.
const model = {
  id: 'qa-model',
  name: 'MatrixModel',
  provider: 'Offline',
  model: 'qa-model'
}
const agent = {
  id: 'qa-agent',
  name: 'MatrixAgent',
  model,
  tools: [{ name: 'MatrixTool' }],
  skills: []
}
const team = {
  id: 'qa-team',
  name: 'MatrixTeam',
  model,
  tools: [{ name: 'MatrixTeamTool' }],
  members: [agent]
}
const workflow = {
  id: 'qa-workflow',
  name: 'MatrixWorkflow',
  steps: [
    { type: 'step', name: 'MatrixStep', step_id: 'step', agent_id: agent.id }
  ]
}
const config = {
  agents: [agent],
  teams: [team],
  workflows: [workflow],
  session: { dbs: [{ db_id: 'sample' }] }
}
const page = (...data) => ({
  data,
  meta: {
    page: 1,
    limit: 20,
    total_count: data.length,
    total_pages: data.length ? 1 : 0
  }
})
const session = {
  session_id: 'qa-session',
  session_name: 'MatrixSession',
  workflow_id: workflow.id,
  session_type: 'workflow',
  created_at: 1700000000,
  db_id: 'sample'
}
const run = {
  run_id: 'qa-run',
  workflow_id: workflow.id,
  session_id: session.session_id,
  db_id: 'sample',
  run_index: 1,
  status: 'COMPLETED',
  created_at: 1700000000,
  content: 'MatrixReply'
}
const trace = {
  trace_id: 'qa-trace',
  name: 'MatrixTrace',
  run_id: run.run_id,
  session_id: session.session_id,
  status: 'OK',
  spans: []
}
const evaluation = {
  id: 'qa-evaluation',
  name: 'MatrixEvaluation',
  eval_type: 'reliability',
  eval_data: {},
  created_at: 1700000000
}
const experiment = {
  id: 'qa-experiment',
  name: 'MatrixExperiment',
  dataset_name: 'matrix',
  metadata: { variant: 'A' }
}
const file = { path: 'matrix.txt', type: 'file', size_bytes: 12 }
const files = { entries: [file], meta: page(file).meta }
const success = {
  health: { status: 'ok' },
  info: { agno_version: '3.2.1' },
  config,
  agents: config.agents,
  teams: config.teams,
  workflows: config.workflows,
  agentDetail: agent,
  teamDetail: team,
  workflowDetail: workflow,
  sessions: page(session),
  history: [run, { ...run, run_index: 0, run_id: 'qa-baseline' }],
  previews: [run],
  runDetail: run,
  compactions: [],
  models: [model],
  memories: page(),
  learnings: page(),
  knowledge: {
    vector_dbs: [
      { id: 'qa-index', name: 'MatrixIndex', search_types: ['keyword'] }
    ]
  },
  knowledgeContent: page(),
  knowledgeSearch: page(),
  files,
  fileList: files,
  fileSearch: files,
  fileContent: { ...file, content: 'Preview body' },
  traces: page(trace),
  traceStats: page(),
  traceDetail: trace,
  metrics: { metrics: [] },
  osMetrics: { data: [] },
  evaluations: page(evaluation),
  evaluationDetail: evaluation,
  approvals: page(),
  schedules: page({
    id: 'qa-schedule',
    name: 'MatrixSchedule',
    enabled: true,
    cron_expr: '0 0 * * *',
    timezone: 'UTC'
  }),
  scheduleHistory: page(),
  queue: { counts: {} },
  jobs: page(),
  registry: page(),
  components: page(),
  serviceAccounts: page(),
  factoryAgents: agent,
  factoryTeams: team,
  factoryWorkflows: workflow,
  revision: { revision: 'matrix-revision' },
  catalog: { skills: [{ id: 'qa-skill', name: 'MatrixSkill', agents: [] }] },
  'work-items': {
    work_items: [{ id: 'qa-ticket', title: 'MatrixTicket', scenarios: [] }]
  },
  experiments: page(experiment),
  experimentDetail: { ...experiment, items: [], meta: {} }
}
function stream(key) {
  const type = key.slice(0, -3)
  const prefix = { agent: 'Run', team: 'TeamRun', workflow: 'Workflow' }[type]
  const body = ['Started', 'Completed']
    .map((suffix) => {
      const event = prefix + suffix
      const record = {
        event,
        run_id: run.run_id,
        session_id: run.session_id,
        [type + '_id']: 'qa-' + type,
        created_at: 1700000000,
        nested_depth: 0,
        content: suffix === 'Completed' ? 'MatrixReply' : ''
      }
      return 'event: ' + event + '\ndata: ' + JSON.stringify(record) + '\n\n'
    })
    .join('')
  return { status: 200, contentType: 'text/event-stream', body }
}
export function reply(key, url, scenario) {
  if (scenario === 'configured' && key === 'config')
    return { status: 200, json: { ...config, available_models: [model] } }
  if (scenario === 'unsupported')
    return { status: 501, json: { detail: { code: 'unsupported_operation' } } }
  if (scenario === 'restricted')
    return { status: 403, json: { detail: 'Synthetic denial' } }
  if (scenario === 'invalid')
    return { status: 200, json: { data: 'invalid', meta: {} } }
  if (['agentRun', 'teamRun', 'workflowRun'].includes(key)) return stream(key)
  if (
    key === 'sessions' &&
    ['team', 'agent'].includes(url.searchParams.get('type'))
  )
    return { status: 200, json: page() }
  if (key === 'runDetail' && url.pathname.endsWith('/qa-baseline'))
    return {
      status: 200,
      json: { ...run, run_id: 'qa-baseline', run_index: 0 }
    }
  if (key === 'runDetail' && scenario === 'unverified') {
    const incomplete = { ...run }
    delete incomplete.session_id
    return { status: 200, json: incomplete }
  }
  if (!Object.hasOwn(success, key)) return { status: 404, json: {} }
  return { status: 200, json: success[key] }
}
