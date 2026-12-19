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
      if (spec.startsWith('@/')) {
        const sub = spec.slice(2)
        return loadFile(resolve(srcRoot, sub.endsWith('.ts') ? sub : sub + '.ts'))
      }
      return requireFromHere(spec)
    }, exportsObj)
    return exportsObj
  }
  return loadFile(resolve(srcRoot, 'lib/server/controlPlane', relPath))
}

const {
  CONFIG_API_VERSION,
  evaluateConfigPlan,
  evaluateEffectiveSubscription,
  evaluateMigrationSwitchReadiness,
  makeResourceKey,
  parseAndValidateResource,
  validateSnapshotGraph,
  verifyMergeAndApprovalEvidence
} = loadCp('configAsCode.ts')
const { parseSafeYaml, serializeCanonicalYaml } = loadCp('configYaml.ts')
const {
  mintDelegationToken,
  selectConsumerDataPartition,
  verifyDelegationToken
} = loadCp('hybridExecution.ts')
const { guardLegacyConfigWrite } = loadCp('tenants.ts')

test('versioned preflight uses applied database state without requiring Git freshness', async () => {
  const source = readFileSync(resolve(srcRoot, 'lib/server/controlPlane/hybridExecution.ts'), 'utf8')
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const exports = {}
  const subscription = { id: 'sub', provider_tenant_id: 'provider', publication_id: 'pub', contract_version: 'v1', step_id: 'step', max_concurrent_runs: 2, expires_at: new Date(Date.now() + 60000), status: 'active', applied_commit: 'versioned', provider_runtime_id: 'provider-runtime', provider_owner_team_id: 'team', pub_status: 'active' }
  let suspensions = []
  const cpDb = { query: async sql => {
    if (sql.includes('FROM cp_service_subscriptions')) return { rows: [subscription] }
    if (sql.includes('FROM cp_config_suspensions')) return { rows: suspensions }
    return { rows: [] }
  } }
  let mode = 'versioned'
  Function('require', 'exports', js)(spec => {
    if (spec === './db') return { cpDb }
    if (spec === './config') return { getGitOpsSourceConfig: () => ({ freshnessTtlSeconds: 60 }), getConfigManagementMode: () => mode }
    if (spec === './configAsCode') return { evaluateEffectiveSubscription }
    if (spec === './configStore') return { getSyncState: async () => ({ syncState: 'Unknown', lastCheckedAt: null }) }
    return requireFromHere(spec)
  }, exports)
  const params = { consumerTenantId: 'consumer', consumerRuntimeId: 'runtime', environment: 'UAT', workflowId: 'workflow', requiredSteps: [{ stepId: 'step', mode: 'remote', requiredPublicationId: 'pub', requiredContractVersion: 'v1' }] }
  const versioned = await exports.runWorkflowPreflight(params)
  assert.equal(versioned.steps[0].reasonCode, 'allowed')
  assert.equal(versioned.canStart, false, 'caller-supplied steps cannot prove the workflow is complete')
  assert.ok(versioned.steps.some(s => s.reasonCode === 'workflow_definition_unverified'))
  const wrongPublication = await exports.runWorkflowPreflight({ ...params, requiredSteps: [{ ...params.requiredSteps[0], requiredPublicationId: 'other-pub' }] })
  assert.equal(wrongPublication.steps[0].reasonCode, 'publication_mismatch')
  const forged = await exports.runWorkflowPreflight({ ...params, workflowId: 'nonexistent', requiredSteps: [{ stepId: 'step', mode: 'local' }] })
  assert.equal(forged.canStart, false)
  assert.ok(forged.steps.some(s => s.reasonCode === 'workflow_definition_unverified'))
  suspensions = [{ target_kind: 'ServiceSubscription', target_id: 'sub', active: true }]
  assert.equal((await exports.runWorkflowPreflight(params)).steps[0].reasonCode, 'emergency_suspended')
  suspensions = []
  subscription.expires_at = new Date(Date.now() - 1000)
  assert.equal((await exports.runWorkflowPreflight(params)).steps[0].reasonCode, 'subscription_expired')
  subscription.expires_at = new Date(Date.now() + 60000)
  subscription.applied_commit = null
  assert.equal((await exports.runWorkflowPreflight(params)).steps[0].reasonCode, 'not_applied')
  subscription.applied_commit = 'versioned'
  mode = 'gitops'
  const gitops = await exports.runWorkflowPreflight(params)
  assert.equal(gitops.steps[0].reasonCode, 'sync_state_unknown')
})

