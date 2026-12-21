import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const requireFromHere = createRequire(import.meta.url)
const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src')

function loadCp(relPath) {
  const cache = new Map()
  function loadFile(absPath) {
    if (cache.has(absPath)) return cache.get(absPath)
    const source = readFileSync(absPath, 'utf8')
    const js = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
    }).outputText
    const exportsObj = {}
    cache.set(absPath, exportsObj)
    const dir = dirname(absPath)
    Function('require', 'exports', js)((spec) => {
      if (spec.startsWith('./') || spec.startsWith('../')) {
        return loadFile(resolve(dir, spec.endsWith('.ts') ? spec : spec + '.ts'))
      }
      return requireFromHere(spec)
    }, exportsObj)
    return exportsObj
  }
  return loadFile(resolve(srcRoot, relPath))
}

const { getConfigManagementMode, isVersionedConfigEnabled } = loadCp('lib/server/controlPlane/config.ts')
const { CONFIG_API_VERSION, makeResourceKey } = loadCp('lib/server/controlPlane/configAsCode.ts')
const { classifyVersionedPlanRisk, evaluateApprovalProgress } = loadCp('lib/server/controlPlane/versionedConfig.ts')

test('CFG-09: CONTROL_PLANE_CONFIG_MODE accepts legacy, gitops, versioned and rejects unknown values', () => {
  const prev = process.env.CONTROL_PLANE_CONFIG_MODE
  try {
    delete process.env.CONTROL_PLANE_CONFIG_MODE
    assert.equal(getConfigManagementMode(), 'legacy')
    assert.equal(isVersionedConfigEnabled(), false)

    process.env.CONTROL_PLANE_CONFIG_MODE = 'gitops'
    assert.equal(getConfigManagementMode(), 'gitops')
    assert.equal(isVersionedConfigEnabled(), false)

    process.env.CONTROL_PLANE_CONFIG_MODE = 'versioned'
    assert.equal(getConfigManagementMode(), 'versioned')
    assert.equal(isVersionedConfigEnabled(), true)

    process.env.CONTROL_PLANE_CONFIG_MODE = 'invalid-mode'
    assert.throws(() => getConfigManagementMode(), /Unsupported CONTROL_PLANE_CONFIG_MODE/)
  } finally {
    if (prev === undefined) delete process.env.CONTROL_PLANE_CONFIG_MODE
    else process.env.CONTROL_PLANE_CONFIG_MODE = prev
  }
})

test('CFG-10: Tenant quota matrix (0, 1, 20, 25, 30, 31, 100, 101, negative, float, null) classifies accurately', () => {
  const baseDoc = {
    apiVersion: CONFIG_API_VERSION,
    kind: 'Tenant',
    metadata: { id: 'payment-dev' },
    spec: {
      orgUnitId: 'org-pay',
      name: '支付開發課',
      isolationMode: 'dedicated_schema',
      environments: ['DEV', 'UAT', 'PROD'],
      quota: { maxConcurrentRuns: 20 }
    }
  }
  const key = makeResourceKey(baseDoc)
  const limitsMap = new Map([['payment-dev', { approvedMaxConcurrentRuns: 30, hardMaxConcurrentRuns: 100 }]])

  const checkQuota = (val) => {
    const nextDoc = { ...baseDoc, spec: { ...baseDoc.spec, quota: { maxConcurrentRuns: val } } }
    const changed = val === 20 ? [] : ['quota']
    return classifyVersionedPlanRisk({
      diff: [{
        op: 'update',
        key,
        kind: 'Tenant',
        id: 'payment-dev',
        privilegeExpansion: false,
        isShrinkOrRevoke: false,
        changedFields: changed,
        affectedWorkflows: []
      }],
      blockingReasons: [],
      approvalRequirements: [],
      existingDocuments: [baseDoc],
      nextDocuments: [nextDoc],
      tenantQuotaLimitsMap: limitsMap
    }).decision
  }

  assert.equal(checkQuota(20), 'no_change')
  assert.equal(checkQuota(1), 'direct')
  assert.equal(checkQuota(25), 'direct')
  assert.equal(checkQuota(30), 'direct')
  assert.equal(checkQuota(31), 'review')
  assert.equal(checkQuota(100), 'review')
  assert.equal(checkQuota(101), 'blocked')
  assert.equal(checkQuota(0), 'blocked')
  assert.equal(checkQuota(-5), 'blocked')
  assert.equal(checkQuota(2.5), 'blocked')
  assert.equal(checkQuota(null), 'blocked')
})

