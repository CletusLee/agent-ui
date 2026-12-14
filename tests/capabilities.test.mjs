import test from 'node:test'
import assert from 'node:assert/strict'
import {
  describeAccess,
  evidenceForDatabase,
  databaseEvidenceKey,
  operation,
  evidenceFor,
  registry,
  seedEvidence
} from '../src/control/capabilities.ts'
import { extensions } from '../src/control/connections.ts'

test('registry separates operations and requires explicit opt-in even for working routes', () => {
  assert.deepEqual(
    [
      ...new Set(
        Object.values(registry)
          .map((op) => op.extension)
          .filter(Boolean)
      )
    ].sort(),
    [...extensions].sort()
  )
  assert.equal(operation('GET', '/teams'), 'teams')
  assert.equal(operation('GET', '/teams/abc'), 'teamDetail')
  assert.equal(operation('POST', '/teams/abc/runs'), 'teamRun')
  assert.equal(operation('GET', '/sessions/a/runs/b'), 'runDetail')
  assert.equal(
    operation('GET', '/factory/experiments/runs/d/r'),
    'experimentDetail'
  )
  const state = {
    catalog: { status: 'available' },
    queue: { status: 'unsupported' }
  }
  for (const mode of ['automatic', 'all', 'developer']) {
    const caps = describeAccess(state, [], mode)
    assert.equal(caps.visible('catalog'), false)
    assert.equal(caps.allowed('catalog'), false)
    assert.equal(caps.visible('queue'), mode !== 'automatic')
    assert.equal(caps.allowed('queue'), false)
    assert.equal(caps.allowed('jobs'), true)
    assert.equal(caps.allowed('evaluations'), true)
    assert.equal(caps.status('agents'), 'unknown')
  }
  assert.equal(
    describeAccess(state, ['catalog'], 'automatic').allowed('catalog'),
    true
  )
})

test('successful empty results, transient errors and reliable negative evidence stay distinct', () => {
  const status = (...args) => evidenceFor(...args)?.status
  assert.equal(status('agents', 200, []), 'available')
  assert.equal(status('agents', 200, [{}]), 'error')
  assert.equal(status('sessions', 200, { data: [{}] }), 'error')
  assert.equal(status('history', 200, [{}]), 'error')
  assert.equal(status('metrics', 200, { metrics: [] }), 'available')
  assert.equal(status('agents', 200, [{ id: 'a' }, { id: 'a' }]), 'error')
  assert.equal(status('approvals', 200, { data: [], meta: {} }), 'available')
  assert.equal(status('approvals', 200, {}), 'error')
  assert.equal(status('teams', 401), undefined)
  assert.equal(status('teams', 403), 'restricted')
  assert.equal(status('teams', 404), 'unknown')
  assert.equal(status('agentDetail', 404), 'unknown')
  assert.equal(status('queue', 503), 'error')
  assert.equal(
    status('queue', 503, { detail: { code: 'not_configured' } }),
    'notConfigured'
  )
  assert.equal(
    status('queue', 501, { code: 'unsupported_operation' }),
    'unsupported'
  )
  assert.equal(status('queue', 405, {}, 'GET, POST'), 'error')
  assert.equal(status('queue', 405, {}, 'POST'), 'unsupported')
  assert.equal(status('queue', 501, { detail: 'private' }), 'error')
  assert.equal(status('agentDetail', 405, {}, 'POST'), 'error')
  assert.equal(status('agentRun', 200), 'unknown')
  assert.equal(status('catalog', 200, { skills: [] }), 'available')
  assert.equal(status('catalog', 200, { skills: [null] }), 'error')
  const result = evidenceFor('agents', 500, { detail: 'sensitive' })
  assert.equal(JSON.stringify(result).includes('sensitive'), false)
})

test('config hints never authorize execution or invent absent storage', () => {
  const seed = (config) =>
    seedEvidence({ config: { ok: true, time: 123, status: 200, config } })
  assert.equal(seed({}).sessions, undefined)
  const evidence = seed({ agents: [], sessionStorageConfigured: false })
  assert.equal(evidence.sessions.status, 'notConfigured')
  assert.equal(evidence.history.status, 'notConfigured')
  assert.equal(evidence.agentRun, undefined)
  assert.equal(evidence.agents.status, 'unknown')
  assert.equal(evidence.agents.time, 123)
})

