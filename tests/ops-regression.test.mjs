import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import * as routes from '../src/api/routes.ts'
import * as events from '../src/control/events.ts'
// Compile the real readers so the only behavior stubbed is workspaceFetch.
// Node strip-types alone does not resolve Next aliases or parameter properties.
const imports = {
  './routes': routes,
  '@/api/routes': routes,
  '@/control/events': events,
  sonner: {}
}
function load(path) {
  const source = readFileSync(new URL('../' + path, import.meta.url), 'utf8')
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022
    }
  }).outputText
  const api = {}
  Function(
    'require',
    'exports',
    js
  )((key) => {
    if (!(key in imports)) throw Error('No such dependency ' + key)
    return imports[key]
  }, api)
  return api
}
const origin = 'https://example.invalid'
const responses = new Map()
const calls = []
imports['@/control/transport'] = {
  workspaceFetch: async (url, init) => {
    assert.equal(init.method ?? 'GET', 'GET')
    const path = new URL(url).pathname
    calls.push(path)
    if (!responses.has(path)) throw Error('unexpected path ' + path)
    const source = responses.get(path)
    if (source instanceof Response) return source.clone()
    return typeof source === 'string'
      ? new Response(source)
      : Response.json(source)
  }
}
const api = (imports['@/api/os'] = load('src/api/os.ts'))
const system = load('src/components/system/systemReads.ts')
const { readRecentActivity } = load('src/components/overview/recentActivity.ts')
const signal = new AbortController().signal
const base = { db: 'main', queue: {}, approvals: {}, history: {} }

const makePage = (data, meta = {}) => ({
  data,
  meta: {
    page: 1,
    limit: 10,
    total_pages: 1,
    total_count: data.length,
    ...meta
  }
})

test('AgentOS empty parent IDs identify root runs across all readers', async () => {
  const run = { run_id: 'r', parent_run_id: '', status: 'COMPLETED' }
  responses.set('/sessions/a/runs', [run])
  responses.set('/sessions/a/runs/r', run)
  responses.set('/sessions/a/run-previews', [run])
  assert.deepEqual(await api.getSessionRunsAPI(origin, 'agent', 'a'), [run])
  assert.deepEqual(await api.getSessionRunAPI(origin, 'agent', 'a', 'r'), run)
  const [preview] = await api.getSessionRunPreviewsAPI(origin, 'agent', 'a')
  assert.equal(preview.parentRunId, undefined)
  for (const parent_run_id of [' ', '..', 0, false]) {
    responses.set('/sessions/a/runs', [{ ...run, parent_run_id }])
    await assert.rejects(api.getSessionRunsAPI(origin, 'agent', 'a'), /Unexpected run list/)
  }
})

test('CP-SEARCH.03 malformed Trace and Run status are rejected only by the matching readers', async () => {
  const malformed = { status: { private: secret } }
  responses.set('/traces', makePage([{ trace_id: 't', ...malformed }]))
  responses.set('/traces/t', { trace_id: 't', ...malformed })
  responses.set('/sessions/a/runs', [{ run_id: 'r', ...malformed }])
  responses.set('/sessions/a/runs/r', { run_id: 'r', ...malformed })
  await assert.rejects(
    api.getTracesAPI(origin, { page: 1, limit: 10 }),
    /Unexpected trace list/
  )
  await assert.rejects(
    api.getTraceDetailsAPI(origin, 't'),
    /Unexpected trace record/
  )
  await assert.rejects(
    api.getSessionRunsAPI(origin, 'agent', 'a'),
    /Unexpected run list/
  )
  await assert.rejects(
    api.getSessionRunAPI(origin, 'agent', 'a', 'r'),
    /Unexpected run record/
  )
  const config = { id: 'validator', name: 'Check', status: { enabled: true } }
  responses.set('/agents/validator', config)
  responses.set('/knowledge/config', config)
  assert.deepEqual(
    await api.getAgentRuntimeDetailsAPI(origin, 'validator'),
    config
  )
  assert.deepEqual(await api.getKnowledgeConfigAPI(origin), config)
})
const secret = 'private-fixture-field'
const jobs = (page = 1) => api.getQueueJobsAPI(origin, page, '', signal)
const approvals = (page = 1) =>
  system.getSystemApprovals(origin, { page, status: 'pending' }, '', signal)
