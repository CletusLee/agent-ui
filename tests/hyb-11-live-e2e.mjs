import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { join } from 'node:path'

const RUN_ID = randomBytes(4).toString('hex')
const PG_NAME = `hyb11-e2e-pg-${RUN_ID}`
const PG_PORT = 15840 + (parseInt(RUN_ID.slice(0, 2), 16) % 200)
const UI_PORT = 3460 + (parseInt(RUN_ID.slice(2, 4), 16) % 100)
const UI_ORIGIN = `http://127.0.0.1:${UI_PORT}`
const ADMIN_PASS = `Hyb11Admin_${RUN_ID}_#99`
const USER_PASS = `Hyb11User_${RUN_ID}_#88`
const PG_PASS = `pg11_${RUN_ID}`

function docker(args) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

async function waitForHttp(url, timeoutMs = 30000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url)
      if (res.status < 500) return
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

async function loginAs(username, password) {
  const res = await fetch(`${UI_ORIGIN}/api/control-plane/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  })
  assert.equal(res.status, 200, `Login failed for ${username}: ${res.status}`)
  const body = await res.json()
  const rawCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || '']
  const cookieHeader = rawCookies.map((c) => c.split(';')[0]).filter(Boolean).join('; ')
  return { cookieHeader, csrfToken: body.csrfToken, user: body.user }
}

async function apiReq(auth, path, { method = 'GET', tenantId = null, body = undefined, headers = {} } = {}) {
  const reqHeaders = { Cookie: auth.cookieHeader, ...headers }
  if (tenantId) reqHeaders['X-Tenant-Id'] = tenantId
  if (method !== 'GET' && method !== 'HEAD') {
    reqHeaders['X-CSRF-Token'] = auth.csrfToken
    reqHeaders['Origin'] = UI_ORIGIN
  }
  if (body !== undefined) reqHeaders['Content-Type'] = 'application/json'
  const res = await fetch(`${UI_ORIGIN}/api/control-plane/v1${path}`, {
    method,
    headers: reqHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined
  })
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = null
  }
  return { status: res.status, json, text }
}

async function main() {
  const report = { runId: RUN_ID, checks: {} }
  const upstream = createServer((req, res) => {
    const url = req.url || '/'
    const send = (code, payload) => {
      res.writeHead(code, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(payload))
    }
    if (url.endsWith('/health')) return send(200, { status: 'ok' })
    if (url.endsWith('/info')) return send(200, { agno_version: '3.2.1', os_id: 'hyb11-uat' })
    if (url.endsWith('/config')) return send(200, { agents: [], teams: [], workflows: [] })
    return send(404, { detail: 'not found' })
  })
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r))
  const upBase = `http://127.0.0.1:${upstream.address().port}`

  let uiProc = null
  try {
    // 1. Start PostgreSQL 16
    docker([
      'run', '-d', '--name', PG_NAME,
      '-e', `POSTGRES_PASSWORD=${PG_PASS}`,
      '-e', 'POSTGRES_DB=agent_control_plane',
      '-p', `127.0.0.1:${PG_PORT}:5432`,
      'pgvector/pgvector:pg16'
    ])
    const dbUrl = `postgresql://postgres:${PG_PASS}@127.0.0.1:${PG_PORT}/agent_control_plane`

    const { default: pg } = await import('pg')
    for (let i = 0; i < 40; i++) {
      try {
        const c = new pg.Client({ connectionString: dbUrl })
        await c.connect()
        await c.query('SELECT 1')
        await c.end()
        break
      } catch {
        await new Promise((r) => setTimeout(r, 500))
      }
    }

    // 2. Run migrations 0001..0004 twice (idempotent check)
    for (let i = 0; i < 2; i++) {
      execFileSync(process.execPath, [join(process.cwd(), 'scripts/cp-migrate.mjs')], {
        env: { ...process.env, CONTROL_PLANE_MIGRATION_URL: dbUrl, CONTROL_PLANE_APP_ROLE: 'postgres' },
        stdio: 'pipe'
      })
    }
    report.checks.migrations0001to0004Idempotent = 'PASS'

    // Bootstrap Alice (Platform Admin)
    execFileSync(
      process.execPath,
      [join(process.cwd(), 'scripts/cp-bootstrap-admin.mjs'), '--username', 'alice', '--display-name', 'Alice Root'],
      { env: { ...process.env, CONTROL_PLANE_DATABASE_URL: dbUrl, BOOTSTRAP_ADMIN_PASSWORD: ADMIN_PASS }, stdio: 'pipe' }
    )

    // Seed Bob (Team Admin on team-alpha UAT only), Cletus (Viewer on team-alpha UAT), Mary (insurance)
    const { argon2id } = await import('hash-wasm')
    const userHash = await argon2id({
      password: USER_PASS,
      salt: randomBytes(16),
      parallelism: 1,
      iterations: 2,
      memorySize: 19456,
      hashLength: 32,
      outputType: 'encoded'
    })

    const db = new pg.Client({ connectionString: dbUrl })
    await db.connect()

    const aliceId = (await db.query(`SELECT id FROM cp_users WHERE username = 'alice'`)).rows[0].id
    const bobId = randomUUID()
    const cletusId = randomUUID()
    const maryId = randomUUID()
    const teamAlphaId = randomUUID()
    const teamBetaId = randomUUID()
    const teamTechId = randomUUID()
    const teamInsId = randomUUID()
    const rtAlphaUatId = randomUUID()
    const rtAlphaProdId = randomUUID()
    const rtBetaUatId = randomUUID()
    const rtTechUatId = randomUUID()
    const rtInsUatId = randomUUID()
    const commit1 = 'c0mmit111111111111'

    await db.query(
      `INSERT INTO cp_users (id, username, display_name, password_hash, status) VALUES
       ($1, 'bob', 'Bob Alpha', $4, 'active'),
       ($2, 'cletus', 'Cletus Viewer', $4, 'active'),
       ($3, 'mary', 'Mary Insurance', $4, 'active')`,
      [bobId, cletusId, maryId, userHash]
    )

    // 3 core tenants + 200 synthetic consumer tenants for HYB-11 scale
    await db.query(
      `INSERT INTO cp_tenants (id, org_unit_id, name, isolation_mode, environments, quota, status, applied_commit) VALUES
       ('payment-dev', 'org-pay', '支付開發課', 'dedicated_schema', ARRAY['DEV','UAT','PROD'], '{"maxConcurrentRuns":20}', 'active', $1),
       ('insurance', 'org-ins', '保險系統部', 'dedicated_schema', ARRAY['DEV','UAT','PROD'], '{"maxConcurrentRuns":15}', 'active', $1),
       ('technology-services', 'org-tech', '技術服務處', 'dedicated_schema', ARRAY['DEV','UAT','PROD'], '{"maxConcurrentRuns":50}', 'active', $1)`,
      [commit1]
    )

    await db.query(
      `INSERT INTO cp_tenant_members (tenant_id, user_id) VALUES
       ('payment-dev', $1), ('insurance', $1), ('technology-services', $1),
       ('payment-dev', $2), ('payment-dev', $3), ('insurance', $4)`,
      [aliceId, bobId, cletusId, maryId]
    )

    await db.query(
      `INSERT INTO cp_teams (id, name, slug, description, tenant_id, member_source, applied_commit) VALUES
       ($1, '甲組', 'alpha', 'Team Alpha', 'payment-dev', 'local', $5),
       ($2, '乙組', 'beta', 'Team Beta', 'payment-dev', 'local', $5),
       ($3, '知識組', 'tech', 'Tech Services Team', 'technology-services', 'local', $5),
       ($4, '保險組', 'ins', 'Insurance Team', 'insurance', 'local', $5)`,
      [teamAlphaId, teamBetaId, teamTechId, teamInsId, commit1]
    )

    await db.query(
      `INSERT INTO cp_team_members (team_id, user_id) VALUES
       ($1, $5), ($2, $5), ($1, $6), ($4, $7), ($3, $8)`,
      [teamAlphaId, teamBetaId, teamTechId, teamInsId, bobId, cletusId, maryId, aliceId]
    )

    await db.query(
      `INSERT INTO cp_runtimes (id, name, environment, team_id, tenant_id, endpoint_id, credential_mode, credential_id, enabled, health_status, runtime_scope, applied_commit) VALUES
       ($1, 'Alpha UAT', 'UAT', $6, 'payment-dev', 'ep-uat', 'service_account', 'cred-1', TRUE, 'available', 'dedicated', $10),
       ($2, 'Alpha PROD', 'PROD', $6, 'payment-dev', 'ep-prod', 'service_account', 'cred-1', TRUE, 'available', 'dedicated', $10),
       ($3, 'Beta UAT', 'UAT', $7, 'payment-dev', 'ep-uat', 'service_account', 'cred-1', TRUE, 'available', 'dedicated', $10),
       ($4, 'Tech UAT', 'UAT', $8, 'technology-services', 'ep-uat', 'service_account', 'cred-1', TRUE, 'available', 'shared', $10),
       ($5, 'Ins UAT', 'UAT', $9, 'insurance', 'ep-uat', 'service_account', 'cred-1', TRUE, 'available', 'dedicated', $10)`,
      [rtAlphaUatId, rtAlphaProdId, rtBetaUatId, rtTechUatId, rtInsUatId, teamAlphaId, teamBetaId, teamTechId, teamInsId, commit1]
    )

    // Bob: team_admin on team-alpha UAT ONLY (NOT team-beta, NOT PROD!)
    // Cletus: viewer on team-alpha UAT
    await db.query(
      `INSERT INTO cp_role_bindings (id, subject_type, subject_id, team_id, tenant_id, environment, role, sensitive_actions, applied_commit) VALUES
       ($1, 'user', $2, $3, 'payment-dev', 'UAT', 'team_admin', '{}', $4),
       ($5, 'user', $6, $3, 'payment-dev', 'UAT', 'viewer', '{}', $4),
       ($7, 'user', $8, $9, 'technology-services', 'UAT', 'team_admin', '{}', $4)`,
      [randomUUID(), bobId, teamAlphaId, commit1, randomUUID(), cletusId, randomUUID(), aliceId, teamTechId]
    )

    // Core SharedService + 999 more for 1,000-capability scale test
    const consumerIdsRes = await db.query(`SELECT ARRAY['payment-dev', 'insurance'] || ARRAY(SELECT 'consumer-' || LPAD(g::text, 3, '0') FROM generate_series(1, 199) AS g) AS ids`)
    const allAllowedConsumers = consumerIdsRes.rows[0].ids
    await db.query(
      `INSERT INTO cp_shared_services
        (id, provider_tenant_id, environment, owner_team_id, service_category, runtime_id,
         component_kind, component_id, contract_version, input_schema_ref, output_schema_ref,
         data_classes, visibility, allowed_tenant_ids, isolation, status, applied_commit)
       VALUES
        ('impact-analysis-v1', 'technology-services', 'UAT', $1, 'knowledge', $2,
         'workflow', 'impact-analysis', 'v1', 'in-v1', 'out-v1',
         ARRAY['repository-metadata'], 'listed', $4, 'consumer-tenant', 'active', $3)`,
      [teamTechId, rtTechUatId, commit1, allAllowedConsumers]
    )

    // Bulk insert 999 additional listed capabilities
    await db.query(
      `INSERT INTO cp_shared_services
        (id, provider_tenant_id, environment, owner_team_id, service_category, runtime_id,
         component_kind, component_id, contract_version, input_schema_ref, output_schema_ref,
         data_classes, visibility, allowed_tenant_ids, isolation, status, applied_commit)
       SELECT
         'cap-' || LPAD(g::text, 4, '0'),
         'technology-services', 'UAT', $1, 'testing', $2,
         'workflow', 'wf-' || g, 'v1', 'in-v1', 'out-v1',
         ARRAY['metadata'], 'listed', ARRAY['payment-dev'], 'consumer-tenant', 'active', $3
       FROM generate_series(1, 999) AS g`,
      [teamTechId, rtTechUatId, commit1]
    )

    // Active subscription for payment-dev
    await db.query(
      `INSERT INTO cp_service_subscriptions
        (id, consumer_tenant_id, environment, provider_tenant_id, publication_id, contract_version,
         consumer_runtime_id, workflow_id, step_id, actions, max_concurrent_runs, timeout_seconds,
         expires_at, status, applied_commit)
       VALUES
        ('sub-impact', 'payment-dev', 'UAT', 'technology-services', 'impact-analysis-v1', 'v1',
         $1, 'software-delivery', 'impact', ARRAY['invoke'], 5, 30,
         '2027-12-31T00:00:00Z', 'active', $2)`,
      [rtAlphaUatId, commit1]
    )

    // Seed 199 more consumer tenants + own teams + runtimes + subscriptions (total 200) on impact-analysis-v1
    await db.query(
      `INSERT INTO cp_tenants (id, org_unit_id, name, isolation_mode, environments, quota, status, applied_commit)
       SELECT 'consumer-' || LPAD(g::text, 3, '0'), 'org-c-' || g, '消費單位 ' || LPAD(g::text, 3, '0'),
              'dedicated_schema', ARRAY['UAT'], '{"maxConcurrentRuns":10}', 'active', $1
       FROM generate_series(1, 199) AS g`,
      [commit1]
    )
    await db.query(
      `INSERT INTO cp_teams (id, name, slug, description, tenant_id, member_source, applied_commit)
       SELECT gen_random_uuid(), 'C-Team-' || LPAD(g::text, 3, '0'), 'c-team-' || LPAD(g::text, 3, '0'),
              'Consumer team', 'consumer-' || LPAD(g::text, 3, '0'), 'local', $1
       FROM generate_series(1, 199) AS g`,
      [commit1]
    )
    await db.query(
      `INSERT INTO cp_runtimes (id, name, environment, team_id, tenant_id, endpoint_id, credential_mode, credential_id, enabled, health_status, runtime_scope, applied_commit)
       SELECT gen_random_uuid(), 'C-RT-' || LPAD(g::text, 3, '0'), 'UAT', tm.id, 'consumer-' || LPAD(g::text, 3, '0'),
              'ep-uat', 'service_account', 'cred-1', TRUE, 'available', 'dedicated', $1
       FROM generate_series(1, 199) AS g
       JOIN cp_teams tm ON tm.tenant_id = 'consumer-' || LPAD(g::text, 3, '0')`,
      [commit1]
    )
    await db.query(
      `INSERT INTO cp_service_subscriptions
        (id, consumer_tenant_id, environment, provider_tenant_id, publication_id, contract_version,
         consumer_runtime_id, workflow_id, step_id, actions, max_concurrent_runs, timeout_seconds,
         expires_at, status, applied_commit)
       SELECT 'sub-c-' || LPAD(g::text, 3, '0'), 'consumer-' || LPAD(g::text, 3, '0'), 'UAT',
              'technology-services', 'impact-analysis-v1', 'v1',
              r.id, 'software-delivery', 'impact', ARRAY['invoke'], 3, 30,
              '2027-12-31T00:00:00Z', 'active', $1
       FROM generate_series(1, 199) AS g
       JOIN cp_runtimes r ON r.tenant_id = 'consumer-' || LPAD(g::text, 3, '0')`,
      [commit1]
    )

    await db.query(
      `INSERT INTO cp_config_sync_state (scope_key, desired_commit, applied_commit, last_checked_at, sync_state)
       VALUES ('global', $1, $1, NOW(), 'Synced')`,
      [commit1]
    )

    // 3. Start production Next.js server
    const runtimeOptions = {
      endpoints: [
        { id: 'ep-uat', label: 'UAT', url: upBase, allowedEnvironments: ['DEV', 'UAT', 'PROD'] },
        { id: 'ep-prod', label: 'PROD', url: upBase, allowedEnvironments: ['PROD'] }
      ],
      credentials: [{ id: 'cred-1', label: 'Cred 1', vaultKvPath: '__public__', allowedEnvironments: ['DEV', 'UAT', 'PROD'] }]
    }

    uiProc = spawn(process.execPath, [join(process.cwd(), 'node_modules/next/dist/bin/next'), 'start', '-H', '127.0.0.1', '-p', String(UI_PORT)], {
      env: {
        ...process.env,
        NODE_ENV: 'production',
        CONTROL_PLANE_MODE: 'managed',
        CONTROL_PLANE_MULTI_TENANT: 'true',
        CONTROL_PLANE_CONFIG_MODE: 'gitops',
        CONTROL_PLANE_DATABASE_URL: dbUrl,
        CONTROL_PLANE_INSECURE_LOCAL_COOKIE: 'true',
        CONTROL_PLANE_RUNTIME_OPTIONS: JSON.stringify(runtimeOptions)
      },
      stdio: 'pipe'
    })
    await waitForHttp(`${UI_ORIGIN}/api/control-plane/v1/auth/me`)

    const alice = await loginAs('alice', ADMIN_PASS)
    const bob = await loginAs('bob', USER_PASS)
    const cletus = await loginAs('cletus', USER_PASS)

    // HYB-05: Per-resource YAML visibility & out-of-scope rejection
    const bobRes = await apiReq(bob, '/tenants/payment-dev/config/resources?kind=Runtime&pageSize=50', { tenantId: 'payment-dev' })
    assert.equal(bobRes.status, 200)
    const rtAlphaUatItem = bobRes.json.items.find((i) => i.id === rtAlphaUatId)
    const rtBetaUatItem = bobRes.json.items.find((i) => i.id === rtBetaUatId)
    const rtAlphaProdItem = bobRes.json.items.find((i) => i.id === rtAlphaProdId)
    assert.ok(rtAlphaUatItem.yaml, 'Bob should see YAML for Team Alpha UAT')
    assert.equal(rtBetaUatItem.yaml, null, 'Bob must NOT see YAML for Team Beta UAT')
    assert.equal(rtAlphaProdItem.yaml, null, 'Bob must NOT see YAML for Team Alpha PROD')

    const bobPlanBeta = await apiReq(bob, '/tenants/payment-dev/config/plans', {
      method: 'POST',
      tenantId: 'payment-dev',
      body: {
        baseCommit: commit1,
        environment: 'UAT',
        changes: [
          {
            op: 'update',
            kind: 'Runtime',
            id: rtBetaUatId,
            tenantId: 'payment-dev',
            environment: 'UAT',
            document: {
              apiVersion: 'agent-platform/v1alpha1',
              kind: 'Runtime',
              metadata: { id: rtBetaUatId, tenantId: 'payment-dev', environment: 'UAT' },
              spec: { name: 'Beta Hack', ownerTeamId: teamBetaId, endpointId: 'ep-uat', credentialMode: 'service_account', credentialRef: 'cred-1', enabled: true, runtimeScope: 'dedicated' }
            }
          }
        ]
      }
    })
    assert.equal(bobPlanBeta.status, 403, `Expected 403 for Team Beta plan, got ${bobPlanBeta.status}`)
    report.checks.hyb05ScopedAuthzAndYaml = 'PASS'

    // HYB-06 & 1,000-capability scale
    const capPage1 = await apiReq(bob, '/tenants/payment-dev/capabilities?page=1&pageSize=5', { tenantId: 'payment-dev' })
    const capPage200 = await apiReq(bob, '/tenants/payment-dev/capabilities?page=200&pageSize=5', { tenantId: 'payment-dev' })
    assert.equal(capPage1.status, 200)
    assert.equal(capPage1.json.items.length, 5)
    assert.equal(capPage1.json.pagination.totalItems, 1000)
    assert.equal(capPage200.json.items.length, 5)

    // Personal permission: Bob (team_admin) canRun=true; Cletus (viewer) canRun=false
    const bobImpact = await apiReq(bob, '/tenants/payment-dev/capabilities?q=impact-analysis-v1', { tenantId: 'payment-dev' })
    const cletusImpact = await apiReq(cletus, '/tenants/payment-dev/capabilities?q=impact-analysis-v1', { tenantId: 'payment-dev' })
    assert.equal(bobImpact.json.items[0].personalPermission.canRun, true)
    assert.equal(cletusImpact.json.items[0].personalPermission.canRun, false)
    assert.equal(cletusImpact.json.items[0].personalPermission.reasonCode, 'personal_role_read_only')

    // 200 consumer tenants pagination on provider bindings
    const provBind1 = await apiReq(alice, '/tenants/technology-services/publications/impact-analysis-v1/bindings?environment=UAT&page=1&pageSize=25', { tenantId: 'technology-services' })
    assert.equal(provBind1.status, 200)
    assert.equal(provBind1.json.pagination.totalItems, 200)
    assert.equal(provBind1.json.items.length, 25)
    report.checks.hyb06Scale1000And200AndPermissions = 'PASS'

    // HYB-07 & HYB-08: Update concurrency 5 -> 8, idempotent submit, effective stays 5, mine=true after re-login, withdraw
    const expandPlan = await apiReq(bob, '/tenants/payment-dev/config/plans', {
      method: 'POST',
      tenantId: 'payment-dev',
      body: {
        baseCommit: commit1,
        environment: 'UAT',
        changes: [
          {
            op: 'update',
            kind: 'ServiceSubscription',
            id: 'sub-impact',
            tenantId: 'payment-dev',
            environment: 'UAT',
            expectedRevision: 1,
            document: {
              apiVersion: 'agent-platform/v1alpha1',
              kind: 'ServiceSubscription',
              metadata: { id: 'sub-impact', tenantId: 'payment-dev', environment: 'UAT' },
              spec: {
                providerTenantId: 'technology-services',
                publicationId: 'impact-analysis-v1',
                contractVersion: 'v1',
                consumerRuntimeId: rtAlphaUatId,
                workflowId: 'software-delivery',
                stepId: 'impact',
                actions: ['invoke'],
                maxConcurrentRuns: 8,
                timeoutSeconds: 30,
                expiresAt: '2027-12-31T00:00:00Z'
              }
            }
          }
        ]
      }
    })
    assert.equal(expandPlan.status, 200)
    assert.equal(expandPlan.json.ok, true, `expandPlan blocked: ${JSON.stringify(expandPlan.json.blockingReasons)}`)

    const idemKey = `hyb11-idem-${RUN_ID}`
    const sub1 = await apiReq(bob, '/tenants/payment-dev/config/changes', {
      method: 'POST',
      tenantId: 'payment-dev',
      headers: { 'Idempotency-Key': idemKey },
      body: { planId: expandPlan.json.planId, digest: expandPlan.json.digest, reason: '擴充並行 5 -> 8' }
    })
    const sub2 = await apiReq(bob, '/tenants/payment-dev/config/changes', {
      method: 'POST',
      tenantId: 'payment-dev',
      headers: { 'Idempotency-Key': idemKey },
      body: { planId: expandPlan.json.planId, digest: expandPlan.json.digest, reason: '擴充並行 5 -> 8' }
    })
    assert.equal(sub1.status, 202)
    assert.equal(sub2.status, 202)
    assert.equal(sub1.json.changeId, sub2.json.changeId)
    assert.equal(sub2.json.deduplicated, true)

    // Effective value remains 5 while pendingChange is in_review
    const checkPending = await apiReq(bob, '/tenants/payment-dev/capabilities?q=impact-analysis-v1', { tenantId: 'payment-dev' })
    assert.equal(checkPending.json.items[0].maxConcurrentRuns, 5)
    assert.equal(checkPending.json.items[0].pendingChange.status, 'in_review')

    // Re-login and query mine=true
    const bobRelogin = await loginAs('bob', USER_PASS)
    const mineList = await apiReq(bobRelogin, '/tenants/payment-dev/config/changes?mine=true', { tenantId: 'payment-dev' })
    assert.equal(mineList.status, 200)
    assert.ok(mineList.json.items.some((i) => i.changeId === sub1.json.changeId && i.canWithdraw === true))

    // Other user (Cletus) cannot withdraw Bob's change
    const otherWithdraw = await apiReq(cletus, `/tenants/payment-dev/config/changes/${sub1.json.changeId}/withdraw`, {
      method: 'POST',
      tenantId: 'payment-dev'
    })
    assert.equal(otherWithdraw.status, 403)

    // Bob withdraws + idempotent retry
    const w1 = await apiReq(bobRelogin, `/tenants/payment-dev/config/changes/${sub1.json.changeId}/withdraw`, {
      method: 'POST',
      tenantId: 'payment-dev'
    })
    const w2 = await apiReq(bobRelogin, `/tenants/payment-dev/config/changes/${sub1.json.changeId}/withdraw`, {
      method: 'POST',
      tenantId: 'payment-dev'
    })
    assert.equal(w1.status, 200)
    assert.equal(w1.json.status, 'withdrawn')
    assert.equal(w2.status, 200)
    assert.equal(w2.json.idempotent, true)
    report.checks.hyb07And08SubmitMineWithdraw = 'PASS'

    // HYB-09: Team Admin cannot grant team_admin
    const badRolePlan = await apiReq(bob, '/tenants/payment-dev/config/plans', {
      method: 'POST',
      tenantId: 'payment-dev',
      body: {
        baseCommit: commit1,
        environment: 'UAT',
        changes: [
          {
            op: 'create',
            kind: 'RoleBinding',
            id: 'rb-bad-esc',
            tenantId: 'payment-dev',
            environment: 'UAT',
            document: {
              apiVersion: 'agent-platform/v1alpha1',
              kind: 'RoleBinding',
              metadata: { id: 'rb-bad-esc', tenantId: 'payment-dev', environment: 'UAT' },
              spec: { subjectType: 'user', subjectId: cletusId, teamId: teamAlphaId, role: 'team_admin', sensitiveActions: [] }
            }
          }
        ]
      }
    })
    assert.equal(badRolePlan.status, 403)
    report.checks.hyb09RoleDelegation = 'PASS'

    // 4. Playwright Chrome responsive (1440, 1024, 375 px) + keyboard Esc
    const { chromium } = await import('playwright-core')
    const browser = await chromium.launch({
      headless: true,
      channel: 'chrome',
      args: ['--no-sandbox']
    }).catch(() => chromium.launch({ headless: true, args: ['--no-sandbox'] }))

    try {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
      const page = await ctx.newPage()
      const pageErrors = []
      page.on('pageerror', (e) => pageErrors.push(e.message))

      await page.goto(UI_ORIGIN, { waitUntil: 'networkidle' })
      await page.fill('input[type="text"]', 'bob')
      await page.fill('input[type="password"]', USER_PASS)
      await page.click('button[type="submit"]')
      await page.waitForTimeout(1500)

      // Open Control Plane -> Tenants & Services
      const cpBtn = page.getByRole('button', { name: /Control Plane/i })
      if (await cpBtn.isVisible().catch(() => false)) await cpBtn.click()
      await page.getByRole('button', { name: /Tenants & Services/i }).click()
      await page.waitForSelector('section[aria-label="Tenants & Services"]', { timeout: 10000 })

      // Check zero overflow at 1440, 1024, 375
      for (const vp of [
        { width: 1440, height: 900 },
        { width: 1024, height: 768 },
        { width: 375, height: 900 }
      ]) {
        await page.setViewportSize(vp)
        await page.waitForTimeout(400)
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)
        assert.equal(overflow, false, `Horizontal overflow detected at ${vp.width}x${vp.height}`)
      }

      // Verify My requests tab shows withdrawn request
      await page.getByRole('tab', { name: 'My requests' }).click()
      await page.waitForSelector('text=Withdrawn', { timeout: 10000 })

      assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join('; ')}`)
      report.checks.playwright1440_1024_375ZeroOverflow = 'PASS'
      await ctx.close()
    } finally {
      await browser.close()
    }

    await db.end()
    console.log(JSON.stringify({ ok: true, ...report }, null, 2))
  } finally {
    if (uiProc) uiProc.kill('SIGTERM')
    upstream.close()
    try {
      docker(['rm', '-f', PG_NAME])
    } catch {
      // ignore cleanup error
    }
  }
}

main().catch((err) => {
  console.error('HYB-11 LIVE E2E FAILED:', err)
  process.exit(1)
})