const APPROVED_ENDPOINTS = [
  { id: 'ep-tech-uat', label: 'Tech UAT', baseUrl: 'http://127.0.0.1:7801', allowedEnvironments: ['UAT'] },
  { id: 'ep-pay-uat', label: 'Payment UAT', baseUrl: 'http://127.0.0.1:7802', allowedEnvironments: ['UAT'] },
  { id: 'ep-ins-uat', label: 'Insurance UAT', baseUrl: 'http://127.0.0.1:7803', allowedEnvironments: ['UAT'] },
  { id: 'ep-pay-prod', label: 'Payment PROD', baseUrl: 'http://127.0.0.1:7804', allowedEnvironments: ['PROD'] }
]
const APPROVED_CREDENTIALS = [
  { id: 'cred-tech-uat', label: 'Tech UAT Cred', vaultKvPath: 'kv/tech-uat', allowedEnvironments: ['UAT'] },
  { id: 'cred-pay-uat', label: 'Pay UAT Cred', vaultKvPath: 'kv/pay-uat', allowedEnvironments: ['UAT'] },
  { id: 'cred-ins-uat', label: 'Ins UAT Cred', vaultKvPath: 'kv/ins-uat', allowedEnvironments: ['UAT'] },
  { id: 'cred-pay-prod', label: 'Pay PROD Cred', vaultKvPath: 'kv/pay-prod', allowedEnvironments: ['PROD'] }
]

function makeThreeTenantBaseline() {
  const rawDocs = [
    {
      apiVersion: CONFIG_API_VERSION,
      kind: 'Tenant',
      metadata: { id: 'technology-services' },
      spec: { orgUnitId: 'ou-tech', name: '技術服務處', isolationMode: 'dedicated_schema', environments: ['UAT', 'PROD'], quota: { maxConcurrentRuns: 20 } }
    },
    {
      apiVersion: CONFIG_API_VERSION,
      kind: 'Tenant',
      metadata: { id: 'payment-dev' },
      spec: { orgUnitId: 'ou-pay', name: '支付開發課', isolationMode: 'dedicated_schema', environments: ['UAT', 'PROD'], quota: { maxConcurrentRuns: 10 } }
    },
    {
      apiVersion: CONFIG_API_VERSION,
      kind: 'Tenant',
      metadata: { id: 'insurance' },
      spec: { orgUnitId: 'ou-ins', name: '保險系統部', isolationMode: 'dedicated_schema', environments: ['UAT', 'PROD'], quota: { maxConcurrentRuns: 10 } }
    },
    {
      apiVersion: CONFIG_API_VERSION,
      kind: 'Team',
      metadata: { id: 'knowledge-team', tenantId: 'technology-services' },
      spec: { name: 'Knowledge Team', memberSource: 'local', memberIds: ['u-tech-admin'] }
    },
    {
      apiVersion: CONFIG_API_VERSION,
      kind: 'Team',
      metadata: { id: 'payment-team', tenantId: 'payment-dev' },
      spec: { name: 'Payment Team', memberSource: 'local', memberIds: ['u-pay-admin', 'u-pay-dev'] }
    },
    {
      apiVersion: CONFIG_API_VERSION,
      kind: 'Team',
      metadata: { id: 'insurance-team', tenantId: 'insurance' },
      spec: { name: 'Insurance Team', memberSource: 'local', memberIds: ['u-ins-admin'] }
    },
    {
      apiVersion: CONFIG_API_VERSION,
      kind: 'RoleBinding',
      metadata: { id: 'rb-platform-admin' },
      spec: { subjectType: 'user', subjectId: 'u-platform-admin', role: 'platform_admin', sensitiveActions: [] }
    },
    {
      apiVersion: CONFIG_API_VERSION,
      kind: 'Runtime',
      metadata: { id: 'knowledge-uat', tenantId: 'technology-services', environment: 'UAT' },
      spec: { name: 'Knowledge UAT', ownerTeamId: 'knowledge-team', endpointId: 'ep-tech-uat', credentialMode: 'service_account', credentialRef: 'cred-tech-uat', enabled: true, serviceCategory: 'knowledge' }
    },
    {
      apiVersion: CONFIG_API_VERSION,
      kind: 'Runtime',
      metadata: { id: 'payment-uat', tenantId: 'payment-dev', environment: 'UAT' },
      spec: { name: 'Payment UAT', ownerTeamId: 'payment-team', endpointId: 'ep-pay-uat', credentialMode: 'service_account', credentialRef: 'cred-pay-uat', enabled: true, serviceCategory: 'development' }
    },
    {
      apiVersion: CONFIG_API_VERSION,
      kind: 'Runtime',
      metadata: { id: 'insurance-uat', tenantId: 'insurance', environment: 'UAT' },
      spec: { name: 'Insurance UAT', ownerTeamId: 'insurance-team', endpointId: 'ep-ins-uat', credentialMode: 'service_account', credentialRef: 'cred-ins-uat', enabled: true, serviceCategory: 'development' }
    },
    {
      apiVersion: CONFIG_API_VERSION,
      kind: 'SharedService',
      metadata: { id: 'impact-analysis-v1', tenantId: 'technology-services', environment: 'UAT' },
      spec: {
        ownerTeamId: 'knowledge-team',
        serviceCategory: 'knowledge',
        runtimeId: 'knowledge-uat',
        component: { kind: 'workflow', id: 'impact-analysis' },
        contractVersion: 'v1',
        inputSchemaRef: 'impact-request-v1',
        outputSchemaRef: 'impact-summary-v1',
        dataClasses: ['repository-metadata'],
        visibility: 'listed',
        allowedTenantIds: ['payment-dev', 'insurance'],
        isolation: 'consumer-tenant'
      }
    }
  ]

  return rawDocs.map((d) => {
    const res = parseAndValidateResource(d, {
      approvedEndpoints: APPROVED_ENDPOINTS,
      approvedCredentials: APPROVED_CREDENTIALS
    })
    assert.equal(res.ok, true, JSON.stringify(res))
    return res.document
  })
}

