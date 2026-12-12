import test from 'node:test'
import assert from 'node:assert/strict'
import { registry, operation, describeAccess, evidenceFor } from '../src/control/capabilities.ts'

test('each registered operation keeps independent visibility, permission and route mapping', () => {
  const keys = Object.keys(registry)
  assert.equal(keys.length, 51)
  const extensions = [...new Set(Object.values(registry).map(x => x.extension).filter(Boolean))]
  for (const [key, spec] of Object.entries(registry)) {
    assert(spec.title && spec.workspace && spec.fallback, key)
    if (spec.method !== 'Local') {
      const path = spec.path.replace(/\{\w+\}/g, 'example-id')
      assert.equal(operation(spec.method, path), key, key)
    }
    for (const mode of ['automatic', 'all', 'developer']) {
      const state = { [key]: { status: 'unsupported' } }
      const access = describeAccess(state, extensions, mode)
      assert.equal(access.allowed(key), false, key)
      assert.equal(access.visible(key), mode !== 'automatic', key)
      for (const other of keys.filter(x => x !== key)) {
        assert.equal(access.allowed(other), true, key + ' must not block ' + other)
      }
      if (spec.extension) {
        const disabled = describeAccess({}, [], mode)
        assert.equal(disabled.allowed(key), false, key)
        assert.equal(disabled.visible(key), false, key)
      }
    }
    if (spec.method === 'GET') {
      assert.equal(evidenceFor(key, 403).status, 'restricted', key)
      assert.equal(evidenceFor(key, 404).status, 'unknown', key)
      assert.equal(evidenceFor(key, 503).status, 'error', key)
      assert.equal(evidenceFor(key, 401), undefined, key)
    }
  }
})
