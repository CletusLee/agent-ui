import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
const source = readFileSync(new URL('../src/lib/server/controlPlane/tenantRoleChange.ts', import.meta.url), 'utf8')
const exports = {}
Function('exports', ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText)(exports)
const check = exports.checkTenantRoleChange
const record = (id, userId, role) => ({ id, userId, tenantId: 'pay', role, environments: ['UAT', 'PROD'], revision: 2 })
const fixture = () => ({
  op: 'update', tenantId: 'pay', actorId: 'admin', targetUserId: 'developer',
  actorActive: true, targetActive: true, platformAdmin: false,
  actorBinding: record('admin-binding', 'admin', 'tenant_admin'),
  delegatedRoles: ['developer', 'viewer'], tenantEnvironments: ['UAT', 'PROD'],
  current: record('dev-binding', 'developer', 'developer'),
  next: { ...record('dev-binding', 'developer', 'viewer') },
  expectedRevision: 2, activeAdminCount: 1
})
test('delegated admin can propose a general role without changing immutable identity', () => {
  assert.deepEqual(check(fixture()), [])
  const wrong = fixture()
  wrong.next.id = 'other'
  assert(check(wrong).includes('binding_identity_change_forbidden'))
})
test('self grant, partial delegation and granting operator without explicit delegation are rejected', () => {
  const data = fixture()
  data.actorId = 'developer'
  assert(check(data).includes('self_change_forbidden'))
  data.actorId = 'admin'
  data.actorBinding.environments = ['UAT']
  data.next.role = 'operator'
  const errors = check(data)
  assert(errors.includes('insufficient_delegation'))
  assert(errors.includes('role_not_delegable'))
})
test('tenant admin cannot change protected role and platform cannot remove last admin', () => {
  const data = fixture()
  data.current.role = 'tenant_admin'
  assert(check(data).includes('protected_role_forbidden'))
  data.platformAdmin = true
  assert(check(data).includes('last_tenant_admin'))
  data.activeAdminCount = 2
  assert(!check(data).includes('last_tenant_admin'))
})
test('revision, tenant, account and restricted scope are independently checked', () => {
  const data = fixture()
  data.expectedRevision = 1
  data.next.tenantId = 'insurance'
  data.next.runtimeIds = []
  data.targetActive = false
  const errors = check(data)
  for (const code of ['revision_conflict', 'next_scope_mismatch', 'binding_identity_change_forbidden', 'invalid_binding', 'target_inactive']) assert(errors.includes(code), code)
})
