// node --experimental-strip-types --test tests/config-diff.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  covers,
  difference,
  impact,
  keyOf,
  projectEntry,
  reverseIndex,
  visibleComponents
} from '../src/control/configDiff.ts'

const config = {
  agents: [
    { id: 'verify', name: 'Reviewer' },
    { id: 'secondary', name: 'Reviewer' }
  ],
  teams: [{ id: 'release' }, { id: 'secondary' }],
  workflows: [{ id: 'release' }]
}
function project(kind, id, raw) {
  return projectEntry({ kind, id }, { id, name: 'Public', ...raw }, config)
}
const agent = (raw) => project('agents', 'verify', raw)
const team = (raw) => project('teams', 'release', raw)
const workflow = (steps) => project('workflows', 'release', { steps })
const states = (a, b) =>
  Object.fromEntries(difference(a, b).rows.map((row) => [row.label, row.state]))

test('CP-DIFF.01 selected scope strips source fields, invalid IDs and duplicates', () => {
  const { components, gaps } = visibleComponents(
    {
      ...config,
      incomplete: ['agents'],
      agents: [
        { id: '..' },
        { id: ' ' },
        { id: 'echo-secret' },
        { id: 'verify' },
        { id: 'verify' },
        { id: 'good', name: 'Public', description: 'private' }
      ]
    },
    'agents',
    'secret'
  )
  assert.deepEqual(components, [{ kind: 'agents', id: 'good', name: 'Public' }])
  assert.equal(gaps.length, 2)
  assert.deepEqual(
    visibleComponents(config, 'all', 'secret').components.map(keyOf),
    [
      'agent/verify',
      'agent/secondary',
      'team/release',
      'team/secondary',
      'workflow/release'
    ]
  )
})

test('CP-DIFF.01 snapshots contain projections only and never retain a raw reference', () => {
  const raw = {
    model: { id: 'Model A', provider: 'Runtime', api_key: 'private' },
    system_message: 'private',
    tools: {
      tools: [
        { name: 'verify', parameters: { x: 'private' }, description: 'private' }
      ]
    },
    content: 'private',
    token: 'private'
  }
  const a = agent(raw)
  const b = team({ members: [{ id: 'verify', instructions: 'private' }] })
  const w = workflow([
    { type: 'team', name: 'Gate', team: { id: 'release', input: 'private' } }
  ])
  raw.model.id = 'private'
  raw.tools.tools[0].name = 'private'
  assert.doesNotMatch(JSON.stringify([a, b, w]), /private/)
  assert.equal(a.model, 'Model A')
  assert.equal(a.tools[0].label, 'verify')
})

test('CP-DIFF.02 Model A/B differs, verify is shared, its version remains unknown', () => {
  const a = agent({
    model: { model: 'Model A' },
    tools: [{ name: 'verify', version: 'v3' }]
  })
  const b = agent({
    model: { id: 'Model B' },
    tools: { tools: [{ name: 'verify' }] }
  })
  assert.deepEqual(states(a, b), {
    Name: 'Same',
    'Model ID': 'Different',
    Provider: 'Unknown',
    Tools: 'Same',
    'Tool version · verify': 'Unknown'
  })
  assert.equal(difference(a, undefined).state, 'A only')
  assert.equal(difference(undefined, b).state, 'B only')
  assert.equal(difference(a, undefined, true).state, 'Unknown')
  assert.equal(covers({ scope: 'teams', incomplete: [] }, 'agents'), false)
  assert.equal(
    covers({ scope: 'all', incomplete: ['agents'] }, 'agents'),
    false
  )
  assert.equal(states(agent({ version: 0 }), b)['Component version'], 'Unknown')
  assert.equal(
    states(agent({ tools: [{ name: 'verify', version: 0 }] }), a)[
      'Tool version · verify'
    ],
    'Different'
  )
})