test('CFG-10: Pure display name update saves directly; mixed batch with RoleBinding forces review', () => {
  const tenant = {
    apiVersion: CONFIG_API_VERSION,
    kind: 'Tenant',
    metadata: { id: 'payment-dev' },
    spec: { orgUnitId: 'org-pay', name: 'Old', isolationMode: 'dedicated_schema', environments: ['UAT'], quota: { maxConcurrentRuns: 20 } }
  }
  const nextTenant = { ...tenant, spec: { ...tenant.spec, name: 'New Name' } }
  const tKey = makeResourceKey(tenant)

  const displayOnly = classifyVersionedPlanRisk({
    diff: [{ op: 'update', key: tKey, kind: 'Tenant', id: 'payment-dev', privilegeExpansion: false, isShrinkOrRevoke: false, changedFields: ['name'], affectedWorkflows: [] }],
    blockingReasons: [],
    approvalRequirements: [],
    existingDocuments: [tenant],
    nextDocuments: [nextTenant]
  })
  assert.equal(displayOnly.decision, 'direct')

  const mixed = classifyVersionedPlanRisk({
    diff: [
      { op: 'update', key: tKey, kind: 'Tenant', id: 'payment-dev', privilegeExpansion: false, isShrinkOrRevoke: false, changedFields: ['name'], affectedWorkflows: [] },
      { op: 'create', key: 'RoleBinding:payment-dev:UAT:rb-1', kind: 'RoleBinding', id: 'rb-1', privilegeExpansion: true, isShrinkOrRevoke: false, changedFields: ['role'], affectedWorkflows: [] }
    ],
    blockingReasons: [],
    approvalRequirements: [],
    existingDocuments: [tenant],
    nextDocuments: [nextTenant]
  })
  assert.equal(mixed.decision, 'review')
})

test('CFG-12: evaluateApprovalProgress rejects self-approval and same person representing both sides', () => {
  const reqs = [
    { rule: 'cross_tenant_consumer_approval', role: 'tenant_reviewer', tenantId: 'insurance', minCount: 1, description: '使用方核准' },
    { rule: 'cross_tenant_provider_approval', role: 'provider_reviewer', tenantId: 'technology-services', minCount: 1, description: '提供方核准' }
  ]

  // Self-approval ignored
  const selfRes = evaluateApprovalProgress({
    authorId: 'u-author',
    requirements: reqs,
    approvals: [{ reviewerId: 'u-author', role: 'tenant_reviewer', tenantId: 'insurance', decision: 'approve' }]
  })
  assert.equal(selfRes.satisfied, false)
  assert.equal(selfRes.missing.length, 2)

  // Same reviewer claiming both sides -> only counts ONCE!
  const dualRoleSamePerson = evaluateApprovalProgress({
    authorId: 'u-author',
    requirements: reqs,
    approvals: [
      { reviewerId: 'u-both', role: 'tenant_reviewer', tenantId: 'insurance', decision: 'approve' },
      { reviewerId: 'u-both', role: 'provider_reviewer', tenantId: 'technology-services', decision: 'approve' }
    ]
  })
  assert.equal(dualRoleSamePerson.satisfied, false)
  assert.equal(dualRoleSamePerson.missing.length, 1)

  // Two distinct reviewers -> satisfied!
  const distinct = evaluateApprovalProgress({
    authorId: 'u-author',
    requirements: reqs,
    approvals: [
      { reviewerId: 'u-consumer', role: 'tenant_reviewer', tenantId: 'insurance', decision: 'approve' },
      { reviewerId: 'u-provider', role: 'provider_reviewer', tenantId: 'technology-services', decision: 'approve' }
    ]
  })
  assert.equal(distinct.satisfied, true)
  assert.equal(distinct.missing.length, 0)
})

test('Versioned subscription reduction and revocation have an eligible consumer reviewer', () => {
  for (const op of ['update', 'delete']) {
    const risk = classifyVersionedPlanRisk({
      diff: [{
        op, key: 'ServiceSubscription:payment:UAT:impact', kind: 'ServiceSubscription',
        id: 'impact', tenantId: 'payment', environment: 'UAT',
        privilegeExpansion: false, isShrinkOrRevoke: true,
        changedFields: op === 'delete' ? ['*'] : ['maxConcurrentRuns'], affectedWorkflows: ['review']
      }],
      blockingReasons: [], approvalRequirements: [], existingDocuments: [], nextDocuments: []
    })
    assert.equal(risk.decision, 'review')
    assert.deepEqual(risk.approvalRequirements.map(r => [r.role, r.tenantId]), [['tenant_reviewer', 'payment']])
  }
})
