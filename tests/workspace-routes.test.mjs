import test from 'node:test'
import assert from 'node:assert/strict'
import {
  getCanonicalViewQuery,
  workspaceTarget,
  ROUTE_QUERY_RESET
} from '../src/control/workspaceRoutes.ts'

test('search destinations retain only keys for the selected workspace', () => {
  const params = new URLSearchParams({
    view: 'runs',
    db_id: 'main',
    session_id: 's',
    run_id: 'a&agent=x',
    exact_record: '1',
    trace_id: 'old',
    agent: 'ignored',
    shared_view: '1',
    metrics_relative: 'last7',
    endpoint: 'untrusted'
  })
  const target = workspaceTarget(params)
  assert.deepEqual(Object.fromEntries(target), {
    view: 'runs',
    db_id: 'main',
    session_id: 's',
    run_id: 'a&agent=x',
    exact_record: '1'
  })
  for (const view of ['unknown', 'constructor', '__proto__', '']) {
    params.set('view', view)
    assert.equal(workspaceTarget(params), null)
  }
})

test('leaving Runs clears pending session selection, saved filters and record flags', () => {
  const before = {
    ...ROUTE_QUERY_RESET,
    view: 'runs',
    db_id: 'main',
    runs_pick: '1',
    component_id: 'release',
    runs_status: 'ERROR',
    session_id: 's',
    run_id: 'r',
    exact_record: '1'
  }
  assert.deepEqual(getCanonicalViewQuery('runs', before), before)
  assert.deepEqual(getCanonicalViewQuery('overview', before), {
    ...ROUTE_QUERY_RESET,
    view: 'overview',
    overview_db: 'main'
  })
})

test('directory navigation keeps only compatible component selections', () => {
  const workflow = {
    ...ROUTE_QUERY_RESET,
    view: 'workflows',
    factory_kind: 'workflow',
    factory_id: 'draft'
  }
  const agent = {
    ...ROUTE_QUERY_RESET,
    view: 'agents',
    factory_kind: 'agent',
    factory_id: 'writer',
    factory_return_team: 'editors'
  }
  for (const [target, source] of [
    ['agents', workflow],
    ['workflows', agent]
  ]) {
    assert.equal(getCanonicalViewQuery(target, source).factory_id, null)
    assert.equal(
      getCanonicalViewQuery(target, { ...source, factory_kind: null })
        .factory_id,
      null
    )
    assert.deepEqual(getCanonicalViewQuery(source.view, source), source)
  }
  assert.equal(
    getCanonicalViewQuery('agents', { ...agent, factory_kind: null })
      .factory_id,
    'writer'
  )
})

test('sidebar switches do not reuse a run across different kinds of sessions', () => {
  for (const from of ['runs', 'workflows', 'chat']) {
    const before = {
      ...ROUTE_QUERY_RESET,
      view: from,
      db_id: 'db',
      run_id: 'run',
      session_id: 'session'
    }
    for (const view of ['runs', 'workflows', 'chat']) {
      const query = getCanonicalViewQuery(view, before)
      assert.equal(query.run_id, from === view ? 'run' : null)
      if (from !== view) assert.equal(query.session_id, null)
    }
  }
})
