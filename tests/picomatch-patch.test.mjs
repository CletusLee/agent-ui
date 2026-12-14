import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const versions = [
  require('picomatch'),
  require('../node_modules/tinyglobby/node_modules/picomatch')
]

test('both installed picomatch branches match globstars across line terminators', () => {
  for (const match of versions) {
    for (const fastpaths of [true, false]) {
      for (const separator of ['\n', '\r', '\u2028', '\u2029']) {
        assert(match.isMatch(`folder/a${separator}b/file.txt`, '**/file.txt', { fastpaths }))
      }
      assert(!match.isMatch('.hidden/file.txt', '**/file.txt', { fastpaths }))
      assert(match.isMatch('.hidden/file.txt', '**/file.txt', { fastpaths, dot: true }))
    }
  }
})
