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

const {
  CONFIG_API_VERSION,
  configResourceForReader,
  evaluateConfigPlan,
  evaluateResourceAccess,
  makeResourceKey
} = loadCp('lib/server/controlPlane/configAsCode.ts')

test('configuration summaries never return other users role bindings or credential references', () => {
  const role = {
    apiVersion: CONFIG_API_VERSION, kind: 'RoleBinding', metadata: { id: 'r1', tenantId: 'pay' },
    spec: { subjectType: 'user', subjectId: 'another-user', role: 'developer', sensitiveActions: ['data.export'] }
  }
  assert.equal(configResourceForReader(role, 'current-user', false), null)
  const own = configResourceForReader({ ...role, spec: { ...role.spec, subjectId: 'current-user' } }, 'current-user', false)
  assert.equal(own.spec.role, 'developer')
  assert.equal(own.spec.sensitiveActions, undefined)
  const runtime = {
    apiVersion: CONFIG_API_VERSION, kind: 'Runtime', metadata: { id: 'rt', tenantId: 'pay', environment: 'UAT' },
    spec: { name: 'Runtime', credentialRef: 'sensitive-reference', endpointId: 'internal-endpoint', enabled: true }
  }
  const summary = configResourceForReader(runtime, 'current-user', false)
  assert.equal(summary.spec.credentialRef, undefined)
  assert.equal(summary.spec.endpointId, undefined)
  assert.equal(summary.spec.name, 'Runtime')
  assert.deepEqual(configResourceForReader(runtime, 'current-user', true), runtime)
})
const {
  canManageTeamInScope,
  evaluatePolicy,
  getDelegatedTeamAdminScopes
} = loadCp('lib/server/controlPlane/rbac.ts')

