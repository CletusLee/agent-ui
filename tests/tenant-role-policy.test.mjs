import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const source = readFileSync(new URL('../src/lib/server/controlPlane/tenantRolePolicy.ts', import.meta.url), 'utf8')
const exports = {}
Function('exports', ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText)(exports)
const { authorizeTenantRuntime: allowed } = exports
const { canReadTenantMembers } = exports
const binding = role => ({ userId: 'u', tenantId: 'pay', role, environments: ['UAT'] })
const input = role => ({
  userId: 'u', userActive: true, selectedTenantId: 'pay', ownerTenantId: 'pay',
  environment: 'UAT', runtimeId: 'r1', action: 'runtime.run', platformAdmin: false,
  bindings: role ? [binding(role)] : []
})

test('fixed roles follow the specified runtime action matrix', () => {
  const matrix = {
    tenant_admin: ['runtime.read', 'runtime.test', 'runtime.run', 'runtime.cancel.own', 'runtime.cancel.team', 'runtime.schedule.manage'],
    developer: ['runtime.read', 'runtime.test', 'runtime.run', 'runtime.cancel.own'],
    operator: ['runtime.read', 'runtime.test', 'runtime.run', 'runtime.cancel.own', 'runtime.cancel.team', 'runtime.schedule.manage', 'runtime.queue.manage'],
    viewer: ['runtime.read']
  }
  const all = [...new Set(Object.values(matrix).flat()), 'sensitive.read', 'runtime.invalid']
  for (const [role, permitted] of Object.entries(matrix)) {
    for (const action of all) assert.equal(allowed({ ...input(role), action }), permitted.includes(action), role + ' ' + action)
  }
})

test('tenant, environment, runtime and active user are all enforced', () => {
  assert.equal(allowed({ ...input('developer'), selectedTenantId: 'insurance' }), false)
  assert.equal(allowed({ ...input('developer'), ownerTenantId: 'insurance' }), false)
  assert.equal(allowed({ ...input('developer'), environment: 'PROD' }), false)
  assert.equal(allowed({ ...input('developer'), userActive: false }), false)
  assert.equal(allowed({ ...input('developer'), bindings: [{ ...binding('developer'), runtimeIds: ['r2'] }] }), false)
  assert.equal(allowed({ ...input('developer'), bindings: [{ ...binding('developer'), runtimeIds: [] }] }), false)
  assert.equal(allowed(input(null)), false)
})

test('platform role alone cannot execute and conflicting bindings deny', () => {
  const platform = { ...input(null), platformAdmin: true }
  assert.equal(allowed({ ...platform, action: 'runtime.read' }), true)
  assert.equal(allowed({ ...platform, action: 'runtime.test' }), true)
  assert.equal(allowed(platform), false)
  assert.equal(allowed({ ...platform, bindings: [binding('developer')] }), true)
  assert.equal(allowed({ ...platform, bindings: [binding('developer'), binding('viewer')] }), false)
  assert.equal(allowed({ ...input('developer'), bindings: [binding('developer'), binding('viewer')] }), false)
})

test('member lists require platform access or a tenant administrator with full environment scope', () => {
  const common = { userId: 'u', tenantId: 'pay', userActive: true, platformAdmin: false, tenantEnvironments: ['UAT', 'PROD'] }
  assert.equal(canReadTenantMembers({ ...common, binding: binding('tenant_admin') }), false)
  const full = { ...binding('tenant_admin'), environments: ['UAT', 'PROD'] }
  assert.equal(canReadTenantMembers({ ...common, binding: full }), true)
  assert.equal(canReadTenantMembers({ ...common, tenantId: 'other', binding: full }), false)
  assert.equal(canReadTenantMembers({ ...common, binding: { ...full, runtimeIds: ['r1'] } }), false)
  assert.equal(canReadTenantMembers({ ...common, platformAdmin: true, binding: null }), true)
  assert.equal(canReadTenantMembers({ ...common, platformAdmin: true, userActive: false, binding: null }), false)
})
