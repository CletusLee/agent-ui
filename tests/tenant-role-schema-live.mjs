// Isolated, disposable PostgreSQL integration test. Requires an existing local
// postgres:16-alpine image and Docker access.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import pg from 'pg'
import ts from 'typescript'

const changeSource = readFileSync(new URL('../src/lib/server/controlPlane/tenantRoleChange.ts', import.meta.url), 'utf8')
const changeExports = {}
Function('exports', ts.transpileModule(changeSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText)(changeExports)

const storeSource = readFileSync(new URL('../src/lib/server/controlPlane/tenantRoleStore.ts', import.meta.url), 'utf8')
const storeExports = {}
Function('require', 'exports', ts.transpileModule(storeSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText)(specifier => {
  if (specifier === './tenantRoleChange') return changeExports
  throw new Error('Unexpected import ' + specifier)
}, storeExports)

const validationSource = readFileSync(new URL('../src/lib/server/controlPlane/tenantConfigValidation.ts', import.meta.url), 'utf8')
const validationExports = {}
Function('exports', ts.transpileModule(validationSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText)(validationExports)

const workflowSource = readFileSync(new URL('../src/lib/server/controlPlane/tenantRoleWorkflow.ts', import.meta.url), 'utf8')
const workflowExports = {}
Function('require', 'exports', ts.transpileModule(workflowSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText)(specifier => {
  if (specifier === 'node:crypto') return { randomUUID, createHash }
  if (specifier === './tenantConfigValidation') return validationExports
  if (specifier === './tenantRoleChange') return changeExports
  if (specifier === './tenantRoleStore') return storeExports
  throw new Error('Unexpected import ' + specifier)
}, workflowExports)

const preflightSource = readFileSync(new URL('../src/lib/server/controlPlane/tenantMigrationPreflight.ts', import.meta.url), 'utf8')
const preflightExports = {}
Function('exports', ts.transpileModule(preflightSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText)(preflightExports)

const inventorySource = readFileSync(new URL('../src/lib/server/controlPlane/tenantMigrationInventory.ts', import.meta.url), 'utf8')
const inventoryExports = {}
Function('require', 'exports', ts.transpileModule(inventorySource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText)(specifier => {
  if (specifier === './tenantMigrationPreflight') return preflightExports
  throw new Error('Unexpected import ' + specifier)
}, inventoryExports)

const name = 'agentui-tenant-schema-' + randomUUID().slice(0, 8)
const password = randomUUID()
const docker = args => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
let client
try {
  docker(['run', '-d', '--rm', '--name', name, '-e', 'POSTGRES_PASSWORD=' + password,
    '-p', '127.0.0.1::5432', 'postgres:16-alpine'])
  const port = Number(docker(['port', name, '5432/tcp']).split(':').pop())
  const deadline = Date.now() + 30000
  while (true) {
    client = new pg.Client({ host: '127.0.0.1', port, user: 'postgres', password })
    try { await client.connect(); break } catch (error) {
      await client.end().catch(() => {})
      if (Date.now() > deadline) throw error
      await new Promise(resolve => setTimeout(resolve, 300))
    }
  }
  for (const file of ['0001_control_plane_auth.sql', '0002_runtime_registry.sql',
    '0003_multi_tenant_and_config_as_code.sql', '0005_versioned_configuration.sql',
    '0006_tenant_role_bindings.sql', '0006_tenant_role_bindings.sql']) {
    await client.query(readFileSync(new URL('../db/migrations/' + file, import.meta.url), 'utf8'))
  }
  const user = randomUUID(), team = randomUUID(), runtime = randomUUID()
  await client.query("INSERT INTO cp_users(id,username,display_name) VALUES ($1,'u','User')", [user])
  await client.query("INSERT INTO cp_teams(id,name,slug) VALUES ($1,'Team','team')", [team])
  await client.query("INSERT INTO cp_tenants(id,org_unit_id,name) VALUES ('pay','pay','Pay'),('ins','ins','Insurance')")
  await client.query("UPDATE cp_tenants SET environments = ARRAY['UAT','PROD'] WHERE id = 'pay'")
  await client.query("UPDATE cp_teams SET tenant_id = 'pay' WHERE id = $1", [team])
  await client.query("INSERT INTO cp_runtimes(id,name,environment,team_id,endpoint_id,credential_mode,tenant_id) VALUES ($1,'runtime','UAT',$2,'ep','service_account','pay')", [runtime, team])
  await client.query("INSERT INTO cp_tenant_role_bindings(id,tenant_id,user_id,role,environments,runtime_scoped) VALUES ('a','pay',$1,'developer',ARRAY['UAT'],true),('b','ins',$1,'viewer',ARRAY['UAT'],false)", [user])
  await assert.rejects(client.query("INSERT INTO cp_tenant_role_bindings(id,tenant_id,user_id,role,environments) VALUES ('duplicate','pay',$1,'viewer',ARRAY['UAT'])", [user]), e => e.code === '23505')
  const concurrentUser = randomUUID()
  await client.query("INSERT INTO cp_users(id,username,display_name) VALUES ($1,'concurrent','Concurrent')", [concurrentUser])
  const client2 = new pg.Client({ host: '127.0.0.1', port, user: 'postgres', password })
  await client2.connect()
  try {
    const sql = "INSERT INTO cp_tenant_role_bindings(id,tenant_id,user_id,role,environments) VALUES ($1,'pay',$2,'viewer',ARRAY['UAT'])"
    const attempts = await Promise.allSettled([
      client.query(sql, ['concurrent-a', concurrentUser]),
      client2.query(sql, ['concurrent-b', concurrentUser])
    ])
    assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1)
    assert.equal(attempts.filter(result => result.status === 'rejected' && result.reason.code === '23505').length, 1)
  } finally { await client2.end() }
  await assert.rejects(client.query("INSERT INTO cp_tenant_role_bindings(id,tenant_id,user_id,role,environments) VALUES ('invalid','pay',$1,'platform_admin',ARRAY['UAT'])", [user]), e => e.code === '23514')
  await assert.rejects(client.query("INSERT INTO cp_tenant_role_bindings(id,tenant_id,user_id,role,environments) VALUES ('empty','pay',$1,'viewer',ARRAY[]::TEXT[])", [user]), e => e.code === '23514')
  await assert.rejects(client.query("INSERT INTO cp_tenant_role_bindings(id,tenant_id,user_id,role,environments) VALUES ('dupenv','pay',$1,'viewer',ARRAY['UAT','UAT'])", [user]), e => e.code === '23514')
  await client.query("INSERT INTO cp_tenant_role_binding_runtimes VALUES ('a','pay',$1)", [runtime])
  await assert.rejects(client.query("INSERT INTO cp_tenant_role_binding_runtimes VALUES ('b','ins',$1)", [runtime]), e => e.code === '23503')
  const pay = await storeExports.readTenantRoleBinding(client, 'pay', user)
  assert.equal(pay.role, 'developer')
  assert.deepEqual(pay.runtimeIds, [runtime])
  const lockSource = readFileSync(new URL('../src/lib/server/controlPlane/configRevisionLock.ts', import.meta.url), 'utf8')
  const locks = {}
  Function('require', 'exports', ts.transpileModule(lockSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText)(specifier => {
    if (specifier !== './configAsCode') throw new Error('Unexpected import ' + specifier)
    return { makeResourceKey: doc => [doc.kind, doc.metadata.tenantId ?? '_platform', doc.metadata.environment ?? '_global', doc.metadata.id].join(':') }
  }, locks)
  const staleClient = new pg.Client({ host: '127.0.0.1', port, user: 'postgres', password })
  await staleClient.connect()
  try {
    await client.query('BEGIN')
    await staleClient.query('BEGIN')
    const change = { op: 'update', kind: 'Tenant', id: 'pay', expectedRevision: 1 }
    assert.equal(await locks.lockConfigRevisionTargets(client, [change]), true)
    const waiting = locks.lockConfigRevisionTargets(staleClient, [change])
    await client.query("UPDATE cp_tenants SET revision = revision + 1 WHERE id = 'pay'")
    await client.query('COMMIT')
    assert.equal(await waiting, false)
    await staleClient.query('ROLLBACK')
  } finally { await staleClient.end() }
  await client.query("DELETE FROM cp_tenant_role_binding_runtimes WHERE binding_id = 'a'")
  assert.equal(await storeExports.readTenantRoleBinding(client, 'pay', user), null)
  await client.query("INSERT INTO cp_tenant_role_binding_runtimes VALUES ('a','pay',$1)", [runtime])
  const insurance = await storeExports.readTenantRoleBinding(client, 'ins', user)
  assert.equal(insurance.role, 'viewer')
  assert.equal(insurance.runtimeIds, undefined)
  const firstPage = await storeExports.readTenantMembers(client, 'pay', null, 1)
  assert.equal(firstPage.items.length, 1)
  assert(firstPage.nextCursor)
  const secondPage = await storeExports.readTenantMembers(client, 'pay', firstPage.nextCursor, 1)
  assert.equal(secondPage.items.length, 1)
  assert.equal(secondPage.nextCursor, null)
  assert.notEqual(firstPage.items[0].userId, secondPage.items[0].userId)
  const onlyInsurance = await storeExports.readTenantMembers(client, 'ins', null, 100)
  assert.equal(onlyInsurance.items.length, 1)
  assert.equal(onlyInsurance.items[0].role, 'viewer')
  await assert.rejects(storeExports.readTenantMembers(client, 'pay', 'invalid', 100))
  const admin = randomUUID()
  await client.query("INSERT INTO cp_users(id,username,display_name) VALUES ($1,'admin','Admin')", [admin])
  await client.query("INSERT INTO cp_tenant_role_bindings(id,tenant_id,user_id,role,environments) VALUES ('admin-binding','pay',$1,'tenant_admin',ARRAY['UAT','PROD'])", [admin])
  await client.query("INSERT INTO cp_team_members(team_id,user_id) VALUES ($1,$2),($1,$3),($1,$4)", [team, admin, user, concurrentUser])
  const eligible = randomUUID(), outside = randomUUID(), disabled = randomUUID()
  await client.query("INSERT INTO cp_users(id,username,display_name,status) VALUES ($1,'eligible','Candidate%','active'),($2,'outside','Outside','active'),($3,'disabled','Disabled','disabled')", [eligible, outside, disabled])
  await client.query("INSERT INTO cp_team_members(team_id,user_id) VALUES ($1,$2),($1,$3)", [team, eligible, disabled])
  const candidateInput = { tenantId: 'pay', actorId: admin, query: '', cursor: null, limit: 100, platformAdmin: false }
  const candidates = await storeExports.readTenantMemberCandidates(client, candidateInput)
  assert.deepEqual(candidates.items, [{ userId: eligible, displayName: 'Candidate%' }])
  assert.deepEqual((await storeExports.readTenantMemberCandidates(client, { ...candidateInput, query: '%' })).items,
    [{ userId: eligible, displayName: 'Candidate%' }])
  const platformCandidates = await storeExports.readTenantMemberCandidates(client, { ...candidateInput, platformAdmin: true })
  assert(platformCandidates.items.some(item => item.userId === outside))
  const routeSource = readFileSync(new URL('../src/app/api/control-plane/v1/tenants/[tenantId]/members/route.ts', import.meta.url), 'utf8')
  const policySource = readFileSync(new URL('../src/lib/server/controlPlane/tenantRolePolicy.ts', import.meta.url), 'utf8')
  const policy = {}
  Function('exports', ts.transpileModule(policySource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText)(policy)
  const adapterExports = {}
  Function('require', 'exports', ts.transpileModule(
    readFileSync(new URL('../src/lib/server/controlPlane/tenantAuthzAdapter.ts', import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
  ).outputText)(specifier => {
    if (specifier === './tenantRolePolicy') return policy
    throw new Error('Unexpected import ' + specifier)
  }, adapterExports)
  const stubs = {
    '@/lib/server/controlPlane/config': { getTenantRbacMode: () => 'legacy_only' },
    '@/lib/server/controlPlane/db': { cpDb: client },
    '@/lib/server/controlPlane/http': {
      cpError: (status, code) => Response.json({ code }, { status }),
      cpJson: data => Response.json(data),
      handleControlPlaneError: error => { throw error },
      newRequestId: () => 'test',
      requireAuthenticated: async () => ({ ok: true, principal: { id: admin, status: 'active' },
        authz: { isLocalManaged: () => true, getUserSummary: async () => ({ isPlatformAdmin: false }) } })
    },
    '@/lib/server/controlPlane/configStore': {
      loadActorAuthzContext: async () => ({ managedScopes: [{ teamId: team, environment: null }] })
    },
    '@/lib/server/controlPlane/tenantAuthzAdapter': adapterExports,
    '@/lib/server/controlPlane/tenantRolePolicy': policy,
    '@/lib/server/controlPlane/tenantRoleStore': storeExports,
    '@/lib/server/controlPlane/tenants': { requireTenantScope: async () => ({ ok: true }) }
  }
  const route = {}
  const accessSource = readFileSync(new URL('../src/lib/server/controlPlane/tenantMemberAccess.ts', import.meta.url), 'utf8')
  const access = {}
  Function('require', 'exports', ts.transpileModule(accessSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText)(specifier => stubs[specifier.startsWith('./') ? '@/lib/server/controlPlane/' + specifier.slice(2) : specifier], access)
  stubs['@/lib/server/controlPlane/tenantMemberAccess'] = access
  Function('require', 'exports', ts.transpileModule(routeSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText)(specifier => stubs[specifier], route)
  const request = new Request('http://localhost/api?limit=10', { headers: { 'x-tenant-id': 'pay' } })
  const context = { params: Promise.resolve({ tenantId: 'pay' }) }
  assert.equal((await route.GET(request, context)).status, 200)
  await client.query("DELETE FROM cp_team_members WHERE team_id = $1 AND user_id = $2", [team, concurrentUser])
  assert.equal((await route.GET(request, context)).status, 403)

  // Transactional tenant role change: delegation, runtime scope, revision conflict,
  // and concurrent last-tenant-admin protection across two connections.
  const platformAdmin = randomUUID(), admin2 = randomUUID(), insRuntime = randomUUID()
  await client.query("INSERT INTO cp_users(id,username,display_name,status) VALUES ($1,'plat','Plat','active'),($2,'admin2','Admin2','active')", [platformAdmin, admin2])
  await client.query("INSERT INTO cp_runtimes(id,name,environment,team_id,endpoint_id,credential_mode,tenant_id) VALUES ($1,'ins-rt','UAT',$2,'ep2','service_account','ins')", [insRuntime, team])

  // Tenant admin cannot modify self, protected role, or non-delegated role.
  await client.query('BEGIN')
  const selfTry = await storeExports.applyTenantRoleChangeInTx(client, {
    op: 'update', tenantId: 'pay', actorId: admin, targetUserId: admin,
    platformAdmin: false, delegatedRoles: ['developer', 'viewer'], expectedRevision: 1,
    next: { id: 'admin-binding', tenantId: 'pay', userId: admin, role: 'developer', environments: ['UAT', 'PROD'], revision: 1 }
  })
  assert.equal(selfTry.ok, false)
  assert(selfTry.errors.includes('self_change_forbidden'))
  const protTry = await storeExports.applyTenantRoleChangeInTx(client, {
    op: 'create', tenantId: 'pay', actorId: admin, targetUserId: eligible,
    platformAdmin: false, delegatedRoles: ['developer', 'viewer'],
    next: { id: 'new-admin', tenantId: 'pay', userId: eligible, role: 'tenant_admin', environments: ['UAT', 'PROD'], revision: 1 }
  })
  assert.equal(protTry.ok, false)
  assert(protTry.errors.includes('protected_role_forbidden'))
  const nonDelegatedTry = await storeExports.applyTenantRoleChangeInTx(client, {
    op: 'create', tenantId: 'pay', actorId: admin, targetUserId: eligible,
    platformAdmin: false, delegatedRoles: ['developer', 'viewer'],
    next: { id: 'new-op', tenantId: 'pay', userId: eligible, role: 'operator', environments: ['UAT'], revision: 1 }
  })
  assert.equal(nonDelegatedTry.ok, false)
  assert(nonDelegatedTry.errors.includes('role_not_delegable'))
  // Cross-tenant runtime scope is rejected.
  const crossRtTry = await storeExports.applyTenantRoleChangeInTx(client, {
    op: 'create', tenantId: 'pay', actorId: admin, targetUserId: eligible,
    platformAdmin: false, delegatedRoles: ['developer', 'viewer'],
    next: { id: 'cross-rt', tenantId: 'pay', userId: eligible, role: 'developer', environments: ['UAT'], runtimeIds: [insRuntime], revision: 1 }
  })
  assert.equal(crossRtTry.ok, false)
  assert(crossRtTry.errors.includes('runtime_scope_mismatch'))
  // Valid runtime-scoped developer create + stale revision update rejection.
  const createOk = await storeExports.applyTenantRoleChangeInTx(client, {
    op: 'create', tenantId: 'pay', actorId: admin, targetUserId: eligible,
    platformAdmin: false, delegatedRoles: ['developer', 'viewer'],
    next: { id: 'eligible-dev', tenantId: 'pay', userId: eligible, role: 'developer', environments: ['UAT'], runtimeIds: [runtime], revision: 1 }
  })
  assert.equal(createOk.ok, true)
  assert.equal(createOk.revision, 1)
  const staleUpd = await storeExports.applyTenantRoleChangeInTx(client, {
    op: 'update', tenantId: 'pay', actorId: admin, targetUserId: eligible,
    platformAdmin: false, delegatedRoles: ['developer', 'viewer'], expectedRevision: 99,
    next: { id: 'eligible-dev', tenantId: 'pay', userId: eligible, role: 'viewer', environments: ['UAT'], runtimeIds: [runtime], revision: 1 }
  })
  assert.equal(staleUpd.ok, false)
  assert(staleUpd.errors.includes('revision_conflict'))
  await client.query('COMMIT')

  // Platform admin adds a second tenant_admin, then two concurrent demotions race.
  await client.query('BEGIN')
  const addAdmin2 = await storeExports.applyTenantRoleChangeInTx(client, {
    op: 'create', tenantId: 'pay', actorId: platformAdmin, targetUserId: admin2,
    platformAdmin: true, delegatedRoles: [],
    next: { id: 'admin2-binding', tenantId: 'pay', userId: admin2, role: 'tenant_admin', environments: ['UAT', 'PROD'], revision: 1 }
  })
  assert.equal(addAdmin2.ok, true)
  await client.query('COMMIT')

  const raceClient1 = new pg.Client({ host: '127.0.0.1', port, user: 'postgres', password })
  const raceClient2 = new pg.Client({ host: '127.0.0.1', port, user: 'postgres', password })
  await raceClient1.connect()
  await raceClient2.connect()
  try {
    const runDemote = async (c, targetId, bindingId) => {
      await c.query('BEGIN')
      try {
        const res = await storeExports.applyTenantRoleChangeInTx(c, {
          op: 'update', tenantId: 'pay', actorId: platformAdmin, targetUserId: targetId,
          platformAdmin: true, delegatedRoles: [], expectedRevision: 1,
          next: { id: bindingId, tenantId: 'pay', userId: targetId, role: 'viewer', environments: ['UAT', 'PROD'], revision: 1 }
        })
        await c.query(res.ok ? 'COMMIT' : 'ROLLBACK')
        return res
      } catch (err) {
        await c.query('ROLLBACK').catch(() => {})
        throw err
      }
    }
    const [r1, r2] = await Promise.all([
      runDemote(raceClient1, admin, 'admin-binding'),
      runDemote(raceClient2, admin2, 'admin2-binding')
    ])
    assert.equal([r1, r2].filter(r => r.ok).length, 1, `Exactly one concurrent demotion should succeed: ${JSON.stringify([r1, r2])}`)
    const failed = [r1, r2].find(r => !r.ok)
    assert(failed.errors.includes('last_tenant_admin'), 'Second concurrent demotion must fail with last_tenant_admin')
    globalThis.__survivingAdmin = r1.ok ? admin2 : admin
  } finally {
    await raceClient1.end()
    await raceClient2.end()
  }
  const survivingAdmin = globalThis.__survivingAdmin

  // Read-only DB migration preflight inventory check.
  await client.query("INSERT INTO cp_role_bindings(id,subject_type,subject_id,team_id,tenant_id,environment,role) VALUES ($1,'user',$2,$3,'pay','UAT','team_admin')", [randomUUID(), admin, team])
  const report = await inventoryExports.runTenantMigrationPreflightFromDb(client, 'snap-live-1')
  assert.equal(report.snapshotId, 'snap-live-1')
  assert.equal(report.canProceed, false)
  assert(report.issues.some(i => i.code === 'legacy_admin_requires_review'))
  assert(report.issues.some(i => i.code === 'credential_mapping_unresolved'))
  assert(report.issues.some(i => i.code === 'unapproved_access_expansion'))

  // Read-only v1alpha2 RoleBinding preview & ServiceSubscription validation against live DB.
  const validDoc = {
    apiVersion: 'agent-platform/v1alpha2',
    kind: 'RoleBinding',
    metadata: { id: 'eligible-dev', tenantId: 'pay' },
    spec: { userId: eligible, role: 'viewer', environments: ['UAT'], runtimeIds: [runtime] }
  }
  const previewOk = await workflowExports.previewTenantRoleChange(client, {
    op: 'update', tenantId: 'pay', actorId: survivingAdmin, platformAdmin: false,
    delegatedRoles: ['developer', 'viewer'], targetUserId: eligible, expectedRevision: 1, document: validDoc
  })
  assert.equal(previewOk.ok, true)
  assert.equal(previewOk.requiresPlatformApproval, false)
  assert.equal(previewOk.diff.roleChanged, true)
  assert.equal(previewOk.diff.runtimesChanged, false)
  // Verify preview did not mutate the database row.
  const afterPreview = await storeExports.readTenantRoleBinding(client, 'pay', eligible)
  assert.equal(afterPreview.role, 'developer')
  assert.equal(afterPreview.revision, 1)
  // Cross-tenant runtime in v1alpha2 RoleBinding preview must fail.
  const badDoc = { ...validDoc, spec: { ...validDoc.spec, runtimeIds: [insRuntime] } }
  const previewBad = await workflowExports.previewTenantRoleChange(client, {
    op: 'update', tenantId: 'pay', actorId: survivingAdmin, platformAdmin: false,
    delegatedRoles: ['developer', 'viewer'], targetUserId: eligible, expectedRevision: 1, document: badDoc
  })
  assert.equal(previewBad.ok, false)
  assert(previewBad.errors.some(e => e.code === 'runtime_scope_mismatch'))
  // v1alpha2 ServiceSubscription validation checks live consumer runtime ownership.
  const subOk = await workflowExports.validateV1Alpha2SubscriptionWithDb(client, 'pay', {
    apiVersion: 'agent-platform/v1alpha2',
    kind: 'ServiceSubscription',
    metadata: { id: 'sub-1', tenantId: 'pay', environment: 'UAT' },
    spec: {
      providerTenantId: 'ins', publicationId: 'pub-1', contractVersion: 'v1',
      scope: 'step', consumerRuntimeId: runtime, workflowId: 'wf-1', stepId: 'step-1',
      actions: ['invoke'], maxConcurrentRuns: 2, timeoutSeconds: 30, expiresAt: '2027-01-01T00:00:00Z'
    }
  })
  assert.deepEqual(subOk, [])
  const subBad = await workflowExports.validateV1Alpha2SubscriptionWithDb(client, 'pay', {
    apiVersion: 'agent-platform/v1alpha2',
    kind: 'ServiceSubscription',
    metadata: { id: 'sub-2', tenantId: 'pay', environment: 'UAT' },
    spec: {
      providerTenantId: 'ins', publicationId: 'pub-1', contractVersion: 'v1',
      scope: 'step', consumerRuntimeId: insRuntime, workflowId: 'wf-1', stepId: 'step-1',
      actions: ['invoke'], maxConcurrentRuns: 2, timeoutSeconds: 30, expiresAt: '2027-01-01T00:00:00Z'
    }
  })
  assert(subBad.some(e => e.code === 'runtime_scope_mismatch'))

  // Full v1alpha2 RoleBinding proposal -> independent review -> atomic apply -> revision audit.
  const proposer = survivingAdmin
  const reviewer = platformAdmin
  const sub = await workflowExports.submitTenantRoleChangeProposal(client, {
    op: 'update', tenantId: 'pay', actorId: proposer, platformAdmin: false,
    delegatedRoles: ['developer', 'viewer'], targetUserId: eligible, expectedRevision: 1,
    document: validDoc, reason: 'Downgrade to viewer after handoff',
    idempotencyKey: 'role-idem-1', requestId: 'req-role-1'
  })
  assert.equal(sub.ok, true)
  assert.equal(sub.status, 'in_review')
  assert.equal(sub.deduplicated, false)
  // Idempotent retry returns same changeId.
  const subRetry = await workflowExports.submitTenantRoleChangeProposal(client, {
    op: 'update', tenantId: 'pay', actorId: proposer, platformAdmin: false,
    delegatedRoles: ['developer', 'viewer'], targetUserId: eligible, expectedRevision: 1,
    document: validDoc, reason: 'Downgrade to viewer after handoff',
    idempotencyKey: 'role-idem-1', requestId: 'req-role-1b'
  })
  assert.equal(subRetry.ok, true)
  assert.equal(subRetry.deduplicated, true)
  assert.equal(subRetry.changeId, sub.changeId)
  // Conflicting pending proposal on same target is blocked.
  const subDup = await workflowExports.submitTenantRoleChangeProposal(client, {
    op: 'update', tenantId: 'pay', actorId: proposer, platformAdmin: false,
    delegatedRoles: ['developer', 'viewer'], targetUserId: eligible, expectedRevision: 1,
    document: validDoc, reason: 'Duplicate pending',
    idempotencyKey: 'role-idem-2', requestId: 'req-role-2'
  })
  assert.equal(subDup.ok, false)
  assert.equal(subDup.code, 'pending_change_exists')
  // Self-approval is rejected.
  await client.query('BEGIN')
  const selfApprove = await workflowExports.decideTenantRoleChangeInTx(client, {
    tenantId: 'pay', changeId: sub.changeId, decision: 'approve', reason: 'Self approve',
    expectedChangeRevision: 1, idempotencyKey: 'dec-self', reviewerId: proposer, reviewerName: 'Admin',
    reviewerPlatformAdmin: false, delegatedRoles: ['developer', 'viewer'], requestId: 'req-dec-1'
  })
  await client.query('ROLLBACK')
  assert.equal(selfApprove.ok, false)
  assert.equal(selfApprove.code, 'self_approval_forbidden')
  // Independent approval atomically updates binding and writes cp_config_revisions.
  await client.query('BEGIN')
  const approved = await workflowExports.decideTenantRoleChangeInTx(client, {
    tenantId: 'pay', changeId: sub.changeId, decision: 'approve', reason: 'Approved by platform',
    expectedChangeRevision: 1, idempotencyKey: 'dec-ok', reviewerId: reviewer, reviewerName: 'Plat',
    reviewerPlatformAdmin: true, delegatedRoles: ['tenant_admin', 'developer', 'operator', 'viewer'],
    requestId: 'req-dec-2'
  })
  assert.equal(approved.ok, true)
  assert.equal(approved.status, 'applied')
  assert.equal(approved.revision, 2)
  await client.query('COMMIT')
  const updatedBinding = await storeExports.readTenantRoleBinding(client, 'pay', eligible)
  assert.equal(updatedBinding.role, 'viewer')
  assert.equal(updatedBinding.revision, 2)
  const revRow = await client.query("SELECT schema_version, source, revision, previous_revision FROM cp_config_revisions WHERE change_id = $1", [sub.changeId])
  assert.equal(revRow.rows.length, 1)
  assert.equal(revRow.rows[0].schema_version, 'agent-platform/v1alpha2')
  assert.equal(revRow.rows[0].revision, 2)
  assert.equal(revRow.rows[0].previous_revision, 1)

  assert.equal(await storeExports.readTenantRoleBinding(client, 'other', user), null)
  assert.equal(await storeExports.readTenantRoleBinding(client, 'pay', 'not-a-uuid'), null)
  await client.query("UPDATE cp_users SET status = 'disabled' WHERE id = $1", [user])
  assert.equal(await storeExports.readTenantRoleBinding(client, 'pay', user), null)
  await client.query("UPDATE cp_users SET status = 'active' WHERE id = $1", [user])
  await client.query("UPDATE cp_tenants SET status = 'disabled' WHERE id = 'pay'")
  assert.equal(await storeExports.readTenantRoleBinding(client, 'pay', user), null)
  assert.deepEqual((await storeExports.readTenantMembers(client, 'pay', null, 100)).items, [])
  assert.deepEqual((await storeExports.readTenantMemberCandidates(client, candidateInput)).items, [])
  assert.equal((await storeExports.readTenantRoleBinding(client, 'ins', user)).role, 'viewer')
  console.log('PASS: schema constraints, tenant-scoped reads and disabled membership')
} finally {
  if (client) await client.end().catch(() => {})
  try { docker(['rm', '-f', name]) } catch { /* container may not have started */ }
}