function buildFixture() {
  const tenantPay = {
    apiVersion: CONFIG_API_VERSION,
    kind: 'Tenant',
    metadata: { id: 'payment-dev' },
    spec: {
      orgUnitId: 'org-pay',
      name: '支付開發課',
      isolationMode: 'dedicated_schema',
      environments: ['DEV', 'UAT', 'PROD'],
      quota: { maxConcurrentRuns: 10 }
    }
  }
  const tenantIns = {
    apiVersion: CONFIG_API_VERSION,
    kind: 'Tenant',
    metadata: { id: 'insurance' },
    spec: {
      orgUnitId: 'org-ins',
      name: '保險系統部',
      isolationMode: 'dedicated_schema',
      environments: ['DEV', 'UAT', 'PROD'],
      quota: { maxConcurrentRuns: 10 }
    }
  }
  const tenantTech = {
    apiVersion: CONFIG_API_VERSION,
    kind: 'Tenant',
    metadata: { id: 'technology-services' },
    spec: {
      orgUnitId: 'org-tech',
      name: '技術服務處',
      isolationMode: 'dedicated_schema',
      environments: ['DEV', 'UAT', 'PROD'],
      quota: { maxConcurrentRuns: 20 }
    }
  }
  const teamA = {
    apiVersion: CONFIG_API_VERSION,
    kind: 'Team',
    metadata: { id: 'team-alpha', tenantId: 'payment-dev' },
    spec: { name: '甲組', slug: 'alpha', description: 'Team Alpha', memberSource: 'local' }
  }
  const teamB = {
    apiVersion: CONFIG_API_VERSION,
    kind: 'Team',
    metadata: { id: 'team-beta', tenantId: 'payment-dev' },
    spec: { name: '乙組', slug: 'beta', description: 'Team Beta', memberSource: 'local' }
  }
  const teamTech = {
    apiVersion: CONFIG_API_VERSION,
    kind: 'Team',
    metadata: { id: 'team-tech', tenantId: 'technology-services' },
    spec: { name: '知識組', slug: 'tech', description: 'Tech Team', memberSource: 'local' }
  }
  const rtAlphaUat = {
    apiVersion: CONFIG_API_VERSION,
    kind: 'Runtime',
    metadata: { id: 'rt-alpha-uat', tenantId: 'payment-dev', environment: 'UAT' },
    spec: { name: 'Alpha UAT', ownerTeamId: 'team-alpha', endpointId: 'ep-pay-uat', credentialMode: 'service_account', credentialRef: 'cred-1', enabled: true, runtimeScope: 'dedicated' }
  }
  const rtAlphaProd = {
    apiVersion: CONFIG_API_VERSION,
    kind: 'Runtime',
    metadata: { id: 'rt-alpha-prod', tenantId: 'payment-dev', environment: 'PROD' },
    spec: { name: 'Alpha PROD', ownerTeamId: 'team-alpha', endpointId: 'ep-pay-prod', credentialMode: 'service_account', credentialRef: 'cred-1', enabled: true, runtimeScope: 'dedicated' }
  }
  const rtBetaUat = {
    apiVersion: CONFIG_API_VERSION,
    kind: 'Runtime',
    metadata: { id: 'rt-beta-uat', tenantId: 'payment-dev', environment: 'UAT' },
    spec: { name: 'Beta UAT', ownerTeamId: 'team-beta', endpointId: 'ep-pay-uat', credentialMode: 'service_account', credentialRef: 'cred-1', enabled: true, runtimeScope: 'dedicated' }
  }
  const rtTechUat = {
    apiVersion: CONFIG_API_VERSION,
    kind: 'Runtime',
    metadata: { id: 'rt-tech-uat', tenantId: 'technology-services', environment: 'UAT' },
    spec: { name: 'Tech UAT', ownerTeamId: 'team-tech', endpointId: 'ep-tech-uat', credentialMode: 'service_account', credentialRef: 'cred-1', enabled: true, runtimeScope: 'shared' }
  }
  const sharedImpact = {
    apiVersion: CONFIG_API_VERSION,
    kind: 'SharedService',
    metadata: { id: 'impact-analysis-v1', tenantId: 'technology-services', environment: 'UAT' },
    spec: {
      ownerTeamId: 'team-tech',
      serviceCategory: 'knowledge',
      runtimeId: 'rt-tech-uat',
      component: { kind: 'workflow', id: 'impact-analysis' },
      contractVersion: 'v1',
      inputSchemaRef: 'impact-req-v1',
      outputSchemaRef: 'impact-res-v1',
      dataClasses: ['repository-metadata'],
      visibility: 'listed',
      allowedTenantIds: ['payment-dev', 'insurance'],
      isolation: 'consumer-tenant'
    }
  }
  const subImpact = {
    apiVersion: CONFIG_API_VERSION,
    kind: 'ServiceSubscription',
    metadata: { id: 'sub-impact', tenantId: 'payment-dev', environment: 'UAT' },
    spec: {
      providerTenantId: 'technology-services',
      publicationId: 'impact-analysis-v1',
      contractVersion: 'v1',
      consumerRuntimeId: 'rt-alpha-uat',
      workflowId: 'software-delivery',
      stepId: 'impact',
      actions: ['invoke'],
      maxConcurrentRuns: 5,
      timeoutSeconds: 30,
      expiresAt: '2027-12-31T00:00:00Z'
    }
  }
  const rbAdmin = {
    apiVersion: CONFIG_API_VERSION,
    kind: 'RoleBinding',
    metadata: { id: 'rb-platform-admin' },
    spec: { subjectType: 'user', subjectId: 'user-root', role: 'platform_admin', sensitiveActions: [] }
  }
  const rbTeamAdminAlpha = {
    apiVersion: CONFIG_API_VERSION,
    kind: 'RoleBinding',
    metadata: { id: 'rb-alpha-admin', tenantId: 'payment-dev', environment: 'UAT' },
    spec: { subjectType: 'user', subjectId: 'user-bob', teamId: 'team-alpha', role: 'team_admin', sensitiveActions: [] }
  }
  const rbDevAlpha = {
    apiVersion: CONFIG_API_VERSION,
    kind: 'RoleBinding',
    metadata: { id: 'rb-alpha-dev', tenantId: 'payment-dev', environment: 'UAT' },
    spec: { subjectType: 'user', subjectId: 'user-dev', teamId: 'team-alpha', role: 'developer', sensitiveActions: [] }
  }

  const docs = [
    tenantPay,
    tenantIns,
    tenantTech,
    teamA,
    teamB,
    teamTech,
    rtAlphaUat,
    rtAlphaProd,
    rtBetaUat,
    rtTechUat,
    sharedImpact,
    subImpact,
    rbAdmin,
    rbTeamAdminAlpha,
    rbDevAlpha
  ]
  const map = new Map(docs.map((d) => [makeResourceKey(d), d]))
  return { docs, map, rtAlphaUat, rtAlphaProd, rtBetaUat, sharedImpact, subImpact, rbTeamAdminAlpha, rbDevAlpha, tenantPay }
}

