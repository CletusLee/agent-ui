// node --experimental-strip-types --test tests/saved-views.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  conditionsFrom,
  describe,
  destination,
  duplicate,
  parseConditions,
  parseViews,
  share,
  sharedParams,
  targetProblem,
  validName
} from '../src/views/conditions.ts'

const runs = {
  view: 'runs',
  db_id: 'main',
  session_type: 'workflow',
  component_id: 'release',
  runs_status: 'ERROR'
}
const traces = {
  view: 'observability',
  db_id: 'main',
  observability_view: 'traces',
  trace_status: 'ERROR'
}
const metrics = {
  view: 'observability',
  db_id: 'main',
  observability_view: 'metrics'
}
const fixed = {
  ...metrics,
  metrics_start: '2026-12-06',
  metrics_end: '2026-12-12'
}
const relative = { ...metrics, metrics_relative: 'last7' }
const item = {
  id: 'one',
  connectionId: 'prod',
  pinned: true,
  name: '驗證失敗',
  conditions: runs
}
const raw = (views) => JSON.stringify({ version: 1, views })

test('CP-VIEW.01 captures the applied filter whitelist, excluding details and paging', () => {
  const excluded = {
    session_id: 'private',
    run_id: 'private',
    trace_id: 'private',
    runs_page: '3',
    trace_page: '4',
    metrics_table: 'private',
    trace_run_id: 'private',
    trace_session_id: 'private',
    before_run_index: '5',
    search: 'private',
    endpoint: 'https://example.invalid',
    token: 'private'
  }
  for (const c of [runs, traces, fixed]) {
    const safe = conditionsFrom(new URLSearchParams({ ...c, ...excluded }))
    assert.deepEqual(safe, c)
    assert.doesNotMatch(describe(safe), /private/)
  }
  assert.match(describe(runs), /workflow.*release.*ERROR/)
  assert.equal(
    conditionsFrom(
      new URLSearchParams({ ...runs, runs_status: 'NOT_A_STATUS' })
    ),
    null
  )
  assert.equal(
    conditionsFrom(new URLSearchParams({ ...traces, trace_status: 'FAILED' })),
    null
  )
  assert.equal(
    conditionsFrom(
      new URLSearchParams({
        ...runs,
        runs_created_after: '2026-04-31T11:00:00Z'
      })
    ),
    null
  )
  assert.equal(
    conditionsFrom(
      new URLSearchParams({
        ...runs,
        runs_created_after: '2026-12-10T11:00:00Z',
        runs_created_before: '2026-12-10T10:00:00Z'
      })
    ),
    null
  )
  assert.equal(
    conditionsFrom(
      new URLSearchParams({ ...fixed, metrics_start: '2026-12-31' })
    ),
    null
  )
})

test('CP-VIEW.01 fixed UTC dates and last seven days agree before midnight then diverge', () => {
  const before = new Date('2026-12-12T23:59:59Z')
  const after = new Date('2026-12-13T00:00:00Z')
  assert.deepEqual(
    conditionsFrom(new URLSearchParams(metrics), 'fixed', before),
    fixed
  )
  assert.deepEqual(
    conditionsFrom(new URLSearchParams(fixed), 'last7', before),
    relative
  )
  assert.deepEqual(Object.fromEntries(destination(relative, before)), fixed)
  assert.deepEqual(Object.fromEntries(destination(relative, after)), {
    ...metrics,
    metrics_start: '2026-12-07',
    metrics_end: '2026-12-13'
  })
  assert.deepEqual(Object.fromEntries(destination(fixed, after)), fixed)
  assert.equal(parseConditions({ ...fixed, metrics_relative: 'last7' }), null)
})

test('CP-VIEW.02 versioned data rejects extra keys, unsupported conditions, damaged storage and duplicate IDs', () => {
  assert.deepEqual(parseViews(raw([item])), [item])
  for (const value of [
    '{',
    'null',
    '{"version":10,"views":[]}',
    raw([null]),
    raw([item, item]),
    raw([{ ...item, url: 'https://example.invalid' }]),
    raw([{ ...item, conditions: { ...runs, run_id: 'private' } }]),
    raw([{ ...item, conditions: { ...runs, runs_status: 'bad' } }]),
    raw([{ ...item, conditions: { ...runs, component_id: '..' } }]),
    raw([{ ...item, conditions: metrics }])
  ])
    assert.throws(() => parseViews(value))
  assert.equal(validName('https://example.invalid/token'), false)
  assert.equal(validName('Bearer secret'), false)
  assert.equal(validName('<strong>text only</strong>'), true)
})

test('CP-VIEW.02 matching names are scoped by connection ID, never silently overwritten', () => {
  const a = { ...item, name: 'Review' }
  assert.equal(duplicate([a], 'prod', 'review'), true)
  assert.equal(duplicate([a], 'prod', 'review', 'one'), false)
  assert.equal(duplicate([a], 'other', 'review'), false)
  assert.throws(() => parseViews(raw([a, { ...a, id: 'two', name: 'review' }])))
  assert.equal(
    parseViews(raw([a, { ...a, id: 'two', connectionId: 'other' }])).length,
    2
  )
})

test('CP-VIEW.03 verify DB and component type/ID before starting at the first page', () => {
  const config = {
    session_db_ids: ['main'],
    agents: [{ id: 'release' }],
    teams: [],
    workflows: [{ id: 'release' }]
  }
  assert.equal(targetProblem(runs, config), undefined)
  assert.match(targetProblem(runs), /Connect/)
  assert.match(targetProblem(runs, { ...config, workflows: [] }), /Component/)
  assert.match(
    targetProblem(runs, {
      ...config,
      workflows: [{ id: 'release' }, { id: 'release' }]
    }),
    /Component/
  )
  assert.match(
    targetProblem(runs, { ...config, session_db_ids: [] }),
    /Database/
  )
  const dated = {
    ...runs,
    runs_created_after: '2026-12-12T00:00:00.000Z',
    runs_created_before: '2026-12-12T23:00:00.000Z'
  }
  assert.deepEqual(Object.fromEntries(destination(dated)), {
    ...dated,
    runs_pick: '1'
  })
  assert.deepEqual(Object.fromEntries(destination(traces)), traces)
})

test('CP-VIEW.03 share only public filters and reject injected identities or unsupported parameters', () => {
  for (const c of [runs, traces, fixed, relative]) {
    const params = share(c)
    assert.equal(sharedParams(params).toString(), params.toString())
    assert.doesNotMatch(
      params.toString(),
      /main|release|component_id|session_type|db_id|connectionId|one|prod/
    )
    for (const extra of [
      'db_id=main',
      'session_id=foo',
      'token=secret',
      'component_id=release',
      'view=runs',
      'shared_view=1'
    ])
      assert.equal(
        sharedParams(new URLSearchParams(params + '&' + extra)),
        null
      )
  }
  assert.deepEqual(Object.fromEntries(share(runs)), {
    view: 'runs',
    runs_status: 'ERROR',
    shared_view: '1'
  })
  assert.equal(
    sharedParams(
      new URLSearchParams(
        'shared_view=1&view=observability&observability_view=metrics'
      )
    ),
    null
  )
  assert.equal(
    sharedParams(
      new URLSearchParams('shared_view=1&view=runs&runs_status=bogus')
    ),
    null
  )
})