test('CFG-01: Form JSON, YAML, and Git produce identical canonical output and digest', () => {
  const formObj = {
    apiVersion: 'agent-platform/v1alpha1',
    kind: 'ServiceSubscription',
    metadata: {
      tenantId: 'payment-dev',
      environment: 'UAT',
      id: 'delivery-impact'
    },
    spec: {
      providerTenantId: 'technology-services',
      publicationId: 'impact-analysis-v1',
      contractVersion: 'v1',
      consumerRuntimeId: 'payment-uat',
      workflowId: 'software-delivery',
      stepId: 'impact',
      actions: ['invoke'],
      maxConcurrentRuns: 5,
      timeoutSeconds: 30,
      expiresAt: '2027-12-31T00:00:00Z'
    }
  }

  const yamlText = `
apiVersion: agent-platform/v1alpha1
kind: ServiceSubscription
metadata:
  id: delivery-impact
  environment: UAT
  tenantId: payment-dev
spec:
  timeoutSeconds: 30
  maxConcurrentRuns: 5
  actions: [invoke]
  stepId: impact
  workflowId: software-delivery
  consumerRuntimeId: payment-uat
  contractVersion: v1
  publicationId: impact-analysis-v1
  providerTenantId: technology-services
  expiresAt: "2027-12-31T00:00:00Z"
`
  const fromForm = parseAndValidateResource(formObj)
  const fromYaml = parseAndValidateResource(yamlText)
  const fromGit = parseAndValidateResource(serializeCanonicalYaml(fromForm.ok ? fromForm.document : {}), {
    filePath: 'tenants/payment-dev/UAT/ServiceSubscription/delivery-impact.yaml'
  })

  assert.equal(fromForm.ok, true)
  assert.equal(fromYaml.ok, true)
  assert.equal(fromGit.ok, true)
  assert.equal(fromForm.canonical, fromYaml.canonical)
  assert.equal(fromForm.canonical, fromGit.canonical)
  assert.equal(fromForm.digest, fromYaml.digest)
  assert.equal(fromForm.digest, fromGit.digest)
})