test('HYB-05: Scoped team_admin (Team A UAT) cannot modify Team B, PROD, or read their raw YAML', () => {
  const { docs, map, rtAlphaUat, rtAlphaProd, rtBetaUat } = buildFixture()
  const bobAuthz = {
    isPlatformAdmin: false,
    managedScopes: [{ teamId: 'team-alpha', environment: 'UAT' }],
    teamIds: ['team-alpha', 'team-beta'],
    tenantIds: ['payment-dev']
  }

  // Per-resource YAML visibility
  assert.equal(evaluateResourceAccess({ authz: bobAuthz, doc: rtAlphaUat, existingMap: map }).canViewYaml, true)
  assert.equal(evaluateResourceAccess({ authz: bobAuthz, doc: rtBetaUat, existingMap: map }).canViewYaml, false)
  assert.equal(evaluateResourceAccess({ authz: bobAuthz, doc: rtAlphaProd, existingMap: map }).canViewYaml, false)

  // rbac.ts helpers respect environment
  const principal = {
    id: 'user-bob',
    username: 'bob',
    displayName: 'Bob',
    status: 'active',
    issuer: 'local',
    subject: null,
    teamIds: ['team-alpha', 'team-beta'],
    tenantIds: ['payment-dev'],
    sessionId: 's1',
    expiresAt: '2099-01-01T00:00:00Z',
    csrfTokenHash: 'h'
  }
  const bindings = [
    { id: '1', subjectType: 'user', subjectId: 'user-bob', teamId: 'team-alpha', environment: 'UAT', runtimeId: null, role: 'team_admin', sensitiveActions: [], revision: 1 }
  ]
  assert.deepEqual(getDelegatedTeamAdminScopes(principal, bindings), [{ teamId: 'team-alpha', environment: 'UAT' }])
  assert.equal(canManageTeamInScope(principal, bindings, { teamId: 'team-alpha', environment: 'UAT' }), true)
  assert.equal(canManageTeamInScope(principal, bindings, { teamId: 'team-alpha', environment: 'PROD' }), false)
  assert.equal(canManageTeamInScope(principal, bindings, { teamId: 'team-beta', environment: 'UAT' }), false)

  // Platform Admin has NO default runtime.run
  const rootPrincipal = { ...principal, id: 'user-root' }
  const rootBindings = [
    { id: 'r1', subjectType: 'user', subjectId: 'user-root', teamId: null, environment: null, runtimeId: null, role: 'platform_admin', sensitiveActions: [], revision: 1 }
  ]
  assert.equal(
    evaluatePolicy(rootPrincipal, rootBindings, 'runtime.run', {
      type: 'runtime',
      teamId: 'team-alpha',
      environment: 'UAT',
      runtimeId: 'rt-alpha-uat'
    }).allow,
    false
  )

  // Batch plan with 1 legal + 1 out-of-scope (Team B) rejects entire batch
  const planBeta = evaluateConfigPlan({
    baseCommit: 'c1',
    actorId: 'user-bob',
    scopeType: 'tenant',
    tenantId: 'payment-dev',
    existingDocuments: docs,
    actorAuthorization: bobAuthz,
    changes: [
      {
        op: 'update',
        kind: 'Runtime',
        id: 'rt-alpha-uat',
        tenantId: 'payment-dev',
        environment: 'UAT',
        document: { ...rtAlphaUat, spec: { ...rtAlphaUat.spec, name: 'Alpha UAT Updated' } }
      },
      {
        op: 'update',
        kind: 'Runtime',
        id: 'rt-beta-uat',
        tenantId: 'payment-dev',
        environment: 'UAT',
        document: { ...rtBetaUat, spec: { ...rtBetaUat.spec, name: 'Beta Hack' } }
      }
    ]
  })
  assert.equal(planBeta.ok, false)
  assert.ok(planBeta.blockingReasons.some((b) => b.code === 'forbidden_out_of_scope'))

  // Team A PROD update rejected
  const planProd = evaluateConfigPlan({
    baseCommit: 'c1',
    actorId: 'user-bob',
    scopeType: 'tenant',
    tenantId: 'payment-dev',
    existingDocuments: docs,
    actorAuthorization: bobAuthz,
    changes: [
      {
        op: 'update',
        kind: 'Runtime',
        id: 'rt-alpha-prod',
        tenantId: 'payment-dev',
        environment: 'PROD',
        document: { ...rtAlphaProd, spec: { ...rtAlphaProd.spec, name: 'Alpha PROD Hack' } }
      }
    ]
  })
  assert.equal(planProd.ok, false)
  assert.ok(planProd.blockingReasons.some((b) => b.code === 'forbidden_out_of_scope'))
})