test('CP-DIFF.02 distinguish missing from empty and reject truncated or conflicting identities', () => {
  const empty = agent({ tools: [] })
  assert.equal(states(empty, empty).Tools, 'Same')
  for (const raw of [
    {},
    { tools: null },
    { tools: [], truncated: true },
    { tools: { tools: [], meta: { has_more: true } } },
    { tools: [], tools_truncated: true },
    { tools: [], agent_id: 'other' },
    { tools: [], id: 'other' },
    { tools: [{ name: 'same' }, { name: 'same' }] },
    { tools: [{ id: 'a', tool_id: 'b' }] }
  ]) {
    assert.equal(states(empty, agent(raw)).Tools, 'Unknown')
  }
  const tools = [
    { id: 'x', name: 'same' },
    { id: 'y', name: 'same' }
  ]
  assert.equal(
    states(agent({ tools }), agent({ tools: tools.slice().reverse() })).Tools,
    'Same'
  )
  assert.equal(
    states(agent({ tools: [{ id: 'x' }] }), agent({ tools: [{ name: 'x' }] }))
      .Tools,
    'Different'
  )
})

test('CP-DIFF.02 unordered member IDs, ordered nested steps and conflicting member types', () => {
  const members = [{ id: 'verify' }, { id: 'secondary', type: 'team' }]
  assert.equal(
    states(team({ members }), team({ members: members.slice().reverse() }))
      .Members,
    'Same'
  )
  assert.equal(team({ members: [{ id: 'secondary' }] }).members, undefined)
  assert.deepEqual(
    team({ members: [{ type: 'team', agent_id: 'verify' }] }).edges,
    []
  )
  const steps = [
    { name: 'A', agent_id: 'verify' },
    { name: 'B', team: { id: 'release' } }
  ]
  assert.equal(
    states(workflow(steps), workflow(steps.slice().reverse()))[
      'Steps in order'
    ],
    'Different'
  )
  const ambiguous = workflow([
    {
      type: 'team',
      team_id: 'release',
      team: { id: 'secondary' },
      name: 'Gate'
    }
  ])
  assert.deepEqual(ambiguous.edges, [])
  assert.equal(ambiguous.steps, undefined)
})

test('CP-DIFF.03 explicit IDs cross owners, anonymous names stay local, cycles stop', () => {
  const tools = [{ id: 'tool', name: 'deploy' }, { name: 'verify' }]
  const a = agent({ tools })
  const b = project('agents', 'secondary', { tools })
  const t = team({
    members: [
      { id: 'verify' },
      { id: 'verify' },
      { type: 'team', id: 'secondary' }
    ]
  })
  const nested = project('teams', 'secondary', {
    members: [{ type: 'team', id: 'release' }]
  })
  const w = workflow([
    {
      type: 'condition',
      name: 'Choice',
      steps: [{ name: 'Gate', team: { id: 'release' } }],
      else_steps: [{ name: 'Retry', agent_id: 'verify' }]
    }
  ])
  const index = reverseIndex({ entries: [a, b, t, nested, w] })
  const anonymous = impact(index, a, 'name/verify')
  assert.equal(anonymous.length, 5)
  assert.ok(
    anonymous.some(
      (path) =>
        path.includes('team/release') && path.endsWith('workflow/release')
    )
  )
  assert.ok(
    anonymous.some(
      (path) =>
        path.includes('1.else.1 Retry') && path.endsWith('workflow/release')
    )
  )
  assert.ok(!anonymous.some((path) => path.includes('agent/secondary')))
  assert.deepEqual(impact(index, undefined, 'name/verify'), [])
  assert.ok(
    impact(index, a, 'id/tool').some((path) => path.endsWith('agent/secondary'))
  )
  assert.ok(
    impact(index, undefined, 'id/tool').some((path) =>
      path.endsWith('agent/verify')
    )
  )
  assert.equal(
    impact(reverseIndex({ entries: [a] }), a, 'name/verify').length,
    1
  )
})