test('durable queue evidence blocks dependent jobs only for the confirmed version', () => {
  const body = { detail: 'Queue not available: pass a `queue=QueueConfig(durable=True)` to AgentOS' }
  assert.equal(evidenceFor('queue', 503, body, null, '2.9.0').status, 'error')
  assert.equal(evidenceFor('queue', 503, body).status, 'error')
  const queue = evidenceFor('queue', 503, body, null, '3.2.1')
  const access = describeAccess({ queue }, [], 'automatic')
  assert.equal(access.allowed('queue'), false)
  assert.equal(access.allowed('jobs'), false)
  assert.equal(access.allowed('approvals'), true)
  const jobs = evidenceFor('jobs', 503, body, null, '3.2.1')
  assert.equal(describeAccess({ jobs }, [], 'automatic').allowed('queue'), false)
  const scoped = evidenceFor('queue', 503, { detail: { code: 'not_configured' } })
  assert.equal(describeAccess({ queue: scoped }, [], 'automatic').allowed('jobs'), true)
  assert.equal(evidenceFor('queue', 200, {}).status, 'error')
  assert.equal(evidenceFor('queue', 200, { counts: {} }).status, 'available')
  assert.equal(evidenceFor('queue', 200, { counts: { queued: '0' } }).status, 'error')
})

test('optional operations stop only on their own explicit configuration evidence', () => {
  for (const key of ['approvals', 'schedules', 'scheduleHistory', 'queue', 'jobs']) {
    const result = evidenceFor(key, 503, { detail: { code: 'not_configured' } })
    const caps = describeAccess({ [key]: result }, [], 'automatic')
    assert.equal(caps.allowed(key), false, key)
    assert.equal(caps.allowed(key === 'approvals' ? 'schedules' : 'approvals'), true, key)
    assert.equal(describeAccess({ [key]: evidenceFor(key, 503) }, [], 'automatic').allowed(key), true, key)
    assert.equal(describeAccess({ [key]: evidenceFor(key, 403) }, [], 'automatic').allowed(key), true, key)
  }
  // DB-specific evidence blocks its own scope, but never a different DB.
  const knowledge = { ...evidenceFor('knowledge', 503, { detail: { code: 'not_configured' } }), dbScope: 'one' }
  assert.equal(describeAccess(evidenceForDatabase({ knowledge }, 'one'), [], 'automatic').allowed('knowledge'), false)
  assert.equal(describeAccess(evidenceForDatabase({ knowledge }, 'two'), [], 'automatic').allowed('knowledge'), true)
  const observations = new Map([[databaseEvidenceKey('knowledge', 'one'), knowledge]])
  const newest = { status: 'available', reason: 'Read succeeded.', source: 'Workspace read', dbScope: 'two' }
  assert.equal(describeAccess(evidenceForDatabase({ knowledge: newest }, 'one', observations), [], 'automatic').allowed('knowledge'), false)
  assert.equal(describeAccess(evidenceForDatabase({ knowledge: newest }, 'two', observations), [], 'automatic').allowed('knowledge'), true)
})

test('optional sources distinguish empty reads, configuration, authorization and failures', () => {
  const empty = {
    approvals: { data: [], meta: {} }, schedules: { data: [], meta: {} },
    knowledge: {}, metrics: { metrics: [] }, traces: { data: [], meta: {} }
  }
  for (const [key, body] of Object.entries(empty)) {
    assert.equal(evidenceFor(key, 200, body).status, 'available', key)
    assert.equal(evidenceFor(key, 401), undefined, key)
    assert.equal(evidenceFor(key, 403).status, 'restricted', key)
    assert.equal(evidenceFor(key, 404).status, 'unknown', key)
    assert.equal(evidenceFor(key, 503).status, 'error', key)
    assert.equal(evidenceFor(key).status, 'error', key)
    assert.equal(evidenceFor(key, 503, { detail: { code: 'not_configured' } }).status, 'notConfigured', key)
  }
  const body = { detail: 'No knowledge base is available on this AgentOS.' }
  assert.equal(evidenceFor('knowledge', 503, body, null, '3.2.1').status, 'notConfigured')
  assert.equal(evidenceFor('knowledge', 503, body, null, '2.9.0').status, 'error')
})