test('CFG-01: rejects duplicate keys, unknown version, self-declared status, cross-tenant path, secrets, arbitrary URL, and cycles', () => {
  // Duplicate key in YAML
  assert.throws(() => parseSafeYaml('apiVersion: a\napiVersion: b\n'), /Duplicate key/)

  // Unknown apiVersion
  const badVer = parseAndValidateResource({
    apiVersion: 'agent-platform/v99',
    kind: 'Tenant',
    metadata: { id: 't1' },
    spec: { orgUnitId: 'o1', name: 'T1' }
  })
  assert.equal(badVer.ok, false)
  assert.ok(badVer.issues.some((i) => i.code === 'unsupported_api_version'))

  // Self-declared status/approvedBy
  const selfApproved = parseAndValidateResource({
    apiVersion: CONFIG_API_VERSION,
    kind: 'Tenant',
    metadata: { id: 't1' },
    spec: { orgUnitId: 'o1', name: 'T1', approvedBy: 'alice', status: 'active' }
  })
  assert.equal(selfApproved.ok, false)
  assert.ok(selfApproved.issues.some((i) => i.code === 'self_declared_status_forbidden'))

  // Cross-tenant file path & symlink & path traversal
  const doc = makeThreeTenantBaseline().find((d) => d.kind === 'SharedService')
  const crossPath = parseAndValidateResource(doc, {
    filePath: 'tenants/payment-dev/UAT/SharedService/impact-analysis-v1.yaml'
  })
  assert.equal(crossPath.ok, false)
  assert.ok(crossPath.issues.some((i) => i.code === 'cross_tenant_path_mismatch'))

  const traversal = parseAndValidateResource(doc, {
    filePath: 'tenants/technology-services/../payment-dev/UAT/SharedService/impact-analysis-v1.yaml'
  })
  assert.equal(traversal.ok, false)
  assert.ok(traversal.issues.some((i) => i.code === 'invalid_config_path'))

  const symlinkRes = parseAndValidateResource(doc, {
    filePath: 'tenants/technology-services/UAT/SharedService/impact-analysis-v1.yaml',
    isSymlink: true
  })
  assert.equal(symlinkRes.ok, false)
  assert.ok(symlinkRes.issues.some((i) => i.code === 'symlink_forbidden'))

  // Plaintext secret & arbitrary URL & redacted placeholder
  const secretRt = parseAndValidateResource(
    {
      apiVersion: CONFIG_API_VERSION,
      kind: 'Runtime',
      metadata: { id: 'rt-bad', tenantId: 'payment-dev', environment: 'UAT' },
      spec: {
        name: 'Bad',
        ownerTeamId: 'payment-team',
        endpointId: 'https://evil.example.com',
        credentialMode: 'service_account',
        credentialRef: '[REDACTED]'
      }
    },
    { approvedEndpoints: APPROVED_ENDPOINTS, approvedCredentials: APPROVED_CREDENTIALS }
  )
  assert.equal(secretRt.ok, false)
  assert.ok(secretRt.issues.some((i) => i.code === 'arbitrary_url_forbidden'))
  assert.ok(secretRt.issues.some((i) => i.code === 'redacted_value_cannot_overwrite'))

  // Cross-environment subscription & circular dependency
  const baseline = makeThreeTenantBaseline()
  const prodRt = parseAndValidateResource(
    {
      apiVersion: CONFIG_API_VERSION,
      kind: 'Runtime',
      metadata: { id: 'payment-prod', tenantId: 'payment-dev', environment: 'PROD' },
      spec: { name: 'Pay PROD', ownerTeamId: 'payment-team', endpointId: 'ep-pay-prod', credentialMode: 'service_account', credentialRef: 'cred-pay-prod' }
    },
    { approvedEndpoints: APPROVED_ENDPOINTS, approvedCredentials: APPROVED_CREDENTIALS }
  )
  assert.equal(prodRt.ok, true)

  const crossEnvSub = parseAndValidateResource({
    apiVersion: CONFIG_API_VERSION,
    kind: 'ServiceSubscription',
    metadata: { id: 'bad-cross-env', tenantId: 'payment-dev', environment: 'PROD' },
    spec: {
      providerTenantId: 'technology-services',
      publicationId: 'impact-analysis-v1',
      contractVersion: 'v1',
      consumerRuntimeId: 'payment-prod',
      workflowId: 'software-delivery',
      stepId: 'impact',
      expiresAt: '2027-12-31T00:00:00Z'
    }
  })
  assert.equal(crossEnvSub.ok, true)
  const crossEnvGraph = validateSnapshotGraph([...baseline, prodRt.document, crossEnvSub.document])
  assert.equal(crossEnvGraph.ok, false)
  assert.ok(crossEnvGraph.issues.some((i) => i.code === 'cross_environment_ref_forbidden'))

  // Circular dependency: payment-dev/software-delivery -> technology-services/impact-analysis -> payment-dev/software-delivery
  const paySvc = parseAndValidateResource({
    apiVersion: CONFIG_API_VERSION,
    kind: 'SharedService',
    metadata: { id: 'delivery-v1', tenantId: 'payment-dev', environment: 'UAT' },
    spec: {
      ownerTeamId: 'payment-team',
      serviceCategory: 'development',
      runtimeId: 'payment-uat',
      component: { kind: 'workflow', id: 'software-delivery' },
      contractVersion: 'v1',
      inputSchemaRef: 'in-v1',
      outputSchemaRef: 'out-v1',
      visibility: 'listed',
      allowedTenantIds: ['technology-services']
    }
  })
  const subAtoB = parseAndValidateResource({
    apiVersion: CONFIG_API_VERSION,
    kind: 'ServiceSubscription',
    metadata: { id: 'sub-ab', tenantId: 'payment-dev', environment: 'UAT' },
    spec: {
      providerTenantId: 'technology-services',
      publicationId: 'impact-analysis-v1',
      contractVersion: 'v1',
      consumerRuntimeId: 'payment-uat',
      workflowId: 'software-delivery',
      stepId: 's1',
      expiresAt: '2027-12-31T00:00:00Z'
    }
  })
  const subBtoA = parseAndValidateResource({
    apiVersion: CONFIG_API_VERSION,
    kind: 'ServiceSubscription',
    metadata: { id: 'sub-ba', tenantId: 'technology-services', environment: 'UAT' },
    spec: {
      providerTenantId: 'payment-dev',
      publicationId: 'delivery-v1',
      contractVersion: 'v1',
      consumerRuntimeId: 'knowledge-uat',
      workflowId: 'impact-analysis',
      stepId: 's1',
      expiresAt: '2027-12-31T00:00:00Z'
    }
  })
  const cycleGraph = validateSnapshotGraph([...baseline, paySvc.document, subAtoB.document, subBtoA.document])
  assert.equal(cycleGraph.ok, false)
  assert.ok(cycleGraph.issues.some((i) => i.code === 'circular_dependency_forbidden'))
})