test('HYB-08: Subscription update requires dual-party approval; unpublish blocked with active subscription; provider revoke scoped', () => {
  const { docs, subImpact, sharedImpact } = buildFixture()
  const consumerAdmin = {
    isPlatformAdmin: false,
    managedScopes: [{ teamId: 'team-alpha', environment: 'UAT' }],
    teamIds: ['team-alpha'],
    tenantIds: ['payment-dev']
  }
  const providerAdmin = {
    isPlatformAdmin: false,
    managedScopes: [{ teamId: 'team-tech', environment: 'UAT' }],
    teamIds: ['team-tech'],
    tenantIds: ['technology-services']
  }

  // Consumer updates maxConcurrentRuns 5 -> 8 (expansion requires dual approval)
  const subExpand = evaluateConfigPlan({
    baseCommit: 'c1',
    actorId: 'user-bob',
    scopeType: 'tenant',
    tenantId: 'payment-dev',
    existingDocuments: docs,
    actorAuthorization: consumerAdmin,
    changes: [
      {
        op: 'update',
        kind: 'ServiceSubscription',
        id: 'sub-impact',
        tenantId: 'payment-dev',
        environment: 'UAT',
        document: { ...subImpact, spec: { ...subImpact.spec, maxConcurrentRuns: 8 } }
      }
    ]
  })
  assert.equal(subExpand.ok, true)
  assert.ok(subExpand.approvalRequirements.some((r) => r.role === 'tenant_reviewer'))
  assert.ok(subExpand.approvalRequirements.some((r) => r.role === 'provider_reviewer'))

  // Provider unpublishing while active subscription exists -> blocked
  const unpub = evaluateConfigPlan({
    baseCommit: 'c1',
    actorId: 'user-tech',
    scopeType: 'tenant',
    tenantId: 'technology-services',
    existingDocuments: docs,
    actorAuthorization: providerAdmin,
    changes: [
      { op: 'delete', kind: 'SharedService', id: 'impact-analysis-v1', tenantId: 'technology-services', environment: 'UAT' }
    ]
  })
  assert.equal(unpub.ok, false)
  assert.ok(unpub.blockingReasons.some((b) => b.code === 'missing_publication_ref'))

  // Provider shrinking allowedTenantIds removing payment-dev -> blocked
  const shrink = evaluateConfigPlan({
    baseCommit: 'c1',
    actorId: 'user-tech',
    scopeType: 'tenant',
    tenantId: 'technology-services',
    existingDocuments: docs,
    actorAuthorization: providerAdmin,
    changes: [
      {
        op: 'update',
        kind: 'SharedService',
        id: 'impact-analysis-v1',
        tenantId: 'technology-services',
        environment: 'UAT',
        document: { ...sharedImpact, spec: { ...sharedImpact.spec, allowedTenantIds: ['insurance'] } }
      }
    ]
  })
  assert.equal(shrink.ok, false)
  assert.ok(shrink.blockingReasons.some((b) => b.code === 'tenant_not_allowed_by_publication'))

  // Provider revoking specific consumer subscription -> allowed
  const provRevoke = evaluateConfigPlan({
    baseCommit: 'c1',
    actorId: 'user-tech',
    scopeType: 'tenant',
    tenantId: 'technology-services',
    existingDocuments: docs,
    actorAuthorization: providerAdmin,
    changes: [
      {
        op: 'delete',
        kind: 'ServiceSubscription',
        id: 'sub-impact',
        tenantId: 'payment-dev',
        environment: 'UAT'
      }
    ]
  })
  assert.equal(provRevoke.ok, true)
})