const recent = () => readRecentActivity(origin, 'main', '', signal)

test('CP-OPS.01 rejects wrong pages, malformed totals and duplicate identities', async () => {
  const row = { id: 'entry' }
  for (const [path, read] of [
    ['/queue/jobs', jobs],
    ['/approvals', approvals]
  ]) {
    for (const record of [null, {}, { id: ' ' }, { id: '..' }, { id: 3 }]) {
      responses.set(path, makePage([record]))
      await assert.rejects(read(), /identity/)
    }
    responses.set(path, makePage([row, row]))
    await assert.rejects(read(), /identity/)
    for (const meta of [
      { page: 2 },
      { page: 0 },
      { total_pages: 0 },
      { total_pages: 2 },
      { total_pages: 2.5 },
      { limit: -1 },
      { total_count: 0 },
      { total_count: secret }
    ]) {
      responses.set(path, makePage([row], meta))
      await assert.rejects(read(), /pagination/)
    }
    responses.set(
      path,
      makePage([row], { page: 2, total_pages: 2, total_count: 11 })
    )
    const result = await read(2)
    assert.equal(result.meta?.page ?? result.page, 2)
    responses.set(path, makePage([], { total_pages: 0 }))
    const empty = await read()
    assert.deepEqual(empty.data ?? empty.records, [])
  }
  responses.set('/approvals', { data: [] })
  assert.equal((await approvals()).totalCount, undefined)
})

test('CP-OPS.01 limits the sample before validation and rejects ambiguous session identities', async () => {
  const row = {
    session_id: 'session',
    session_type: 'agent',
    agent_id: 'owner',
    db_id: 'main'
  }
  for (const data of [
    [{}],
    [row, row],
    [{ ...row, session_id: '..' }],
    [{ ...row, db_id: 'other' }]
  ]) {
    responses.set('/sessions', makePage(data))
    await assert.rejects(recent(), /identity|mismatch/)
  }
  const rows = Array.from({ length: 6 }, (_, i) => ({
    ...row,
    session_id: 'session-' + i
  }))
  responses.set('/sessions', makePage(rows))
  for (const entry of rows)
    responses.set('/sessions/' + entry.session_id + '/run-previews', [])
  const start = calls.length
  assert.equal((await recent()).length, 5)
  assert.equal(calls.length - start, 6)
  assert.ok(!calls.includes('/sessions/session-5/run-previews'))
})

test('CP-OPS.02 a malformed newer row cannot promote an old failed parent', async () => {
  const session = { session_type: 'workflow', workflow_id: 'release' }
  responses.set(
    '/sessions',
    makePage(['a', 'b'].map((session_id) => ({ ...session, session_id })))
  )
  responses.set('/sessions/b/run-previews', [
    { run_id: 'other', status: 'PAUSED' }
  ])
  const old = { run_id: 'old', status: 'FAILED', created_at: 1 }
  const fresh = { run_id: 'new', status: 'COMPLETED', created_at: 2 }
  for (const invalid of [
    null,
    { ...fresh, run_id: undefined },
    { ...fresh, run_id: 'old' },
    { ...fresh, session_id: 'wrong' },
    { ...fresh, db_id: 'other' },
    { ...fresh, parent_run_id: 123 },
    { ...fresh, workflow_id: 12 }
  ]) {
    responses.set('/sessions/a/run-previews', [old, invalid])
    const data = await recent()
    assert.equal(data[0].runError, true)
    assert.equal(data[0].run, undefined)
    const eventsList = events.buildEvents({
      ...base,
      activity: { data, retry() {} }
    })
    assert.deepEqual(
      eventsList.map((e) => e.kind),
      ['Source unavailable', 'Run paused']
    )
  }
  responses.set('/sessions/a/run-previews', [old, fresh])
  assert.equal((await recent())[0].run.runId, 'new')
})

