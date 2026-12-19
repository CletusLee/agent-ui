import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

const policyExports = {}
Function('exports', ts.transpileModule(
  readFileSync(new URL('../src/lib/server/controlPlane/tenantRolePolicy.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
).outputText)(policyExports)

const adapterExports = {}
Function('require', 'exports', ts.transpileModule(
  readFileSync(new URL('../src/lib/server/controlPlane/tenantAuthzAdapter.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
).outputText)(specifier => {
  if (specifier === './tenantRolePolicy') return policyExports
  throw new Error('Unexpected import ' + specifier)
}, adapterExports)

const { evaluateTenantMembersReadAuthz, evaluateTenantRuntimeAuthz, filterRuntimePermissionsByTenantRbac } = adapterExports

const configExports = {}
Function('require', 'exports', ts.transpileModule(
  readFileSync(new URL('../src/lib/server/controlPlane/config.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
).outputText)(specifier => {
  if (specifier === 'node:fs') return { readFileSync }
  throw new Error('Unexpected import ' + specifier)
}, configExports)

const { getTenantRbacMode, ControlPlaneConfigError } = configExports

const devBinding = {
  userId: 'u1',
  tenantId: 'pay',
  role: 'developer',
  environments: ['UAT'],
  runtimeIds: ['rt-1']
}

test('dual_intersection never unions legacy and new permissions', () => {
  const base = {
    userId: 'u1',
    userActive: true,
    platformAdmin: false,
    selectedTenantId: 'pay',
    ownerTenantId: 'pay',
    environment: 'UAT',
    runtimeId: 'rt-1',
    action: 'runtime.run',
    newBindings: [devBinding],
    mode: 'dual_intersection'
  }
  assert.equal(evaluateTenantRuntimeAuthz({ ...base, legacyAllowed: true }), true)
  assert.equal(evaluateTenantRuntimeAuthz({ ...base, legacyAllowed: false }), false)
  assert.equal(evaluateTenantRuntimeAuthz({ ...base, legacyAllowed: true, environment: 'PROD' }), false)
  assert.equal(evaluateTenantRuntimeAuthz({ ...base, legacyAllowed: true, runtimeId: 'rt-other' }), false)
})

test('tenant_rbac_only uses single effective binding and separates platform_admin from execution', () => {
  const base = {
    userId: 'p1',
    userActive: true,
    platformAdmin: true,
    selectedTenantId: 'pay',
    ownerTenantId: 'pay',
    environment: 'UAT',
    runtimeId: 'rt-1',
    newBindings: [],
    legacyAllowed: true,
    mode: 'tenant_rbac_only'
  }
  assert.equal(evaluateTenantRuntimeAuthz({ ...base, action: 'runtime.read' }), true)
  assert.equal(evaluateTenantRuntimeAuthz({ ...base, action: 'runtime.test' }), true)
  assert.equal(evaluateTenantRuntimeAuthz({ ...base, action: 'runtime.run' }), false)
  assert.equal(evaluateTenantRuntimeAuthz({ ...base, action: 'runtime.queue.manage' }), false)
})

test('cross-tenant owner mismatch and inactive users are always denied', () => {
  assert.equal(evaluateTenantRuntimeAuthz({
    userId: 'u1',
    userActive: true,
    platformAdmin: true,
    selectedTenantId: 'pay',
    ownerTenantId: 'ins',
    environment: 'UAT',
    runtimeId: 'rt-1',
    action: 'runtime.read',
    newBindings: [devBinding],
    legacyAllowed: true,
    mode: 'legacy_only'
  }), false)
  assert.equal(evaluateTenantRuntimeAuthz({
    userId: 'u1',
    userActive: false,
    platformAdmin: true,
    selectedTenantId: 'pay',
    ownerTenantId: 'pay',
    environment: 'UAT',
    runtimeId: 'rt-1',
    action: 'runtime.read',
    newBindings: [devBinding],
    legacyAllowed: true,
    mode: 'legacy_only'
  }), false)
})

test('evaluateTenantMembersReadAuthz enforces mode rules strictly', () => {
  const adminBinding = {
    userId: 'u2',
    tenantId: 'pay',
    role: 'tenant_admin',
    environments: ['UAT', 'PROD']
  }
  assert.equal(evaluateTenantMembersReadAuthz({
    userId: 'u2', userActive: true, platformAdmin: false, tenantId: 'pay',
    tenantEnvironments: ['UAT', 'PROD'], binding: adminBinding, legacyAllowed: false, mode: 'dual_intersection'
  }), false)
  assert.equal(evaluateTenantMembersReadAuthz({
    userId: 'u2', userActive: true, platformAdmin: false, tenantId: 'pay',
    tenantEnvironments: ['UAT', 'PROD'], binding: adminBinding, legacyAllowed: true, mode: 'dual_intersection'
  }), true)
  assert.equal(evaluateTenantMembersReadAuthz({
    userId: 'u2', userActive: true, platformAdmin: false, tenantId: 'pay',
    tenantEnvironments: ['UAT', 'PROD'], binding: adminBinding, legacyAllowed: false, mode: 'tenant_rbac_only'
  }), true)
})

test('getTenantRbacMode defaults to legacy_only, accepts valid modes, and rejects unknown values', () => {
  const prev = process.env.CONTROL_PLANE_TENANT_RBAC_MODE
  try {
    delete process.env.CONTROL_PLANE_TENANT_RBAC_MODE
    assert.equal(getTenantRbacMode(), 'legacy_only')
    process.env.CONTROL_PLANE_TENANT_RBAC_MODE = 'dual_intersection'
    assert.equal(getTenantRbacMode(), 'dual_intersection')
    process.env.CONTROL_PLANE_TENANT_RBAC_MODE = 'tenant_rbac_only'
    assert.equal(getTenantRbacMode(), 'tenant_rbac_only')
    process.env.CONTROL_PLANE_TENANT_RBAC_MODE = 'invalid_mode'
    assert.throws(() => getTenantRbacMode(), ControlPlaneConfigError)
  } finally {
    if (prev === undefined) delete process.env.CONTROL_PLANE_TENANT_RBAC_MODE
    else process.env.CONTROL_PLANE_TENANT_RBAC_MODE = prev
  }
})

test('filterRuntimePermissionsByTenantRbac denies unresolved owners and enforces intersection', () => {
  const legacyResult = {
    effectiveRoles: ['developer'],
    allowedActions: ['runtime.read', 'runtime.test', 'runtime.run', 'runtime.cancel.own'],
    conflict: false,
    restrictionReasons: {}
  }
  const unresolved = filterRuntimePermissionsByTenantRbac({
    mode: 'dual_intersection',
    userId: 'u1', userActive: true, platformAdmin: false, ownerTenantId: null,
    environment: 'UAT', runtimeId: 'rt-1', newBindings: [devBinding], legacyResult
  })
  assert.deepEqual(unresolved.allowedActions, [])
  assert.equal(unresolved.restrictionReasons['runtime.run'], 'runtime_owner_unresolved')

  const narrowed = filterRuntimePermissionsByTenantRbac({
    mode: 'dual_intersection',
    userId: 'u1', userActive: true, platformAdmin: false, ownerTenantId: 'pay',
    environment: 'UAT', runtimeId: 'rt-1',
    newBindings: [{ userId: 'u1', tenantId: 'pay', role: 'viewer', environments: ['UAT'] }],
    legacyResult
  })
  assert.deepEqual(narrowed.allowedActions, ['runtime.read'])
  assert.equal(narrowed.restrictionReasons['runtime.run'], 'denied_dual_intersection')

  const platOnly = filterRuntimePermissionsByTenantRbac({
    mode: 'tenant_rbac_only',
    userId: 'p1', userActive: true, platformAdmin: true, ownerTenantId: 'pay',
    environment: 'UAT', runtimeId: 'rt-1', newBindings: [], legacyResult
  })
  assert.deepEqual(platOnly.allowedActions, ['runtime.read', 'runtime.test'])
})
