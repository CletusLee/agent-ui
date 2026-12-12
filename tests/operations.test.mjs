import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildEvents,
  latestParent,
  orderedEvents,
  waiting,
  waitSeconds
} from '../src/control/events.ts'

const checked = Date.parse('2026-12-12T10:20:00+08:00')
const created = Date.parse('2026-12-12T10:08:00+08:00') / 1000
const base = {
  db: 'main',
  activity: { checked, retry: () => {} },
  queue: { checked },
  approvals: { checked },
  history: { checked }
}
const run = (id, status) => ({
  session: { session_id: 'session-' + id, session_type: 'agent' },
  componentId: 'release',
  type: 'workflow',
  run: { runId: id, status }
})

test('CP-OPS.01 selects the latest matching parent across ISO, seconds and milliseconds', () => {
  const top = { runId: '052', createdAt: checked, componentId: 'release' }
  const rows = [
    { runId: 'child', parentRunId: '052', createdAt: checked + 1 },
    { runId: 'old', createdAt: created },
    { runId: 'unrelated', createdAt: checked + 2, componentId: 'other' },
    top,
    { runId: 'prior', createdAt: '2026-12-12T10:19:00+08:00' }
  ]
  assert.equal(latestParent(rows, 'release').run, top)
  assert.equal(latestParent([rows[0]], 'release').run, undefined)
  assert.equal(
    latestParent([...rows, { createdAt: checked / 1000 }], 'release').uncertain,
    true
  )
  assert.equal(
    latestParent([...rows, { runId: 'unknown' }], 'release').uncertain,
    true
  )
})

test('CP-OPS.01 empty, missing, zero and failed sources are distinct', () => {
  assert.deepEqual(buildEvents(base), [])
  for (const counts of [{}, { queued: 0 }]) {
    assert.deepEqual(
      buildEvents({
        ...base,
        queue: { data: { counts, oldest_queued_age_seconds: 480 } }
      }),
      []
    )
  }
  const events = buildEvents({
    ...base,
    activity: {
      ...base.activity,
      data: [
        { ...run('052', 'FAILED'), runError: true },
        run('051', 'COMPLETED'),
        run('050', undefined)
      ]
    }
  })
  assert.deepEqual(
    events.map((e) => e.kind),
    ['Source unavailable']
  )
  assert.equal(events[0].retry, base.activity.retry)
})

test('CP-OPS.02 converts epoch seconds at the read time and rejects invalid units', () => {
  assert.equal(waiting(waitSeconds(created, checked)), '12 min')
  assert.equal(waiting(waitSeconds(checked / 1000, checked)), '0 sec')
  assert.equal(waiting(480), '8 min')
  for (const v of [
    undefined,
    checked / 1000 + 1,
    created * 1000,
    NaN,
    Infinity,
    -1
  ]) {
    assert.equal(waitSeconds(v, checked), undefined)
  }
  assert.equal(waitSeconds(created, NaN), undefined)
  assert.equal(waiting(-1), 'Unknown wait')
})

test('CP-OPS.02 failures sort first; pause never implies approval; unknown waits follow zero', () => {
  const events = buildEvents({
    ...base,
    activity: {
      ...base.activity,
      data: [run('051', 'PAUSED'), run('052', 'ERROR')]
    },
    queue: {
      checked,
      data: { counts: { queued: 3 }, oldest_queued_age_seconds: 480 }
    },
    approvals: {
      checked,
      data: [
        { id: 'unknown', status: 'pending' },
        { id: 'now', status: 'pending', sourceAt: checked / 1000 },
        { id: 'future', status: 'pending', sourceAt: checked / 1000 + 1 },
        { id: 'first', status: 'pending', sourceAt: created },
        { id: 'resolved', status: 'approved', sourceAt: created }
      ]
    }
  })
  assert.equal(orderedEvents(events, '', 'severity')[0].kind, 'Run failed')
  assert.equal(orderedEvents(events, 'Pending approval', 'wait').length, 4)
  assert.deepEqual(
    orderedEvents(events, 'Run paused', 'wait').map((e) => e.related.runId),
    ['051']
  )
  assert.deepEqual(
    orderedEvents(events, '', 'wait').map((e) => e.wait),
    [720, 480, 0, undefined, undefined, undefined, undefined]
  )
  assert.equal(events[0].kind, 'Run paused')
  assert.equal(events.find((e) => e.kind === 'Queued jobs').related, undefined)
})

test('CP-OPS.03 preserves DB and full parent identity, including workflow in agent storage', () => {
  const activity = { ...base.activity, data: [run('052', 'FAILED')] }
  const [a] = buildEvents({ ...base, activity })
  const [b] = buildEvents({ ...base, db: 'archive', activity })
  assert.deepEqual(a.related, {
    dbId: 'main',
    sessionId: 'session-052',
    runId: '052',
    target: { type: 'workflow', id: 'release' }
  })
  assert.equal(b.related.dbId, 'archive')
  assert.notEqual(a.key, b.key)
})

test('CP-OPS.03 schedule enabled flag and foreign history are not failure evidence', () => {
  const schedule = {
    id: 'daily',
    enabled: true,
    target: { type: 'workflow', id: 'release' }
  }
  assert.deepEqual(buildEvents({ ...base, schedule }), [])
  const events = buildEvents({
    ...base,
    schedule,
    history: {
      checked,
      data: [
        { id: 'other', scheduleId: 'other', status: 'failed' },
        { id: 'done', scheduleId: 'daily', status: 'completed' },
        {
          id: 'failed',
          scheduleId: 'daily',
          status: 'FAILED',
          sessionId: 'session-052',
          runId: '052'
        }
      ]
    }
  })
  assert.equal(events.length, 1)
  assert.equal(events[0].kind, 'Schedule failed')
  assert.deepEqual(events[0].related.target, schedule.target)
  assert.equal(events[0].related.dbId, undefined)
})
