// node --experimental-strip-types --test tests/compare-regression.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { pairSteps } from '../src/components/runs/compare.ts'
import {
  containsToken,
  projectEntry,
  difference
} from '../src/control/configDiff.ts'

const run = (fields, step) => ({
  ...fields,
  step_results: [
    {
      step_id: 'gate',
      duration_seconds: 5,
      steps: [{ step_id: 'verify', duration_seconds: 3 }],
      ...step
    }
  ]
})

function expectUnpaired(left, right) {
  const rows = pairSteps(left, right)
  assert.deepEqual(rows.map((row) => row.state).sort(), [
    'Unpaired A',
    'Unpaired A',
    'Unpaired B',
    'Unpaired B'
  ])
}

test('CP-RUN.03 a matching version must not mask a conflicting workflow revision', () => {
  expectUnpaired(
    run({ workflow_version: '1', workflow_revision: 'rev-a' }),
    run({ workflow_version: '1', workflow_revision: 'rev-b' })
  )
})

test('CP-RUN.03 inconsistent retry evidence also blocks child deltas', () => {
  expectUnpaired(
    run({}, { attempt: 1, attempt_number: 2 }),
    run({}, { attempt: 1, attempt_number: 1 })
  )
})

test('CP-RUN.03 a retry index and an attempt number have no proven common origin', () => {
  expectUnpaired(run({}, { retry_index: 1 }), run({}, { attempt_number: 1 }))
})

test('CP-RUN.03 absent or truncated child lists do not prove a single-sided step', () => {
  for (const step of [
    { steps: undefined },
    { steps: [], steps_truncated: true }
  ]) {
    const a = run({})
    const b = run({}, step)
    assert.deepEqual(
      pairSteps(a, b).map((r) => r.state),
      ['Paired', 'Unpaired A']
    )
    assert.deepEqual(
      pairSteps(b, a).map((r) => r.state),
      ['Paired', 'Unpaired B']
    )
  }
  assert.deepEqual(
    pairSteps(run({}), run({}, { steps: [] })).map((r) => r.state),
    ['Paired', 'A only']
  )
})

test('CP-RUN.03 reject malformed or incomplete alignment evidence', () => {
  expectUnpaired(run({ workflow_version: { value: 1 } }), run({}))
  expectUnpaired(run({ step_results_truncated: true }), run({}))
})

function workflow(step) {
  return projectEntry(
    { kind: 'workflows', id: 'release' },
    {
      id: 'release',
      steps: [{ type: 'agent', agent_id: 'validator', ...step }]
    },
    { agents: [{ id: 'validator' }], teams: [], workflows: [] }
  )
}

test('CP-DIFF.02 a label equal to an ID must not substitute for missing identity', () => {
  const a = workflow({ id: 'check', name: 'check' })
  const b = workflow({ name: 'check' })
  const row = difference(a, b).rows.find((r) => r.label === 'Steps in order')
  assert.notEqual(row.state, 'Same')
})

test('CP-DIFF.02 workflow identity comparisons must not depend on display delimiters', () => {
  const a = workflow({ id: 'alpha', name: 'beta · gamma' })
  const b = workflow({ id: 'alpha · beta', name: 'gamma' })
  const row = difference(a, b).rows.find((r) => r.label === 'Steps in order')
  assert.equal(row.state, 'Different')
  assert.notDeepEqual(row.left, row.right)
})

test('CP-DIFF.02 missing labels stay unknown unless other visible evidence differs', () => {
  const compare = (left, right) =>
    difference(workflow(left), workflow(right)).rows.find(
      (r) => r.label === 'Steps in order'
    ).state
  assert.equal(
    compare({ id: 'check', name: 'Check' }, { id: 'check' }),
    'Unknown'
  )
  assert.equal(
    compare({ id: 'check', name: 'Check' }, { id: 'deploy' }),
    'Different'
  )
})

test('CP-DIFF.01 reject echoes of a token even when JSON would escape it', () => {
  for (const token of ['val"ue', 'val\\ue']) {
    const entry = workflow({ name: 'leaked ' + token })
    assert.equal(containsToken({ entries: [entry] }, token), true)
    assert.equal(containsToken({ entries: [entry] }, 'other'), false)
  }
})
