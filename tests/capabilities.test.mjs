import test from 'node:test'
import assert from 'node:assert/strict'
import {
  describeAccess,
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