test('CP-OPS.02 parser errors and HTTP failures cannot include the raw body or status text', async () => {
  for (const [path, read] of [
    ['/approvals', approvals],
    ['/queue/jobs', jobs],
    ['/queue/stats', () => api.getQueueStatsAPI(origin)],
    ['/schedules', () => system.getSystemSchedules(origin, 1, undefined, '')],
    [
      '/schedules/daily/runs',
      () => system.getSystemScheduleRuns(origin, 'daily', '')
    ],
    ['/sessions', recent],
    [
      '/sessions',
      () => api.getAllSessionsAPI(origin, 'agent', 'owner', 'main')
    ],
    [
      '/sessions/a/run-previews',
      () => api.getSessionRunPreviewsAPI(origin, 'agent', 'a', 'main')
    ],
    [
      '/sessions/a/runs',
      () => api.getSessionRunsPageAPI(origin, 'agent', 'a', 'main')
    ],
    [
      '/sessions/a/runs/run',
      () => api.getSessionRunAPI(origin, 'agent', 'a', 'run', 'main')
    ]
  ]) {
    responses.set(path, secret)
    await assert.rejects(
      read(),
      (error) =>
        error instanceof api.AgentOSReadError &&
        error.message === 'AgentOS returned invalid JSON.'
    )
    responses.set(
      path,
      new Response(secret, { status: 403, statusText: secret })
    )
    await assert.rejects(read(), (error) => {
      assert.ok(
        error instanceof api.AgentOSReadError ||
          error instanceof system.SystemReadError
      )
      assert.ok(error.httpStatus === 403 || error.message.includes('403'))
      assert.ok(!error.message.includes(secret))
      return true
    })
  }
})

test('CP-OPS.03 malformed explicit DB cannot be inferred, and Queue projections exclude private fields', async () => {
  responses.set(
    '/approvals',
    makePage([
      { id: '1', session_id: 's', run_id: 'r', agent_id: 'a', db_id: 42 }
    ])
  )
  const [record] = (await approvals()).records
  assert.equal(
    system.runHref(record.target, record.sessionId, record.runId, 'main'),
    undefined
  )
  responses.set(
    '/queue/jobs',
    makePage(
      [
        {
          id: 'job',
          status: 'queued',
          payload: secret,
          error: secret,
          session_id: secret,
          user_id: secret
        }
      ],
      { search_time_ms: secret }
    )
  )
  const result = await jobs()
  assert.equal(result.data[0].status, 'queued')
  assert.ok(!JSON.stringify(result).includes(secret))
})

test('CP-OPS.03 history must belong to its schedule and conflicting targets block Run links', async () => {
  const target = { type: 'workflow', id: 'release' }
  const schedule = { id: 'daily', target }
  const read = (overrides) => {
    responses.set(
      '/schedules/daily/runs',
      makePage([
        {
          id: 'row',
          schedule_id: 'daily',
          status: 'FAILED',
          session_id: 's',
          run_id: 'r',
          db_id: 'main',
          ...overrides
        }
      ])
    )
    return system.getSystemScheduleRuns(origin, 'daily', '', signal)
  }
  await assert.rejects(read({ schedule_id: 'unrelated' }), /different schedule/)
  for (const [fields, expected] of [
    [{}, target],
    [{ workflow_id: 'release' }, target],
    [{ workflow_id: 'other' }, undefined],
    [{ workflow_id: 'release', agent_id: 'other' }, undefined],
    [{ target_type: 'agent', target_id: 'release' }, undefined]
  ]) {
    const data = (await read(fields)).records
    const [event] = events.buildEvents({
      ...base,
      activity: { retry() {} },
      schedule,
      history: { data }
    })
    assert.equal(event.kind, 'Schedule failed')
    assert.deepEqual(event.related.target, expected)
  }
})

test('CP-DIFF.01 top-level and meta truncation flags mark every config list incomplete', () => {
  const config = { agents: [], teams: [], workflows: [] }
  assert.deepEqual(api.projectConfig(config).incomplete, [])
  for (const flag of ['has_more', 'truncated']) {
    for (const scope of [{ [flag]: true }, { meta: { [flag]: true } }])
      assert.deepEqual(
        api.projectConfig({ ...config, ...scope }).incomplete,
        Object.keys(config)
      )
    assert.deepEqual(
      api.projectConfig({ ...config, meta: { [flag]: false } }).incomplete,
      []
    )
  }
})
