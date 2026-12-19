import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const source = readFileSync(new URL('../src/lib/server/controlPlane/tenantMigrationPreflight.ts', import.meta.url), 'utf8')
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const exports = {}
Function('exports', js)(exports)
const { preflightTenantMigration } = exports

const access = (tenantId, action = 'read', environment = 'UAT') =>
  ({ userId: 'u1', tenantId, environment, resourceId: 'runtime1', action })
const fixture = () => ({
  snapshotId: 'snapshot-1', complete: true,
  runtimes: [{ id: 'runtime1', tenantId: 'pay', credentialMode: 'service_account', mappedCredentialId: 'ref1' }],
  bindings: [{ id: 'b1', userId: 'u1', tenantId: 'pay', role: 'developer', runtimeId: null }],
  legacyAccess: [access('pay')], proposedAccess: [access('pay')]
})

test('equal privileges pass and repeated dry runs do not mutate inventory', () => {
  const data = fixture()
  const copy = structuredClone(data)
  assert.deepEqual(preflightTenantMigration(data), preflightTenantMigration(data))
  assert.equal(preflightTenantMigration(data).canProceed, true)
  assert.deepEqual(data, copy)
})

test('new access across tenant, environment or action blocks cutover', () => {
  for (const extra of [access('insurance'), access('pay', 'execute'), access('pay', 'read', 'PROD')]) {
    const data = fixture()
    data.proposedAccess.push(extra)
    const result = preflightTenantMigration(data)
    assert.equal(result.canProceed, false)
    assert.deepEqual(result.added, [extra])
    assert(result.issues.some(i => i.code === 'unapproved_access_expansion'))
  }
})

test('unresolved ownership, old credentials, ambiguous bindings and missing snapshot block', () => {
  const data = fixture()
  data.complete = false
  data.runtimes[0].tenantId = null
  data.runtimes[0].credentialMode = 'per_team'
  data.runtimes[0].mappedCredentialId = null
  data.bindings[0].role = 'team_admin'
  data.bindings.push({ ...data.bindings[0], id: 'b2', runtimeId: 'runtime1' })
  const result = preflightTenantMigration(data)
  assert.equal(result.canProceed, false)
  for (const code of ['incomplete_inventory', 'runtime_owner_unresolved', 'legacy_credential_requires_review',
    'credential_mapping_unresolved', 'legacy_admin_requires_review', 'runtime_scoped_binding_requires_review',
    'multiple_legacy_bindings']) assert(result.issues.some(i => i.code === code), code)
})

test('removed privileges are reported without being silently replaced', () => {
  const data = fixture()
  data.proposedAccess = []
  assert.deepEqual(preflightTenantMigration(data).removed, [access('pay')])
})

test('malformed grants and duplicate runtime ids cannot pass', () => {
  const data = fixture()
  data.runtimes.push({ ...data.runtimes[0] })
  data.proposedAccess.push(access('', 'read'))
  const result = preflightTenantMigration(data)
  assert.equal(result.canProceed, false)
  assert(result.issues.some(i => i.code === 'invalid_access_inventory'))
  assert(result.issues.some(i => i.code === 'invalid_or_duplicate_runtime'))
})