test('CFG-02: Migration readiness blocks unattributed, drifted, last-admin-loss, and guards legacy writes in gitops mode', () => {
  const blocked = evaluateMigrationSwitchReadiness({
    unattributedTeamCount: 1,
    unattributedRuntimeCount: 0,
    unattributedBindingCount: 0,
    expectedPreFreezeRevisionHash: 'h1',
    actualPreFreezeRevisionHash: 'h2',
    activePlatformAdminCount: 0,
    shadowDiffCount: 2,
    externalAuthzEnforcementProven: false
  })
  assert.equal(blocked.ready, false)
  assert.equal(blocked.blockingReasons.length, 5)

  const ready = evaluateMigrationSwitchReadiness({
    unattributedTeamCount: 0,
    unattributedRuntimeCount: 0,
    unattributedBindingCount: 0,
    expectedPreFreezeRevisionHash: 'h1',
    actualPreFreezeRevisionHash: 'h1',
    activePlatformAdminCount: 2,
    shadowDiffCount: 0,
    externalAuthzEnforcementProven: true
  })
  assert.equal(ready.ready, true)
  assert.equal(evaluateMigrationSwitchReadiness({
    unattributedTeamCount: -1, unattributedRuntimeCount: 0, unattributedBindingCount: 0,
    expectedPreFreezeRevisionHash: '', actualPreFreezeRevisionHash: '',
    activePlatformAdminCount: 1, shadowDiffCount: 0, externalAuthzEnforcementProven: true
  }).ready, false)
  assert.equal(evaluateMigrationSwitchReadiness({
    unattributedTeamCount: 0, unattributedRuntimeCount: 0, unattributedBindingCount: 0,
    expectedPreFreezeRevisionHash: 'h1', actualPreFreezeRevisionHash: 'h1',
    activePlatformAdminCount: 1, shadowDiffCount: Number.NaN, externalAuthzEnforcementProven: true
  }).ready, false)

  // Legacy write guard
  const prevMode = process.env.CONTROL_PLANE_CONFIG_MODE
  try {
    process.env.CONTROL_PLANE_CONFIG_MODE = 'legacy'
    assert.equal(guardLegacyConfigWrite('req-1', '/api/control-plane/v1/platform/config/plans'), null)

    process.env.CONTROL_PLANE_CONFIG_MODE = 'gitops'
    const resp = guardLegacyConfigWrite('req-2', '/api/control-plane/v1/platform/config/plans')
    assert.ok(resp)
    assert.equal(resp.status, 409)
  } finally {
    if (prevMode === undefined) delete process.env.CONTROL_PLANE_CONFIG_MODE
    else process.env.CONTROL_PLANE_CONFIG_MODE = prevMode
  }
})

test('CFG revision checks require an observed current revision for updates and deletes', () => {
  const documents = makeThreeTenantBaseline()
  const doc = documents.find(d => d.kind === 'Tenant')
  const key = makeResourceKey(doc)
  const changes = [{ op: 'delete', kind: 'Tenant', id: doc.metadata.id, reason: 'Retire after transfer' }]
  const base = {
    baseCommit: 'commit-001', actorId: 'admin', scopeType: 'platform',
    existingDocuments: documents, existingRevisions: new Map([[key, 3]]), changes
  }
  assert(evaluateConfigPlan(base).blockingReasons.some(i => i.code === 'expected_revision_required'))
  assert(evaluateConfigPlan({ ...base, changes: [{ ...changes[0], expectedRevision: 2 }] }).blockingReasons.some(i => i.code === 'revision_conflict'))
  assert(evaluateConfigPlan({ ...base, existingRevisions: new Map(), changes: [{ ...changes[0], expectedRevision: 3 }] }).blockingReasons.some(i => i.code === 'current_revision_unavailable'))
})

