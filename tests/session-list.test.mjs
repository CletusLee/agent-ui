import test from 'node:test'
import assert from 'node:assert/strict'
import { mergeSessionList } from '../src/hooks/sessionList.ts'

const row = (id, name = id) => ({
  session_id: id,
  session_name: name,
  created_at: 1
})

test('an older list keeps sessions created during the read, newest first', () => {
  const current = [row('second'), row('first')]
  const response = [row('saved')]
  assert.deepEqual(mergeSessionList([], current, response), [
    ...current,
    ...response
  ])
})

test('a server-confirmed session appears once with its persisted title', () => {
  const response = [row('a', 'saved title')]
  assert.deepEqual(mergeSessionList(null, [row('a')], response), response)
})

test('a late response does not restore a deletion or drop a new conversation', () => {
  const before = [row('deleted'), row('existing')]
  const current = [row('new'), before[1]]
  assert.deepEqual(mergeSessionList(before, current, before), current)
})

test('a later read drops stale rows and respects removals before completion', () => {
  const before = [row('stale')]
  assert.deepEqual(mergeSessionList(before, before, []), [])
  assert.deepEqual(mergeSessionList(before, [row('new')], []), [row('new')])
  assert.deepEqual(mergeSessionList([], [], [row('saved')]), [row('saved')])
})
