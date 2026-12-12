import assert from 'node:assert/strict'
import test from 'node:test'
import { formatStreamContent, getJsonMarkdown } from '../src/lib/utils.ts'

test('metadata and empty object deltas leave the chat empty until text arrives', () => {
  let reply = ''
  for (const chunk of [
    { reasoning_content: 'thinking' },
    {},
    { content: null },
    { content: {} }
  ]) {
    reply += formatStreamContent(chunk.content)
    assert.equal(reply, '')
  }
  for (const content of ['Hello', undefined, ' ', 'world']) {
    reply += formatStreamContent(content)
  }
  assert.equal(reply, 'Hello world')
})

test('preserves JSON text, structured replies, arrays and completed empty objects', () => {
  assert.equal(formatStreamContent('{}'), '{}')
  assert.equal(formatStreamContent({ ok: true }), getJsonMarkdown({ ok: true }))
  assert.equal(formatStreamContent([]), getJsonMarkdown([]))
  assert.match(getJsonMarkdown({}), /\{\}/)
})