test('HYB-09: Team Admin can only delegate general roles, cannot self-grant or touch admin roles', () => {
  const { docs, rbTeamAdminAlpha, rbDevAlpha } = buildFixture()
  const bobAuthz = {
    isPlatformAdmin: false,
    managedScopes: [{ teamId: 'team-alpha', environment: 'UAT' }],
    teamIds: ['team-alpha'],
    tenantIds: ['payment-dev']
  }

  // Legal general role grant
  const okPlan = evaluateConfigPlan({
    baseCommit: 'c1',
    actorId: 'user-bob',
    scopeType: 'tenant',
    tenantId: 'payment-dev',
    existingDocuments: docs,
    actorAuthorization: bobAuthz,
    changes: [
      {
        op: 'create',
        kind: 'RoleBinding',
        id: 'rb-new-viewer',
        tenantId: 'payment-dev',
        environment: 'UAT',
        document: {
          apiVersion: CONFIG_API_VERSION,
          kind: 'RoleBinding',
          metadata: { id: 'rb-new-viewer', tenantId: 'payment-dev', environment: 'UAT' },
          spec: { subjectType: 'user', subjectId: 'user-cletus', teamId: 'team-alpha', role: 'viewer', sensitiveActions: [] }
        }
      }
    ]
  })
  assert.equal(okPlan.ok, true)

  // Granting team_admin -> blocked
  const adminGrant = evaluateConfigPlan({
    baseCommit: 'c1',
    actorId: 'user-bob',
    scopeType: 'tenant',
    tenantId: 'payment-dev',
    existingDocuments: docs,
    actorAuthorization: bobAuthz,
    changes: [
      {
        op: 'create',
        kind: 'RoleBinding',
        id: 'rb-escalate',
        tenantId: 'payment-dev',
        environment: 'UAT',
        document: {
          apiVersion: CONFIG_API_VERSION,
          kind: 'RoleBinding',
          metadata: { id: 'rb-escalate', tenantId: 'payment-dev', environment: 'UAT' },
          spec: { subjectType: 'user', subjectId: 'user-cletus', teamId: 'team-alpha', role: 'team_admin', sensitiveActions: [] }
        }
      }
    ]
  })
  assert.equal(adminGrant.ok, false)
  assert.ok(adminGrant.blockingReasons.some((b) => b.code === 'forbidden_role_delegation'))

  // Self-grant -> blocked
  const selfGrant = evaluateConfigPlan({
    baseCommit: 'c1',
    actorId: 'user-bob',
    scopeType: 'tenant',
    tenantId: 'payment-dev',
    existingDocuments: docs,
    actorAuthorization: bobAuthz,
    changes: [
      {
        op: 'update',
        kind: 'RoleBinding',
        id: 'rb-alpha-admin',
        tenantId: 'payment-dev',
        environment: 'UAT',
        document: { ...rbTeamAdminAlpha, spec: { ...rbTeamAdminAlpha.spec, role: 'platform_admin' } }
      }
    ]
  })
  assert.equal(selfGrant.ok, false)
  assert.ok(selfGrant.blockingReasons.some((b) => b.code === 'forbidden_role_delegation'))

  // Removing a general role binding -> allowed
  const removeDev = evaluateConfigPlan({
    baseCommit: 'c1',
    actorId: 'user-bob',
    scopeType: 'tenant',
    tenantId: 'payment-dev',
    existingDocuments: docs,
    actorAuthorization: bobAuthz,
    changes: [
      { op: 'delete', kind: 'RoleBinding', id: rbDevAlpha.metadata.id, tenantId: 'payment-dev', environment: 'UAT' }
    ]
  })
  assert.equal(removeDev.ok, true)
})

test('HYB-10: Tenant removal requires plan and non-admin cannot modify Tenant via tenant scope', () => {
  const { docs } = buildFixture()
  const bobAuthz = {
    isPlatformAdmin: false,
    managedScopes: [{ teamId: 'team-alpha', environment: 'UAT' }],
    teamIds: ['team-alpha'],
    tenantIds: ['payment-dev']
  }
  const rootAuthz = {
    isPlatformAdmin: true,
    managedScopes: [],
    teamIds: [],
    tenantIds: ['payment-dev', 'insurance', 'technology-services']
  }

  // Non-admin blocked
  const bobTenant = evaluateConfigPlan({
    baseCommit: 'c1',
    actorId: 'user-bob',
    scopeType: 'tenant',
    tenantId: 'payment-dev',
    existingDocuments: docs,
    actorAuthorization: bobAuthz,
    changes: [
      { op: 'delete', kind: 'Tenant', id: 'payment-dev', reason: 'try delete' }
    ]
  })
  assert.equal(bobTenant.ok, false)

  // Platform admin delete without plan reason -> blocked
  const noReason = evaluateConfigPlan({
    baseCommit: 'c1',
    actorId: 'user-root',
    scopeType: 'platform',
    existingDocuments: docs,
    actorAuthorization: rootAuthz,
    changes: [
      { op: 'delete', kind: 'Tenant', id: 'insurance' }
    ]
  })
  assert.equal(noReason.ok, false)
  assert.ok(noReason.blockingReasons.some((b) => b.code === 'tenant_removal_requires_plan'))

  // Platform admin delete with reason on empty tenant -> allowed with platform_reviewer requirement
  const withReason = evaluateConfigPlan({
    baseCommit: 'c1',
    actorId: 'user-root',
    scopeType: 'platform',
    existingDocuments: docs,
    actorAuthorization: rootAuthz,
    changes: [
      { op: 'delete', kind: 'Tenant', id: 'insurance', reason: '相依清單為空，冷備份保留 90 天' }
    ]
  })
  assert.equal(withReason.ok, true)
  assert.ok(withReason.approvalRequirements.some((r) => r.rule === 'tenant_removal'))
})