test('CFG-03 / CFG-04 / CFG-08: Dual-party cross-tenant approval, anti-self-approval, anti-impersonation, and revoke cannot smuggle expansion', () => {
  const baseline = makeThreeTenantBaseline()
  const newSub = {
    apiVersion: CONFIG_API_VERSION,
    kind: 'ServiceSubscription',
    metadata: { id: 'delivery-impact', tenantId: 'payment-dev', environment: 'UAT' },
    spec: {
      providerTenantId: 'technology-services',
      publicationId: 'impact-analysis-v1',
      contractVersion: 'v1',
      consumerRuntimeId: 'payment-uat',
      workflowId: 'software-delivery',
      stepId: 'impact',
      actions: ['invoke'],
      maxConcurrentRuns: 5,
      timeoutSeconds: 30,
      expiresAt: '2027-12-31T00:00:00Z'
    }
  }

  const plan = evaluateConfigPlan({
    baseCommit: 'commit-001',
    actorId: 'u-pay-dev',
    scopeType: 'tenant',
    tenantId: 'payment-dev',
    existingDocuments: baseline,
    changes: [{ op: 'create', kind: 'ServiceSubscription', id: 'delivery-impact', tenantId: 'payment-dev', environment: 'UAT', document: newSub }],
    requirePlatformAdmin: true
  })
  assert.equal(plan.ok, true, JSON.stringify(plan.blockingReasons))
  assert.ok(plan.approvalRequirements.some((r) => r.rule === 'cross_tenant_consumer_approval' && r.tenantId === 'payment-dev'))
  assert.ok(plan.approvalRequirements.some((r) => r.rule === 'cross_tenant_provider_approval' && r.tenantId === 'technology-services'))

  // 1. Direct push (no PR) rejected
  const directPush = verifyMergeAndApprovalEvidence({
    trustedRepoId: 'platform-config-repo',
    trustedBranch: 'main',
    expectedBaseCommit: 'commit-001',
    expectedDigest: plan.digest,
    requirements: plan.approvalRequirements,
    evidence: {
      repoId: 'platform-config-repo',
      branch: 'main',
      prRef: null,
      authorId: 'u-pay-dev',
      claimedAuthorId: 'u-pay-dev',
      baseCommit: 'commit-001',
      mergedCommit: 'commit-002',
      diffDigest: plan.digest,
      approvals: []
    }
  })
  assert.equal(directPush.ok, false)
  assert.ok(directPush.reasons.includes('direct_push_forbidden'))

  // 2. Same person representing both consumer & provider rejected
  const samePersonBothSides = verifyMergeAndApprovalEvidence({
    trustedRepoId: 'platform-config-repo',
    trustedBranch: 'main',
    expectedBaseCommit: 'commit-001',
    expectedDigest: plan.digest,
    requirements: plan.approvalRequirements,
    evidence: {
      repoId: 'platform-config-repo',
      branch: 'main',
      prRef: 'pr/101',
      authorId: 'u-pay-dev',
      claimedAuthorId: 'u-pay-dev',
      baseCommit: 'commit-001',
      mergedCommit: 'commit-002',
      diffDigest: plan.digest,
      approvals: [
        { reviewerId: 'u-dual', role: 'tenant_reviewer', tenantId: 'payment-dev', approvedDigest: plan.digest, approvedBaseCommit: 'commit-001', approvedAt: new Date().toISOString(), reviewerActive: true, reviewerStillAuthorized: true },
        { reviewerId: 'u-dual', role: 'provider_reviewer', tenantId: 'technology-services', approvedDigest: plan.digest, approvedBaseCommit: 'commit-001', approvedAt: new Date().toISOString(), reviewerActive: true, reviewerStillAuthorized: true }
      ]
    }
  })
  assert.equal(samePersonBothSides.ok, false)
  assert.ok(samePersonBothSides.reasons.includes('missing_approval:cross_tenant_provider_approval'))

  // 3. Reviewer permission revoked before apply rejected
  const revokedReviewer = verifyMergeAndApprovalEvidence({
    trustedRepoId: 'platform-config-repo',
    trustedBranch: 'main',
    expectedBaseCommit: 'commit-001',
    expectedDigest: plan.digest,
    requirements: plan.approvalRequirements,
    evidence: {
      repoId: 'platform-config-repo',
      branch: 'main',
      prRef: 'pr/101',
      authorId: 'u-pay-dev',
      claimedAuthorId: 'u-pay-dev',
      baseCommit: 'commit-001',
      mergedCommit: 'commit-002',
      diffDigest: plan.digest,
      approvals: [
        { reviewerId: 'u-pay-admin', role: 'tenant_reviewer', tenantId: 'payment-dev', approvedDigest: plan.digest, approvedBaseCommit: 'commit-001', approvedAt: new Date().toISOString(), reviewerActive: true, reviewerStillAuthorized: false },
        { reviewerId: 'u-tech-admin', role: 'provider_reviewer', tenantId: 'technology-services', approvedDigest: plan.digest, approvedBaseCommit: 'commit-001', approvedAt: new Date().toISOString(), reviewerActive: true, reviewerStillAuthorized: true }
      ]
    }
  })
  assert.equal(revokedReviewer.ok, false)
  assert.ok(revokedReviewer.reasons.includes('reviewer_permission_revoked'))

  // 4. Two distinct active authorized reviewers pass!
  const validDual = verifyMergeAndApprovalEvidence({
    trustedRepoId: 'platform-config-repo',
    trustedBranch: 'main',
    expectedBaseCommit: 'commit-001',
    expectedDigest: plan.digest,
    requirements: plan.approvalRequirements,
    evidence: {
      repoId: 'platform-config-repo',
      branch: 'main',
      prRef: 'pr/101',
      authorId: 'u-pay-dev',
      claimedAuthorId: 'u-pay-dev',
      baseCommit: 'commit-001',
      mergedCommit: 'commit-002',
      diffDigest: plan.digest,
      approvals: [
        { reviewerId: 'u-pay-admin', role: 'tenant_reviewer', tenantId: 'payment-dev', approvedDigest: plan.digest, approvedBaseCommit: 'commit-001', approvedAt: new Date().toISOString(), reviewerActive: true, reviewerStillAuthorized: true },
        { reviewerId: 'u-tech-admin', role: 'provider_reviewer', tenantId: 'technology-services', approvedDigest: plan.digest, approvedBaseCommit: 'commit-001', approvedAt: new Date().toISOString(), reviewerActive: true, reviewerStillAuthorized: true }
      ]
    }
  })
  assert.equal(validDual.ok, true)

  // 5. Revoke PR smuggling expansion rejected
  const smugglePlan = evaluateConfigPlan({
    baseCommit: 'commit-002',
    actorId: 'u-pay-admin',
    scopeType: 'tenant',
    tenantId: 'payment-dev',
    existingDocuments: plan.nextDocuments,
    changes: [
      { op: 'delete', kind: 'ServiceSubscription', id: 'delivery-impact', tenantId: 'payment-dev', environment: 'UAT' },
      {
        op: 'create',
        kind: 'RoleBinding',
        id: 'rb-smuggle',
        tenantId: 'payment-dev',
        environment: 'UAT',
        document: {
          apiVersion: CONFIG_API_VERSION,
          kind: 'RoleBinding',
          metadata: { id: 'rb-smuggle', tenantId: 'payment-dev', environment: 'UAT' },
          spec: { subjectType: 'user', subjectId: 'u-pay-dev', teamId: 'payment-team', role: 'operator', sensitiveActions: [] }
        }
      }
    ]
  })
  assert.equal(smugglePlan.ok, false)
  assert.ok(smugglePlan.blockingReasons.some((b) => b.code === 'revoke_cannot_smuggle_expansion'))
})

