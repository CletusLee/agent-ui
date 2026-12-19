// Isolated dual-tenant TR-06..08 cutover, bidirectional isolation, revocation,
// and rollback drill against a real disposable postgres:16-alpine container.
// Note: This verifies the local authorization engine & DB cutover mechanics;
// company Enterprise IdP, external Vault, and human mapping sign-off remain
// required in target UAT/PROD environments.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import pg from 'pg'
import ts from 'typescript'

const transpile = file => ts.transpileModule(
  readFileSync(new URL(file, import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
).outputText

const policyExports = {}
Function('exports', transpile('../src/lib/server/controlPlane/tenantRolePolicy.ts'))(policyExports)

const adapterExports = {}
Function('require', 'exports', transpile('../src/lib/server/controlPlane/tenantAuthzAdapter.ts'))(
  s => { if (s === './tenantRolePolicy') return policyExports; throw new Error('Unexpected ' + s) },
  adapterExports
)

const changeExports = {}
Function('exports', transpile('../src/lib/server/controlPlane/tenantRoleChange.ts'))(changeExports)

const storeExports = {}
Function('require', 'exports', transpile('../src/lib/server/controlPlane/tenantRoleStore.ts'))(
  s => { if (s === './tenantRoleChange') return changeExports; throw new Error('Unexpected ' + s) },
  storeExports
)

const preflightExports = {}
Function('exports', transpile('../src/lib/server/controlPlane/tenantMigrationPreflight.ts'))(preflightExports)

const inventoryExports = {}
Function('require', 'exports', transpile('../src/lib/server/controlPlane/tenantMigrationInventory.ts'))(
  s => { if (s === './tenantMigrationPreflight') return preflightExports; throw new Error('Unexpected ' + s) },
  inventoryExports
)

const name = 'agentui-tr-cutover-' + randomUUID().slice(0, 8)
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

  for (const file of [
    '0001_control_plane_auth.sql',
    '0002_runtime_registry.sql',
    '0003_multi_tenant_and_config_as_code.sql',
    '0004_tenant_permission_workflow.sql',
    '0005_versioned_configuration.sql',
    '0006_tenant_role_bindings.sql'
  ]) {
    await client.query(readFileSync(new URL('../db/migrations/' + file, import.meta.url), 'utf8'))
  }

  // Seed two isolated tenants: pay & ins
  const payTeam = randomUUID(), insTeam = randomUUID()
  const payRtUat = randomUUID(), insRtUat = randomUUID()
  const platAdmin = randomUUID(), payAdmin = randomUUID(), insAdmin = randomUUID()
  const payDev = randomUUID(), insViewer = randomUUID()

  await client.query(`INSERT INTO cp_tenants(id, org_unit_id, name, environments) VALUES
    ('pay', 'org-pay', 'Payment Dev', ARRAY['UAT','PROD']),
    ('ins', 'org-ins', 'Insurance Dept', ARRAY['UAT','PROD'])`)
  await client.query(`INSERT INTO cp_teams(id, name, slug, tenant_id) VALUES
    ($1, 'Pay Team', 'pay-team', 'pay'),
    ($2, 'Ins Team', 'ins-team', 'ins')`, [payTeam, insTeam])
  await client.query(`INSERT INTO cp_users(id, username, display_name, status) VALUES
    ($1, 'plat', 'Plat Admin', 'active'),
    ($2, 'pay_admin', 'Pay Admin', 'active'),
    ($3, 'ins_admin', 'Ins Admin', 'active'),
    ($4, 'pay_dev', 'Pay Dev', 'active'),
    ($5, 'ins_viewer', 'Ins Viewer', 'active')`,
  [platAdmin, payAdmin, insAdmin, payDev, insViewer])

  await client.query(`INSERT INTO cp_runtimes(id, name, environment, team_id, endpoint_id, credential_mode, credential_id, tenant_id) VALUES
    ($1, 'pay-uat', 'UAT', $3, 'ep-pay', 'service_account', 'cred-pay-uat', 'pay'),
    ($2, 'ins-uat', 'UAT', $4, 'ep-ins', 'service_account', 'cred-ins-uat', 'ins')`,
  [payRtUat, insRtUat, payTeam, insTeam])

  // Seed matching legacy developer/viewer bindings (no team_admin so we can test clean cutover)
  await client.query(`INSERT INTO cp_role_bindings(id, subject_type, subject_id, team_id, tenant_id, environment, role) VALUES
    ($1, 'user', $3, $5, 'pay', 'UAT', 'developer'),
    ($2, 'user', $4, $6, 'ins', 'UAT', 'viewer')`,
  [randomUUID(), randomUUID(), payDev, insViewer, payTeam, insTeam])

  // Seed new Phase 2 single-effective Tenant RoleBindings
  await client.query('BEGIN')
  for (const b of [
    { id: 'rb-pay-admin', tenantId: 'pay', userId: payAdmin, role: 'tenant_admin', environments: ['UAT', 'PROD'] },
    { id: 'rb-ins-admin', tenantId: 'ins', userId: insAdmin, role: 'tenant_admin', environments: ['UAT', 'PROD'] },
    { id: 'rb-pay-dev', tenantId: 'pay', userId: payDev, role: 'developer', environments: ['UAT'], runtimeIds: [payRtUat] },
    { id: 'rb-ins-viewer', tenantId: 'ins', userId: insViewer, role: 'viewer', environments: ['UAT'], runtimeIds: [insRtUat] }
  ]) {
    const r = await storeExports.applyTenantRoleChangeInTx(client, {
      op: 'create', tenantId: b.tenantId, actorId: platAdmin, targetUserId: b.userId,
      platformAdmin: true, delegatedRoles: [], next: { ...b, revision: 1 }
    })
    assert.equal(r.ok, true, `Failed seeding ${b.id}: ${JSON.stringify(r)}`)
  }
  await client.query('COMMIT')

  const checkRuntime = async (mode, userId, platformAdmin, selectedTenantId, ownerTenantId, rtId, action, legacyAllowed) => {
    const newBindings = await storeExports.readTenantRoleBindingsForUser(client, userId)
    return adapterExports.evaluateTenantRuntimeAuthz({
      userId, userActive: true, platformAdmin, selectedTenantId, ownerTenantId,
      environment: 'UAT', runtimeId: rtId, action, newBindings, legacyAllowed, mode
    })
  }

  // Stage A: Preflight detects unapproved admin expansion before formal sign-off
  const preflight = await inventoryExports.runTenantMigrationPreflightFromDb(client, 'cutover-drill-1')
  assert.equal(preflight.canProceed, false)
  assert(preflight.issues.some(i => i.code === 'unapproved_access_expansion'))

  // Stage B: dual_intersection — strict intersection, never unions, bidirectional isolation
  assert.equal(await checkRuntime('dual_intersection', payDev, false, 'pay', 'pay', payRtUat, 'runtime.run', true), true)
  assert.equal(await checkRuntime('dual_intersection', payDev, false, 'pay', 'pay', payRtUat, 'runtime.run', false), false)
  assert.equal(await checkRuntime('dual_intersection', payDev, false, 'ins', 'ins', insRtUat, 'runtime.read', true), false)
  assert.equal(await checkRuntime('dual_intersection', insViewer, false, 'pay', 'pay', payRtUat, 'runtime.read', true), false)
  assert.equal(await checkRuntime('dual_intersection', insViewer, false, 'ins', 'ins', insRtUat, 'runtime.run', true), false)

  // Stage C: tenant_rbac_only — platform_admin separated from execution, bidirectional isolation
  assert.equal(await checkRuntime('tenant_rbac_only', platAdmin, true, 'pay', 'pay', payRtUat, 'runtime.read', false), true)
  assert.equal(await checkRuntime('tenant_rbac_only', platAdmin, true, 'pay', 'pay', payRtUat, 'runtime.test', false), true)
  assert.equal(await checkRuntime('tenant_rbac_only', platAdmin, true, 'pay', 'pay', payRtUat, 'runtime.run', false), false)
  assert.equal(await checkRuntime('tenant_rbac_only', payDev, false, 'pay', 'pay', payRtUat, 'runtime.run', false), true)
  assert.equal(await checkRuntime('tenant_rbac_only', payDev, false, 'ins', 'ins', insRtUat, 'runtime.read', false), false)
  assert.equal(await checkRuntime('tenant_rbac_only', insViewer, false, 'ins', 'ins', insRtUat, 'runtime.read', false), true)
  assert.equal(await checkRuntime('tenant_rbac_only', insViewer, false, 'pay', 'pay', payRtUat, 'runtime.read', false), false)

  // Revocation drill: payAdmin demotes payDev -> viewer; immediate effect on next check
  await client.query('BEGIN')
  const revoke = await storeExports.applyTenantRoleChangeInTx(client, {
    op: 'update', tenantId: 'pay', actorId: payAdmin, targetUserId: payDev,
    platformAdmin: false, delegatedRoles: ['developer', 'viewer'], expectedRevision: 1,
    next: { id: 'rb-pay-dev', tenantId: 'pay', userId: payDev, role: 'viewer', environments: ['UAT'], runtimeIds: [payRtUat], revision: 1 }
  })
  assert.equal(revoke.ok, true)
  await client.query('COMMIT')
  assert.equal(await checkRuntime('tenant_rbac_only', payDev, false, 'pay', 'pay', payRtUat, 'runtime.run', true), false)
  assert.equal(await checkRuntime('tenant_rbac_only', payDev, false, 'pay', 'pay', payRtUat, 'runtime.read', true), true)

  // Stage D: Rollback drill to dual_intersection — revoked user MUST stay denied even if legacy says true
  assert.equal(await checkRuntime('dual_intersection', payDev, false, 'pay', 'pay', payRtUat, 'runtime.run', true), false)

  // Account disablement drill: disabled user loses access immediately across all tenants
  await client.query("UPDATE cp_users SET status = 'disabled' WHERE id = $1", [insViewer])
  const disabledBindings = await storeExports.readTenantRoleBindingsForUser(client, insViewer)
  assert.deepEqual(disabledBindings, [])

  console.log(JSON.stringify({
    ok: true,
    drill: 'tenant-rbac-cutover-drill',
    stages: {
      stageA_preflightGate: 'PASS',
      stageB_dualIntersectionBidirectional: 'PASS',
      stageC_tenantRbacOnlyAndPlatformSeparation: 'PASS',
      revocationImmediateEffect: 'PASS',
      stageD_rollbackKeepsRevocation: 'PASS',
      accountDisablementGlobalRevoke: 'PASS'
    }
  }, null, 2))
} finally {
  if (client) await client.end().catch(() => {})
  try { docker(['rm', '-f', name]) } catch { /* ignore */ }
}
