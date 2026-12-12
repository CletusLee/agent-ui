import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  delta,
  duration,
  durationLabel,
  tokens,
  pairSteps,
  matchesRun,
  publicText,
  toolCalls
} from '../src/components/runs/compare.ts'

test('CP-RUN.01 requires a complete parent identity for all three component types', () => {
  for (const type of ['agent', 'team', 'workflow']) {
    const expected = {
      db: 'main',
      type,
      component: 'delivery',
      session: 'sample',
      run: '052'
    }
    const r = {
      run_id: '052',
      session_id: 'sample',
      [type + '_id']: 'delivery'
    }
    assert.ok(matchesRun(r, expected))
    assert.ok(matchesRun({ ...r, db_id: 'main' }, expected))
    for (const patch of [
      { db_id: 'archive' },
      { parent_run_id: 'parent' },
      { session_id: undefined },
      { run_id: '048' },
      { [type + '_id']: 'other' }
    ]) {
      assert.equal(matchesRun({ ...r, ...patch }, expected), false)
    }
  }
})

test('CP-RUN.01 verifies a completed native workflow from its two persisted root events', () => {
  const target = {
    db: 'main',
    type: 'workflow',
    component: 'review',
    session: 's',
    run: 'b'
  }
  const root = {
    run_id: 'b',
    session_id: 's',
    workflow_id: 'review',
    nested_depth: 0
  }
  const start = { ...root, event: 'WorkflowStarted' }
  const finish = { ...root, event: 'WorkflowCompleted' }
  const member = { ...root, run_id: 'member', event: 'RunCompleted' }
  const detail = {
    run_id: 'b',
    workflow_id: 'review',
    status: 'COMPLETED',
    events: [start, member, finish]
  }
  assert.ok(matchesRun(detail, target))
  assert.ok(
    matchesRun(
      { ...detail, events: [start, { ...finish, db_id: 'main' }] },
      target
    )
  )
  for (const change of [
    { session_id: 'foreign' },
    { session_id: '' },
    { session_id: null },
    { session_id: undefined },
    { parent_run_id: 'other' },
    { db_id: 'foreign' },
    { workflow_id: 'other' },
    { run_id: 'other' },
    { status: 'ERROR' }
  ])
    assert.equal(matchesRun({ ...detail, ...change }, target), false)
  for (const bad of [
    undefined,
    null,
    [],
    {},
    [start],
    [finish],
    [finish, start],
    [start, start, finish],
    [start, finish, finish],
    [start, member],
    [start, { ...root, event: 'WorkflowError' }, finish],
    [start, { ...finish, nested_depth: 1 }],
    [start, { ...finish, nested_depth: undefined }],
    [start, { ...finish, run_id: 'other' }],
    [{ ...start, session_id: 'other' }, finish],
    [start, { ...finish, session_id: undefined }],
    [start, { ...finish, workflow_id: 'other' }],
    [start, { ...finish, parent_run_id: 'foreign' }],
    [{ ...start, db_id: 'foreign' }, finish]
  ])
    assert.equal(matchesRun({ ...detail, events: bad }, target), false)
  assert.equal(matchesRun(detail, { ...target, db: '' }), false)
  for (const type of ['agent', 'team']) {
    const other = { ...detail, [type + '_id']: 'review' }
    assert.equal(matchesRun(other, { ...target, type }), false)
  }
})

test('CP-RUN.02 normalizes compatible durations, preserves zero and refuses invalid metrics', () => {
  const a = { metrics: { duration_seconds: 16, total_tokens: 8240 } }
  const b = { duration_ms: 38000 }
  assert.equal(delta(duration(a), duration(b), ' s'), '+22 s')
  assert.equal(delta(tokens(a), tokens(b)), 'Unavailable')
  assert.equal(
    delta(tokens(a), tokens({ metrics: { total_tokens: 0 } })),
    '-8,240'
  )
  assert.equal(
    delta(duration({ duration_ms: 0 }), duration({ duration_seconds: 0 })),
    '0'
  )
  assert.equal(duration({ duration_seconds: 1, duration_ms: 10 }), undefined)
  assert.equal(duration({ duration_ms: -1 }), undefined)
  assert.match(durationLabel({ duration: 0 }), /unit unknown/)
  assert.equal(tokens({ metrics: { total_tokens: NaN } }), undefined)
  assert.equal(
    delta(duration({ duration_ms: 1.2 }), duration({ duration_ms: 1.3 }), ' s'),
    '+0.0001 s'
  )
})

test('CP-RUN.02 only public tool and I/O fields survive projection', () => {
  const raw = {
    name: 'verify',
    success: false,
    tool_args: { secret: 'hidden' },
    result: { secret: 'hidden' },
    code: 'timeout',
    prompt: 'hidden'
  }
  assert.deepEqual(toolCalls([raw]), ['verify · Failed'])
  assert.deepEqual(JSON.parse(publicText(raw)), { code: 'timeout' })
  assert.equal(publicText({ authorization: 'hidden' }), undefined)
  assert.deepEqual(toolCalls([]), [])
})

test('CP-RUN.03 matches by ancestor IDs even if branches and attempts change order', () => {
  const branch = (step_id, seconds) => ({
    step_id,
    steps: [{ step_id: 'verify', duration_seconds: seconds }]
  })
  const attempt = (n) => ({ step_id: 'retry', attempt: n })
  const a = {
    step_results: [
      branch('one', 9),
      branch('two', 4),
      attempt(1),
      attempt(2),
      { step_id: 'removed' }
    ]
  }
  const b = {
    step_results: [
      branch('two', 2),
      branch('one', 30),
      attempt(2),
      attempt(1),
      { step_id: 'new' }
    ]
  }
  const rows = pairSteps(a, b)
  assert.equal(
    delta(duration(rows[1].left.step), duration(rows[1].right.step), ' s'),
    '+21 s'
  )
  assert.equal(rows[4].right.step.attempt, 1)
  assert.deepEqual(
    rows.slice(-2).map((r) => r.state),
    ['A only', 'B only']
  )
  assert.ok(
    pairSteps(a, { ...b, workflow_version: 'other' }).every((r) =>
      r.state.startsWith('Unpaired')
    )
  )
})

test('CP-RUN.03 duplicate parents, missing IDs and uncertain retries do not yield a delta', () => {
  const nested = { step_id: 'parallel', steps: [{ step_id: 'verify' }] }
  const a = {
    step_results: [
      nested,
      nested,
      { step_name: 'v' },
      { step_id: 'retry', attempt: 1 }
    ]
  }
  const b = { step_results: [nested, { step_name: 'v' }, { step_id: 'retry' }] }
  assert.ok(pairSteps(a, b).every((r) => r.state.startsWith('Unpaired')))
  assert.ok(pairSteps(undefined, b).every((r) => r.state === 'Unpaired B'))
})