test('CFG-05 / CFG-07: Expiry takes effect immediately, Unknown/stale sync fails closed, emergency suspension survives sync', () => {
  const now = new Date('2026-12-18T12:00:00Z')
  const freshCheck = new Date('2026-12-18T11:59:00Z').toISOString()

  // Active & synced -> allowed
  const ok = evaluateEffectiveSubscription({
    subscriptionStatus: 'active',
    expiresAt: '2027-01-01T00:00:00Z',
    appliedCommit: 'commit-002',
    syncState: 'Synced',
    lastCheckedAt: freshCheck,
    freshnessTtlSeconds: 300,
    activeSuspensions: [],
    subscriptionId: 'delivery-impact',
    providerRuntimeId: 'knowledge-uat',
    consumerRuntimeId: 'payment-uat',
    now
  })
  assert.equal(ok.usable, true)

  // Expired -> immediately unusable even though DB status is still 'active'
  const expired = evaluateEffectiveSubscription({
    subscriptionStatus: 'active',
    expiresAt: '2026-12-18T11:59:59Z',
    appliedCommit: 'commit-002',
    syncState: 'Synced',
    lastCheckedAt: freshCheck,
    freshnessTtlSeconds: 300,
    activeSuspensions: [],
    subscriptionId: 'delivery-impact',
    providerRuntimeId: 'knowledge-uat',
    consumerRuntimeId: 'payment-uat',
    now
  })
  assert.equal(expired.usable, false)
  assert.equal(expired.reasonCode, 'subscription_expired')

  // Emergency suspension overrides Synced state
  const suspended = evaluateEffectiveSubscription({
    subscriptionStatus: 'active',
    expiresAt: '2027-01-01T00:00:00Z',
    appliedCommit: 'commit-002',
    syncState: 'Synced',
    lastCheckedAt: freshCheck,
    freshnessTtlSeconds: 300,
    activeSuspensions: [{ targetKind: 'ServiceSubscription', targetId: 'delivery-impact', active: true }],
    subscriptionId: 'delivery-impact',
    providerRuntimeId: 'knowledge-uat',
    consumerRuntimeId: 'payment-uat',
    now
  })
  assert.equal(suspended.usable, false)
  assert.equal(suspended.reasonCode, 'emergency_suspended')

  // Unknown or stale sync fails closed
  const stale = evaluateEffectiveSubscription({
    subscriptionStatus: 'active',
    expiresAt: '2027-01-01T00:00:00Z',
    appliedCommit: 'commit-002',
    syncState: 'Synced',
    lastCheckedAt: '2026-12-18T11:00:00Z',
    freshnessTtlSeconds: 300,
    activeSuspensions: [],
    subscriptionId: 'delivery-impact',
    providerRuntimeId: 'knowledge-uat',
    consumerRuntimeId: 'payment-uat',
    now
  })
  assert.equal(stale.usable, false)
  assert.equal(stale.reasonCode, 'sync_freshness_expired')
})

