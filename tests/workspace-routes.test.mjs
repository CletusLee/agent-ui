import test from 'node:test'
import assert from 'node:assert/strict'
import {
  getCanonicalViewQuery,
  workspaceAccess,
  workspaceName,
  savedViewIssue,
  runsIssue,
  chatHistoryIssue,
  workspaceTarget,
  ROUTE_QUERY_RESET
} from '../src/control/workspaceRoutes.ts'

function capabilities(blocked = [], showAll = false, settings = {}) {
  return {
    visible: (key) => showAll || !blocked.includes(key),
    allowed: (key) => !blocked.includes(key),
    reason: (key) => 'Unavailable ' + key,
    status: (key) => settings[key] || 'unknown'
  }
}

test('workspace navigation only hides a parent when all usable children disappear', () => {
  for (const [view, keys] of [
    ['agents', ['agents', 'teams']],
    ['chat', ['agents', 'teams']],
    ['workflows', ['workflows']],
    ['runs', ['sessions', 'runDetail']],
    ['data', ['knowledge', 'knowledgeContent', 'memories', 'learnings', 'files', 'fileList', 'fileSearch']],
    ['observability', ['experiments', 'traces', 'metrics', 'evaluations']],
    ['tools', ['catalog', 'models', 'agentDetail', 'teamDetail']]
  ]) {
    const hidden = capabilities(keys)
    assert.equal(workspaceAccess(view, hidden).visible, false)
    assert.equal(workspaceAccess(view, hidden).allowed, false)
    const expanded = workspaceAccess(view, capabilities(keys, true))
    assert.equal(expanded.visible, true)
    assert.equal(expanded.allowed, false)
    assert.ok(expanded.reason)
    for (const key of keys) {
      const partial = capabilities(keys.filter((other) => key !== other))
      assert.equal(workspaceAccess(view, partial).allowed, true)
      assert.equal(workspaceAccess(view, partial).visible, true)
    }
  }
  for (const view of ['overview', 'system', 'control']) {
    assert.equal(workspaceAccess(view, capabilities(['agents', 'teams'])).allowed, true)
  }
})

test('search and headers omit unavailable features in automatic mode', () => {
  assert.equal(workspaceName('agents', capabilities(['agents'])), 'Teams')
  assert.equal(workspaceName('agents', capabilities(['teams'])), 'Agents')
  assert.equal(workspaceName('tools', capabilities(['catalog'])), 'Tools & Models')
  assert.equal(workspaceName('tools', capabilities(['models', 'catalog'])), 'Tools')
})

test('saved view validation blocks only its own unsupported sources', () => {
  const caps = capabilities(['teams', 'metrics'], true)
  const runs = { view: 'runs', session_type: 'team' }
  assert.equal(savedViewIssue(runs, caps), 'Unavailable teams')
  assert.equal(savedViewIssue({ ...runs, session_type: 'agent' }, caps), undefined)
  const metrics = { view: 'observability', observability_view: 'metrics' }
  assert.equal(savedViewIssue(metrics, caps), 'Unavailable metrics')
  assert.equal(savedViewIssue({ ...metrics, observability_view: 'traces' }, caps), undefined)
})

test('an exact Run link stays available when the session directory is unsupported', () => {
  const caps = capabilities(['sessions'])
  const query = new URLSearchParams('view=runs&component_id=writer&session_id=s')
  assert.match(runsIssue(query, caps), /Find Run ID/)
  query.set('run_id', 'r')
  assert.equal(runsIssue(query, caps), undefined)
  const noDb = capabilities([], false, { sessions: 'notConfigured', runDetail: 'notConfigured' })
  assert.equal(runsIssue(query, noDb), 'Unavailable sessions')
})

test('live chat can explain missing history without inferring it from unknown status', () => {
  assert.equal(chatHistoryIssue(capabilities()), undefined)
  for (const key of ['history', 'sessions']) {
    for (const caps of [capabilities([key]), capabilities([], false, { [key]: 'notConfigured' })]) {
      assert.ok(chatHistoryIssue(caps))
      assert.equal(workspaceAccess('chat', caps).allowed, true)
    }
  }
})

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
