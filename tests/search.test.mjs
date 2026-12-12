import test from 'node:test'
import assert from 'node:assert/strict'
import {
  destination,
  emptyDirectory,
  exactReady,
  keyOf,
  matches,
  modelCatalogId,
  project,
  publish,
  remember,
  sourcesFor,
  switchDatabase,
  verified,
  workspaceItems
} from '../src/search/directory.ts'

const session = {
  type: 'session',
  id: 'session-052',
  componentType: 'workflow',
  component: 'release',
  db: 'main'
}
const run = { ...session, type: 'run', id: '052', session: session.id }
const trace = {
  type: 'trace',
  id: 'trace-1',
  db: 'main',
  run: '052',
  session: session.id
}
const detail = {
  db_id: 'main',
  workflow_id: 'release',
  session_id: session.id,
  run_id: '052'
}
const view = {
  type: 'view',
  id: 'v1',
  name: '驗證失敗',
  db: 'main',
  pinned: true
}
const model = { id: 'model-id', name: '本機驗證', provider: 'example' }

test('CP-SEARCH.01 blank query includes navigation, pinned views and only still-visible recent records', () => {
  const recent = [keyOf(trace), keyOf(run), keyOf(view)]
  const entries = [
    ...workspaceItems,
    run,
    view,
    { ...view, id: 'v2', pinned: false }
  ]
  const list = matches('   ', entries, recent)
  assert.equal(list.length, workspaceItems.length + 2)
  assert.equal(list[0].item.id, 'overview')
  assert.deepEqual(
    list.slice(-2).map((m) => m.group),
    ['Pinned views', 'Recently visited']
  )
  assert.equal(list.at(-1).item.id, '052')
  assert.equal(destination({ type: 'workspace', id: 'external' }), undefined)
})

test('CP-SEARCH.02 rank ID first, then name prefix, then partial name, keeping homonyms and types', () => {
  const rows = [
    { type: 'agent', id: 'agent-1', name: '驗證助手' },
    { type: 'agent', id: 'agent-2', name: '驗證助手' },
    { type: 'workflow', id: 'release', name: '正式驗證' },
    { type: 'team', id: '驗證', name: 'Release team' },
    view
  ]
  const list = matches('驗證', rows, [])
  assert.equal(list.length, 5)
  assert.equal(list[0].item.id, '驗證')
  assert.equal(list.at(-1).item.id, 'release')
  assert.deepEqual(
    list.filter((l) => l.group === 'Agent').map((l) => l.item.id),
    ['agent-1', 'agent-2']
  )
  assert.equal(matches('RELEASE', rows, [])[0].item.id, 'release')
})

test('CP-SEARCH.02 config, runtime and catalog projections retain identifiers but reject arbitrary private fields and echoed credentials', () => {
  const unsafe = {
    prompt: 'private-text',
    description: 'private-text',
    parameters: { name: 'private-text' },
    run_input: 'private-text',
    content: 'private-text',
    token: 'test-secret'
  }
  const config = {
    agents: [
      { id: 'validator', name: '驗證助手', ...unsafe },
      { id: 'bad', name: 'echo test-secret' }
    ],
    teams: [],
    workflows: [],
    available_models: [{ ...model, ...unsafe }]
  }
  const sources = sourcesFor(emptyDirectory, config, 'test-secret')
  assert.equal(sources.agent.items.length, 1)
  assert.equal(sources.model.items[0].catalogId, modelCatalogId(model))
  const tools = project('tool', [
    {
      id: 'verify',
      catalogId: 'agent:validator:0',
      component: 'validator',
      ...unsafe
    }
  ])
  const all = [...Object.values(sources).flatMap((v) => v.items), ...tools]
  assert.doesNotMatch(JSON.stringify(all), /private-text|test-secret/)
  assert.equal(matches('private-text', all, []).length, 0)
  assert.equal(destination(tools[0]).get('catalog_item'), 'agent:validator:0')
  assert.equal(destination(sources.model.items[0]).get('catalog'), 'models')
})

test('CP-SEARCH.02 DB, source revocation and same ID in different sessions remain separate', () => {
  const items = project(
    'run',
    [run, { ...run, session: 'session-048' }, { ...run, db: 'archive' }, run],
    'main'
  )
  assert.equal(items.length, 2)
  assert.notEqual(keyOf(items[0]), keyOf(items[1]))
  assert.deepEqual(project('run', [run]), [])
  const base = publish(
    switchDatabase(emptyDirectory, 'main'),
    'run',
    'ready',
    items,
    '052'
  )
  assert.equal(base.recent.length, 0)
  const visited = remember(base, items[0])
  assert.equal(publish(visited, 'run', 'idle', []), visited)
  for (const status of ['restricted', 'loading', 'error']) {
    const next = publish(visited, 'run', status, items)
    assert.deepEqual(next.sources.run.items, [])
    assert.equal(next.sources.run.status, status)
    assert.deepEqual(next.recent, [])
  }
  const other = switchDatabase(visited, 'archive')
  assert.equal(other.sources.run, undefined)
  assert.deepEqual(other.recent, [])
  assert.equal(emptyDirectory.sources.run, undefined)
})

test('CP-SEARCH.03 require every Run ID field before lookup and reject conflicting or child records', () => {
  assert.ok(exactReady(run, ['main']))
  for (const key of ['id', 'session', 'db', 'component', 'componentType']) {
    assert.equal(exactReady({ ...run, [key]: undefined }, ['main']), false)
  }
  for (const id of ['.', '..', 'test/../other', 'x\\y'])
    assert.equal(exactReady({ ...run, id }, ['main']), false)
  assert.equal(exactReady(run, ['archive']), false)
  assert.ok(verified(run, detail))
  for (const override of [
    { db_id: 'archive' },
    { workflow_id: 'other' },
    { session_id: 'other' },
    { run_id: 'other' },
    { parent_run_id: 'other' },
    { workflow_id: undefined }
  ]) {
    assert.equal(verified(run, { ...detail, ...override }), false)
  }
  const params = destination({ ...run, page: 3 })
  assert.deepEqual(Object.fromEntries(params), {
    view: 'runs',
    db_id: 'main',
    session_type: 'workflow',
    component_id: 'release',
    session_id: session.id,
    runs_page: '3',
    run_id: '052'
  })
  assert.equal(destination({ ...run, session: undefined }), undefined)
})

test('CP-SEARCH.03 trace requires a matching root identity and all supplied filters; routes cannot inject query parameters', () => {
  const response = { ...detail, trace_id: trace.id }
  assert.ok(verified(trace, response))
  for (const override of [
    { db_id: 'archive' },
    { trace_id: 'other' },
    { session_id: 'other' },
    { run_id: 'other' },
    { trace_id: undefined, id: 'span' }
  ]) {
    assert.equal(verified(trace, { ...response, ...override }), false)
  }
  assert.equal(exactReady({ ...trace, db: undefined }, ['main']), false)
  const q = destination({ ...trace, id: 'abc&view=chat' })
  assert.deepEqual(Object.fromEntries(q), {
    view: 'observability',
    observability_view: 'traces',
    db_id: 'main',
    trace_id: 'abc&view=chat',
    trace_run_id: '052',
    trace_session_id: session.id
  })
})