test('HYB-03: Delegation token audience/env/expiry verification and consumer partition fail-closed', () => {
  const secret = 'test-workload-secret-key'
  const nowMs = Date.parse('2026-12-18T12:00:00Z')
  const token = mintDelegationToken(
    {
      consumerTenantId: 'payment-dev',
      providerTenantId: 'technology-services',
      publicationId: 'impact-analysis-v1',
      environment: 'UAT',
      subject: 'u-pay-dev',
      consumerRuntimeId: 'payment-uat',
      capability: 'workflow:impact-analysis',
      action: 'invoke'
    },
    { ttlSeconds: 60, secret, nowMs }
  )

  // Valid
  const ok = verifyDelegationToken(token, {
    providerTenantId: 'technology-services',
    publicationId: 'impact-analysis-v1',
    environment: 'UAT',
    action: 'invoke',
    nowMs: nowMs + 10_000,
    secret
  })
  assert.equal(ok.ok, true)
  assert.equal(ok.claims.consumerTenantId, 'payment-dev')

  // Wrong audience / cross-environment rejected
  const wrongEnv = verifyDelegationToken(token, {
    providerTenantId: 'technology-services',
    publicationId: 'impact-analysis-v1',
    environment: 'PROD',
    nowMs: nowMs + 10_000,
    secret
  })
  assert.equal(wrongEnv.ok, false)
  assert.equal(wrongEnv.code, 'audience_mismatch')

  // Expired rejected
  const expired = verifyDelegationToken(token, {
    providerTenantId: 'technology-services',
    publicationId: 'impact-analysis-v1',
    environment: 'UAT',
    nowMs: nowMs + 65_000,
    secret
  })
  assert.equal(expired.ok, false)
  assert.equal(expired.code, 'token_expired')

  // Consumer partition selection: never falls back to provider partition
  const partitions = {
    'technology-services:UAT': { dbSchema: 'tech_uat', vectorIndex: 'vec_tech', toolCredentialRef: 'cred-tech' },
    'payment-dev:UAT': { dbSchema: 'pay_uat', vectorIndex: 'vec_pay', toolCredentialRef: 'cred-pay' }
  }
  const payPart = selectConsumerDataPartition('payment-dev', 'UAT', partitions)
  assert.equal(payPart.ok, true)
  assert.equal(payPart.partition.dbSchema, 'pay_uat')

  const insPart = selectConsumerDataPartition('insurance', 'UAT', partitions)
  assert.equal(insPart.ok, false)
  assert.equal(insPart.code, 'missing_consumer_partition')
})
