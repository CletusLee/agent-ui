import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { join } from 'node:path'

const RUN_ID = randomBytes(4).toString('hex')
const PG_NAME = `hyb-e2e-pg-${RUN_ID}`
const PG_PORT = 15740 + (parseInt(RUN_ID.slice(0, 2), 16) % 200)
const UI_PORT = 3360 + (parseInt(RUN_ID.slice(2, 4), 16) % 100)
const UI_ORIGIN = `http://127.0.0.1:${UI_PORT}`
const ADMIN_PASS = `HybAdmin_${RUN_ID}_#99`
const USER_PASS = `HybUser_${RUN_ID}_#88`
const PG_PASS = `pg_${RUN_ID}`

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
  const reqHeaders = {
    Cookie: auth.cookieHeader,
    ...headers
  }
  if (tenantId) reqHeaders['X-Tenant-Id'] = tenantId
  if (method !== 'GET' && method !== 'HEAD') {
    reqHeaders['X-CSRF-Token'] = auth.csrfToken
    reqHeaders['Origin'] = UI_ORIGIN
  }
  if (body !== undefined) {
    reqHeaders['Content-Type'] = 'application/json'
  }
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
  const upstream = createServer((req, res) => {
    const url = req.url || '/'
    const send = (code, payload) => {
      res.writeHead(code, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(payload))
    }
    if (url.endsWith('/health')) return send(200, { status: 'ok' })
    if (url.endsWith('/info')) return send(200, { agno_version: '3.2.1', os_id: 'hyb-uat' })
    if (url.endsWith('/config')) return send(200, { agents: [], teams: [], workflows: [] })
    if (url.includes('/approvals')) return send(200, { meta: { total_count: 1 }, data: [] })
    if (url.endsWith('/queue/stats')) return send(200, { counts: { queued: 2 }, oldest_queued_age_seconds: 10 })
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

    // 2. Run migrations twice (idempotency check) + bootstrap Alice (Platform Admin)
    for (let i = 0; i < 2; i++) {
      execFileSync(process.execPath, [join(process.cwd(), 'scripts/cp-migrate.mjs')], {
        env: { ...process.env, CONTROL_PLANE_MIGRATION_URL: dbUrl, CONTROL_PLANE_APP_ROLE: 'postgres' },
        stdio: 'pipe'
      })
    }
    execFileSync(
      process.execPath,
      [join(process.cwd(), 'scripts/cp-bootstrap-admin.mjs'), '--username', 'alice', '--display-name', 'Alice Platform'],
      {
        env: { ...process.env, CONTROL_PLANE_DATABASE_URL: dbUrl, BOOTSTRAP_ADMIN_PASSWORD: ADMIN_PASS },
        stdio: 'pipe'
      }
    )

    // 3. Seed 3-tenant UAT topology directly in Postgres (as initial applied GitOps baseline)
    const client = new pg.Client({ connectionString: dbUrl })
    await client.connect()
    const aliceId = (await client.query(`SELECT id FROM cp_users WHERE username = 'alice'`)).rows[0].id

    const techTeamId = randomUUID()
    const payTeamId = randomUUID()
    const insTeamId = randomUUID()
    const techRtId = randomUUID()
    const payRtId = randomUUID()
    const insRtId = randomUUID()
    const baseCommit = 'commit-base-001'

    await client.query(
      `INSERT INTO cp_tenants (id, org_unit_id, name, isolation_mode, environments, quota, applied_commit)
       VALUES
         ('technology-services', 'ou-tech', '技術服務處', 'dedicated_schema', ARRAY['UAT','PROD'], '{"maxConcurrentRuns":20}', $1),
         ('payment-dev', 'ou-pay', '支付開發課', 'dedicated_schema', ARRAY['UAT','PROD'], '{"maxConcurrentRuns":10}', $1),
         ('insurance', 'ou-ins', '保險系統部', 'dedicated_schema', ARRAY['UAT','PROD'], '{"maxConcurrentRuns":10}', $1)`,
      [baseCommit]
    )
    await client.query(
      `INSERT INTO cp_tenant_members (tenant_id, user_id) VALUES
         ('technology-services', $1), ('payment-dev', $1), ('insurance', $1)`,
      [aliceId]
    )
    await client.query(
      `INSERT INTO cp_teams (id, name, slug, tenant_id, applied_commit) VALUES
         ($1, 'Knowledge Team', 'knowledge-team', 'technology-services', $4),
         ($2, 'Payment Team', 'payment-team', 'payment-dev', $4),
         ($3, 'Insurance Team', 'insurance-team', 'insurance', $4)`,
      [techTeamId, payTeamId, insTeamId, baseCommit]
    )
    await client.query(
      `INSERT INTO cp_runtimes (id, name, environment, team_id, tenant_id, endpoint_id, credential_mode, credential_id, enabled, service_category, runtime_scope, applied_commit) VALUES
         ($1, 'Knowledge UAT', 'UAT', $4, 'technology-services', 'ep-uat', 'service_account', 'cred-uat', TRUE, 'knowledge', 'shared', $7),
         ($2, 'Payment UAT', 'UAT', $5, 'payment-dev', 'ep-uat', 'service_account', 'cred-uat', TRUE, 'development', 'dedicated', $7),
         ($3, 'Insurance UAT', 'UAT', $6, 'insurance', 'ep-uat', 'service_account', 'cred-uat', TRUE, 'development', 'dedicated', $7)`,
      [techRtId, payRtId, insRtId, techTeamId, payTeamId, insTeamId, baseCommit]
    )
    await client.query(
      `INSERT INTO cp_shared_services
        (id, provider_tenant_id, environment, owner_team_id, service_category, runtime_id,
         component_kind, component_id, contract_version, input_schema_ref, output_schema_ref,
         data_classes, visibility, allowed_tenant_ids, isolation, applied_commit)
       VALUES
        ('impact-analysis-v1', 'technology-services', 'UAT', $1, 'knowledge', $2,
         'workflow', 'impact-analysis', 'v1', 'impact-request-v1', 'impact-summary-v1',
         ARRAY['repository-metadata'], 'listed', ARRAY['payment-dev','insurance'], 'consumer-tenant', $3)`,
      [techTeamId, techRtId, baseCommit]
    )
    await client.query(
      `INSERT INTO cp_service_subscriptions
        (id, consumer_tenant_id, environment, provider_tenant_id, publication_id, contract_version,
         consumer_runtime_id, workflow_id, step_id, actions, max_concurrent_runs, timeout_seconds,
         expires_at, status, applied_commit)
       VALUES
        ('delivery-impact', 'payment-dev', 'UAT', 'technology-services', 'impact-analysis-v1', 'v1',
         $1, 'software-delivery', 'impact', ARRAY['invoke'], 5, 30,
         '2027-12-31T00:00:00Z', 'active', $2)`,
      [payRtId, baseCommit]
    )
    await client.query(
      `INSERT INTO cp_config_sync_state (scope_key, desired_commit, applied_commit, last_checked_at, sync_state)
       VALUES ('global', $1, $1, NOW(), 'Synced')`,
      [baseCommit]
    )
    await client.end()

    // 4. Start production Next.js server with Multi-Tenant + GitOps enabled
    const runtimeOptions = {
      endpoints: [{ id: 'ep-uat', label: 'UAT AgentOS', baseUrl: upBase, allowedEnvironments: ['UAT', 'DEV', 'PROD'] }],
      credentials: [{ id: 'cred-uat', label: 'Public UAT', vaultKvPath: '__public__', allowedEnvironments: ['UAT', 'DEV', 'PROD'] }]
    }
    const nextBin = join(process.cwd(), 'node_modules', 'next', 'dist', 'bin', 'next')
    uiProc = spawn(process.execPath, [nextBin, 'start', '-H', '127.0.0.1', '-p', String(UI_PORT)], {
      env: {
        ...process.env,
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

    // CFG-02: POST /users with role/teamId rejected atomically (0 partial user created)
    const badUserCreate = await apiReq(alice, '/users', {
      method: 'POST',
      body: { username: 'partial_bob', displayName: 'Partial Bob', password: USER_PASS, teamId: payTeamId, role: 'developer' }
    })
    assert.equal(badUserCreate.status, 409)
    assert.equal(badUserCreate.json.code, 'config_managed_by_git')

    // Verify partial_bob was NOT created in DB
    const checkClient = new pg.Client({ connectionString: dbUrl })
    await checkClient.connect()
    const partialRows = await checkClient.query(`SELECT id FROM cp_users WHERE username = 'partial_bob'`)
    assert.equal(partialRows.rowCount, 0, 'POST /users with role must not create partial user')

    // Pure identity POST /users succeeds!
    const bobCreate = await apiReq(alice, '/users', {
      method: 'POST',
      body: { username: 'bob', displayName: 'Bob Payment', password: USER_PASS }
    })
    assert.equal(bobCreate.status, 201)
    const bobId = bobCreate.json.id

    const maryCreate = await apiReq(alice, '/users', {
      method: 'POST',
      body: { username: 'mary', displayName: 'Mary Insurance', password: USER_PASS }
    })
    assert.equal(maryCreate.status, 201)
    const maryId = maryCreate.json.id

    // Assign bob -> payment-dev only, mary -> insurance only (simulating applied GitOps bindings)
    await checkClient.query(`INSERT INTO cp_tenant_members (tenant_id, user_id) VALUES ('payment-dev', $1), ('insurance', $2)`, [bobId, maryId])
    await checkClient.query(`INSERT INTO cp_team_members (team_id, user_id) VALUES ($1, $2), ($3, $4)`, [payTeamId, bobId, insTeamId, maryId])
    await checkClient.query(
      `INSERT INTO cp_role_bindings (id, subject_type, subject_id, team_id, tenant_id, environment, role)
       VALUES ($1, 'user', $2, $3, 'payment-dev', 'UAT', 'team_admin'),
              ($4, 'user', $5, $6, 'insurance', 'UAT', 'team_admin')`,
      [randomUUID(), bobId, payTeamId, randomUUID(), maryId, insTeamId]
    )
    await checkClient.end()

    const bob = await loginAs('bob', USER_PASS)
    const mary = await loginAs('mary', USER_PASS)

    // HYB-01: Tenant list & strict isolation
    const aliceTenants = await apiReq(alice, '/me/tenants')
    assert.equal(aliceTenants.status, 200)
    assert.equal(aliceTenants.json.items.length, 3)

    const bobTenants = await apiReq(bob, '/me/tenants')
    assert.deepEqual(bobTenants.json.items.map((t) => t.id), ['payment-dev'])

    const maryTenants = await apiReq(mary, '/me/tenants')
    assert.deepEqual(maryTenants.json.items.map((t) => t.id), ['insurance'])

    // Missing X-Tenant-Id rejected
    const noHeader = await apiReq(bob, '/runtimes')
    assert.equal(noHeader.status, 400)
    assert.equal(noHeader.json.code, 'tenant_header_required')

    // Cross-tenant header rejected
    const crossTenant = await apiReq(bob, '/runtimes', { tenantId: 'insurance' })
    assert.equal(crossTenant.status, 403)
    assert.equal(crossTenant.json.code, 'tenant_access_denied')

    // Bob sees ONLY Payment UAT
    const bobRuntimes = await apiReq(bob, '/runtimes', { tenantId: 'payment-dev' })
    assert.equal(bobRuntimes.status, 200)
    assert.equal(bobRuntimes.json.items.length, 1)
    assert.equal(bobRuntimes.json.items[0].name, 'Payment UAT')

    // Path vs header mismatch rejected
    const mismatch = await apiReq(alice, '/tenants/payment-dev/bindings', { tenantId: 'insurance' })
    assert.equal(mismatch.status, 400)
    assert.equal(mismatch.json.code, 'tenant_scope_mismatch')

    // CFG-02: Legacy config writes blocked with 409 config_managed_by_git
    const legacyRtPost = await apiReq(alice, '/runtimes', {
      method: 'POST',
      body: { name: 'Bypass', environment: 'UAT', teamId: payTeamId, endpointId: 'ep-uat', credentialMode: 'service_account', credentialId: 'cred-uat' }
    })
    assert.equal(legacyRtPost.status, 409)
    assert.equal(legacyRtPost.json.code, 'config_managed_by_git')

    // Operational runtime test STILL works in GitOps mode!
    const opTest = await apiReq(bob, `/runtimes/${payRtId}/test`, { method: 'POST', tenantId: 'payment-dev' })
    assert.equal(opTest.status, 200)
    assert.equal(opTest.json.health, 'available')

    // HYB-02 & CFG-05: Payment is subscribed, Insurance is explore-only
    const payCaps = await apiReq(bob, '/tenants/payment-dev/capabilities?view=shared', { tenantId: 'payment-dev' })
    assert.equal(payCaps.status, 200)
    assert.equal(payCaps.json.items[0].publicationId, 'impact-analysis-v1')
    assert.equal(payCaps.json.items[0].subscriptionStatus, 'active')

    const insCaps = await apiReq(mary, '/tenants/insurance/capabilities?view=shared', { tenantId: 'insurance' })
    assert.equal(insCaps.status, 200)
    assert.equal(insCaps.json.items[0].publicationId, 'impact-analysis-v1')
    assert.equal(insCaps.json.items[0].subscriptionStatus, 'not_subscribed')

    // HYB-03: Check subscriptions, but fail closed until workflow definitions are verified.
    const payPreflight = await apiReq(bob, '/tenants/payment-dev/workflows/software-delivery/preflight', {
      method: 'POST',
      tenantId: 'payment-dev',
      body: {
        consumerRuntimeId: payRtId,
        environment: 'UAT',
        requiredSteps: [{ stepId: 'impact', mode: 'remote', requiredPublicationId: 'impact-analysis-v1', requiredContractVersion: 'v1' }]
      }
    })
    assert.equal(payPreflight.status, 200)
    assert.equal(payPreflight.json.canStart, false)
    assert.equal(payPreflight.json.steps[0].reasonCode, 'allowed')
    assert.ok(payPreflight.json.steps.some(step => step.reasonCode === 'workflow_definition_unverified'))

    const insPreflight = await apiReq(mary, '/tenants/insurance/workflows/software-delivery/preflight', {
      method: 'POST',
      tenantId: 'insurance',
      body: {
        consumerRuntimeId: insRtId,
        environment: 'UAT',
        requiredSteps: [{ stepId: 'impact', mode: 'remote', requiredPublicationId: 'impact-analysis-v1', requiredContractVersion: 'v1' }]
      }
    })
    assert.equal(insPreflight.status, 200)
    assert.equal(insPreflight.json.canStart, false)
    assert.equal(insPreflight.json.steps[0].reasonCode, 'subscription_not_authorized')

    // CFG-03: Plan -> Idempotent Change Submit -> Conflict check -> Self-approval rejection
    const insSubYaml = [
      'apiVersion: agent-platform/v1alpha1',
      'kind: ServiceSubscription',
      'metadata:',
      '  tenantId: insurance',
      '  environment: UAT',
      '  id: ins-impact',
      'spec:',
      '  providerTenantId: technology-services',
      '  publicationId: impact-analysis-v1',
      '  contractVersion: v1',
      `  consumerRuntimeId: ${insRtId}`,
      '  workflowId: software-delivery',
      '  stepId: impact',
      '  actions: [invoke]',
      '  maxConcurrentRuns: 3',
      '  timeoutSeconds: 30',
      '  expiresAt: "2027-12-31T00:00:00Z"'
    ].join('\n')

    const planRes = await apiReq(mary, '/tenants/insurance/config/plans', {
      method: 'POST',
      tenantId: 'insurance',
      body: {
        baseCommit,
        environment: 'UAT',
        changes: [{ op: 'create', kind: 'ServiceSubscription', id: 'ins-impact', tenantId: 'insurance', environment: 'UAT', yaml: insSubYaml }]
      }
    })
    assert.equal(planRes.status, 200)
    assert.equal(planRes.json.ok, true, JSON.stringify(planRes.json.blockingReasons))
    assert.equal(planRes.json.approvalRequirements.length, 2)

    // Self-declared approved status rejected (422)
    const selfApproveHttp = await apiReq(mary, '/tenants/insurance/config/changes', {
      method: 'POST',
      tenantId: 'insurance',
      headers: { 'Idempotency-Key': 'k-bad' },
      body: { planId: planRes.json.planId, digest: planRes.json.digest, reason: 'try approve', status: 'approved' }
    })
    assert.equal(selfApproveHttp.status, 422)

    // First valid submit -> 202
    const sub1 = await apiReq(mary, '/tenants/insurance/config/changes', {
      method: 'POST',
      tenantId: 'insurance',
      headers: { 'Idempotency-Key': 'k-ins-1' },
      body: { planId: planRes.json.planId, digest: planRes.json.digest, reason: 'Subscribe impact analysis' }
    })
    assert.equal(sub1.status, 202)
    assert.equal(sub1.json.deduplicated, false)

    // Duplicate with same key + same digest -> 202 deduplicated
    const sub2 = await apiReq(mary, '/tenants/insurance/config/changes', {
      method: 'POST',
      tenantId: 'insurance',
      headers: { 'Idempotency-Key': 'k-ins-1' },
      body: { planId: planRes.json.planId, digest: planRes.json.digest, reason: 'Subscribe impact analysis' }
    })
    assert.equal(sub2.status, 202)
    assert.equal(sub2.json.deduplicated, true)
    assert.equal(sub2.json.changeId, sub1.json.changeId)

    // Same key + different digest -> 409 conflict
    const subConflict = await apiReq(mary, '/tenants/insurance/config/changes', {
      method: 'POST',
      tenantId: 'insurance',
      headers: { 'Idempotency-Key': 'k-ins-1' },
      body: { planId: planRes.json.planId, digest: 'different-digest', reason: 'Conflict' }
    })
    assert.equal(subConflict.status, 409)

    // CFG-07: Emergency suspension immediately blocks preflight even while Synced
    const suspRes = await apiReq(bob, '/tenants/payment-dev/config/suspensions', {
      method: 'POST',
      tenantId: 'payment-dev',
      body: {
        targetKind: 'ServiceSubscription',
        targetId: 'delivery-impact',
        environment: 'UAT',
        ticketId: 'INC-2026-001',
        reason: 'Emergency incident drill',
        reviewAt: '2027-01-01T00:00:00Z'
      }
    })
    assert.equal(suspRes.status, 201)

    const payPreflightAfterSusp = await apiReq(bob, '/tenants/payment-dev/workflows/software-delivery/preflight', {
      method: 'POST',
      tenantId: 'payment-dev',
      body: {
        consumerRuntimeId: payRtId,
        environment: 'UAT',
        requiredSteps: [{ stepId: 'impact', mode: 'remote', requiredPublicationId: 'impact-analysis-v1', requiredContractVersion: 'v1' }]
      }
    })
    assert.equal(payPreflightAfterSusp.status, 200)
    assert.equal(payPreflightAfterSusp.json.canStart, false)
    assert.equal(payPreflightAfterSusp.json.steps[0].reasonCode, 'emergency_suspended')

    // Reconcile rejects arbitrary branch/repo
    const badReconcile = await apiReq(alice, '/tenants/payment-dev/config/reconcile', {
      method: 'POST',
      tenantId: 'payment-dev',
      body: { branch: 'attacker-branch', reason: 'override' }
    })
    assert.equal(badReconcile.status, 400)

    const okReconcile = await apiReq(alice, '/tenants/payment-dev/config/reconcile', {
      method: 'POST',
      tenantId: 'payment-dev',
      body: { reason: 'scheduled_check' }
    })
    assert.equal(okReconcile.status, 202)

    // CFG-06: Playwright 1440px & 375px live browser check
    let browserVerified = false
    try {
      const { chromium } = await import('playwright-core')
      const browser = await chromium.launch({ channel: 'chrome', headless: true })
      const pageErrors = []
      try {
        for (const vp of [
          { width: 1440, height: 900 },
          { width: 375, height: 900 }
        ]) {
          const ctx = await browser.newContext({ viewport: vp })
          const page = await ctx.newPage()
          page.on('pageerror', (e) => pageErrors.push(String(e)))
          await page.goto(UI_ORIGIN, { waitUntil: 'networkidle' })
          await page.fill('input[name="username"], input[autocomplete="username"]', 'alice')
          await page.fill('input[type="password"]', ADMIN_PASS)
          await page.click('button[type="submit"]')
          await page.waitForSelector('select[aria-label="Switch tenant"]', { timeout: 15000 })

          // Navigate to Control Plane view
          await page.goto(`${UI_ORIGIN}/?view=control`, { waitUntil: 'networkidle' })
          await page.waitForSelector('nav[aria-label="Control Plane"]', { timeout: 10000 })

          // Open Tenants & Services tab
          await page.getByRole('button', { name: 'Tenants & Services' }).click()
          await page.waitForSelector('section[aria-label="Tenants & Services"]', { timeout: 10000 })
          const overflow1 = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)
          assert.equal(overflow1, false, `Horizontal overflow on Tenants & Services at ${vp.width}px`)

          // Open Configuration tab
          await page.getByRole('button', { name: 'Configuration' }).click()
          await page.waitForSelector('section[aria-label="Configuration"]', { timeout: 10000 })
          const overflow2 = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)
          assert.equal(overflow2, false, `Horizontal overflow on Configuration at ${vp.width}px`)

          await ctx.close()
        }
        assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join('; ')}`)
        browserVerified = true
      } finally {
        await browser.close()
      }
    } catch (err) {
      throw err
    }

    console.log(
      JSON.stringify({
        status: 'PASS',
        runId: RUN_ID,
        checks: {
          migrationsIdempotent: true,
          hyb01TenantIsolation: true,
          cfg02LegacyWriteBlockedAndAtomicUserCreate: true,
          hyb02CatalogAndBindings: true,
          hyb03Preflight: true,
          cfg03PlanIdempotentSubmit: true,
          cfg07EmergencySuspensionAndReconcile: true,
          cfg06Playwright1440And375ZeroOverflow: browserVerified
        }
      })
    )
  } finally {
    if (uiProc) {
      uiProc.kill()
    }
    upstream.close()
    try {
      docker(['rm', '-f', PG_NAME])
    } catch {
      // ignore
    }
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
