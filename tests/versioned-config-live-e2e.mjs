import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { join } from 'node:path'

const RUN_ID = randomBytes(4).toString('hex')
const PG_NAME = `cfg16-e2e-pg-${RUN_ID}`
const PG_PORT = 15940 + (parseInt(RUN_ID.slice(0, 2), 16) % 200)
const UI_PORT = 3560 + (parseInt(RUN_ID.slice(2, 4), 16) % 100)
const UI_ORIGIN = `http://127.0.0.1:${UI_PORT}`
const DEMO_PASS = `Cfg16Pass_${RUN_ID}_#99`
const PG_PASS = `pg16_${RUN_ID}`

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
    const p = (req.url || '/').split('?')[0]
    const send = (code, payload) => {
      res.writeHead(code, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(payload))
    }
    if (p.endsWith('/health')) return send(200, { status: 'ok' })
    if (p.endsWith('/info')) return send(200, { agno_version: '3.2.1', os_id: 'cfg16-test' })
    if (p.endsWith('/config')) return send(200, { agents: [], teams: [], workflows: [] })
    return send(404, { detail: 'not found' })
  })
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r))
  const upBase = `http://127.0.0.1:${upstream.address().port}`

  let uiProc = null
  try {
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

    // CFG-09-A: Run migrations 0001..0005 twice (idempotency check)
    for (let i = 0; i < 2; i++) {
      execFileSync(process.execPath, [join(process.cwd(), 'scripts/cp-migrate.mjs')], {
        env: { ...process.env, CONTROL_PLANE_MIGRATION_URL: dbUrl, CONTROL_PLANE_APP_ROLE: 'postgres' },
        stdio: 'pipe'
      })
    }
    report.checks.cfg09Migrations0001to0005Idempotent = 'PASS'

    // Bootstrap Alice (Platform Admin #1)
    execFileSync(
      process.execPath,
      [join(process.cwd(), 'scripts/cp-bootstrap-admin.mjs'), '--username', 'alice', '--display-name', 'Alice Admin'],
      { env: { ...process.env, CONTROL_PLANE_DATABASE_URL: dbUrl, BOOTSTRAP_ADMIN_PASSWORD: DEMO_PASS }, stdio: 'pipe' }
    )

    const { argon2id } = await import('hash-wasm')
    const userHash = await argon2id({
      password: DEMO_PASS,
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
    const bobId = randomUUID() // Platform Admin #2 (independent approver!)
    const maryId = randomUUID() // Insurance Team Admin (consumer applicant)
    const maryRevId = randomUUID() // Insurance Team Admin #2 (independent consumer reviewer)
    const techId = randomUUID() // Tech Services Team Admin (provider reviewer)

    const teamInsId = randomUUID()
    const teamTechId = randomUUID()
    const rtInsUatId = randomUUID()
    const rtTechUatId = randomUUID()

    await db.query(
      `INSERT INTO cp_users (id, username, display_name, password_hash, status) VALUES
       ($1, 'bob', 'Bob Platform Reviewer', $5, 'active'),
       ($2, 'mary', 'Mary Insurance', $5, 'active'),
       ($3, 'mary_rev', 'Mary Reviewer', $5, 'active'),
       ($4, 'tech_rev', 'Tech Provider Reviewer', $5, 'active')`,
      [bobId, maryId, maryRevId, techId, userHash]
    )

    await db.query(
      `INSERT INTO cp_tenants (id, org_unit_id, name, isolation_mode, environments, quota, quota_limits, status, revision) VALUES
       ('insurance', 'org-ins', '保險系統部', 'dedicated_schema', ARRAY['DEV','UAT','PROD'],
        '{"maxConcurrentRuns":20}', '{"approvedMaxConcurrentRuns":30,"hardMaxConcurrentRuns":100}', 'active', 12),
       ('technology-services', 'org-tech', '技術服務處', 'dedicated_schema', ARRAY['DEV','UAT','PROD'],
        '{"maxConcurrentRuns":50}', '{"approvedMaxConcurrentRuns":60,"hardMaxConcurrentRuns":150}', 'active', 1)`
    )

    // Seed baseline revision v12 for insurance tenant so rollback v13 -> v12 works!
    await db.query(
      `INSERT INTO cp_config_revisions
        (id, resource_key, kind, resource_id, tenant_id, environment, revision, previous_revision,
         schema_version, spec_snapshot, diff_summary, reason, actor_id, actor_name, approvers, source, request_id)
       VALUES
        ($1, 'Tenant:_platform:_global:insurance', 'Tenant', 'insurance', NULL, NULL, 12, NULL,
         'agent-platform/v1alpha1',
         '{"apiVersion":"agent-platform/v1alpha1","kind":"Tenant","metadata":{"id":"insurance"},"spec":{"orgUnitId":"org-ins","name":"保險系統部","isolationMode":"dedicated_schema","environments":["DEV","UAT","PROD"],"quota":{"maxConcurrentRuns":20}}}'::jsonb,
         '{}'::jsonb, 'baseline', 'system', 'system', '[]'::jsonb, 'baseline', 'seed')`,
      [randomUUID()]
    )

    await db.query(
      `INSERT INTO cp_tenant_members (tenant_id, user_id) VALUES
       ('insurance', $1), ('technology-services', $1),
       ('insurance', $2), ('technology-services', $2),
       ('insurance', $3), ('insurance', $4), ('technology-services', $5)`,
      [aliceId, bobId, maryId, maryRevId, techId]
    )

    await db.query(
      `INSERT INTO cp_teams (id, name, slug, description, tenant_id, member_source) VALUES
       ($1, '保險組', 'ins', 'Insurance', 'insurance', 'local'),
       ($2, '技術組', 'tech', 'Tech', 'technology-services', 'local')`,
      [teamInsId, teamTechId]
    )

    await db.query(
      `INSERT INTO cp_team_members (team_id, user_id) VALUES
       ($1, $3), ($1, $4), ($2, $5)`,
      [teamInsId, teamTechId, maryId, maryRevId, techId]
    )

    await db.query(
      `INSERT INTO cp_runtimes (id, name, environment, team_id, tenant_id, endpoint_id, credential_mode, credential_id, enabled, health_status, runtime_scope) VALUES
       ($1, '保險系統部 UAT', 'UAT', $3, 'insurance', 'ep-uat', 'service_account', 'cred-1', TRUE, 'available', 'dedicated'),
       ($2, '技術服務處 UAT', 'UAT', $4, 'technology-services', 'ep-uat', 'service_account', 'cred-1', TRUE, 'available', 'shared')`,
      [rtInsUatId, rtTechUatId, teamInsId, teamTechId]
    )

    // Bob is independent Platform Admin #2
    await db.query(
      `INSERT INTO cp_role_bindings (id, subject_type, subject_id, team_id, tenant_id, environment, role) VALUES
       ($1, 'user', $2, NULL, NULL, NULL, 'platform_admin'),
       ($3, 'user', $4, $7, 'insurance', 'UAT', 'team_admin'),
       ($5, 'user', $6, $7, 'insurance', 'UAT', 'team_admin'),
       ($8, 'user', $9, $10, 'technology-services', 'UAT', 'team_admin')`,
      [randomUUID(), bobId, randomUUID(), maryId, randomUUID(), maryRevId, teamInsId, randomUUID(), techId, teamTechId]
    )

    await db.query(
      `INSERT INTO cp_shared_services
        (id, provider_tenant_id, environment, owner_team_id, service_category, runtime_id,
         component_kind, component_id, contract_version, input_schema_ref, output_schema_ref,
         data_classes, visibility, allowed_tenant_ids, isolation, status)
       VALUES
        ('regression-test-v1', 'technology-services', 'UAT', $1, 'testing', $2,
         'workflow', 'regression-test', 'v1', 'in-v1', 'out-v1',
         ARRAY['test-report'], 'listed', ARRAY['insurance'], 'consumer-tenant', 'active')`,
      [teamTechId, rtTechUatId]
    )
    await db.end()

    const runtimeOptions = {
      endpoints: [{ id: 'ep-uat', label: 'UAT', baseUrl: upBase, allowedEnvironments: ['DEV', 'UAT', 'PROD'] }],
      credentials: [{ id: 'cred-1', label: 'Cred 1', vaultKvPath: '__public__', allowedEnvironments: ['DEV', 'UAT', 'PROD'] }]
    }

    // Start Next.js in VERSIONED mode with ZERO Git env vars!
    uiProc = spawn(process.execPath, [join(process.cwd(), 'node_modules/next/dist/bin/next'), 'start', '-H', '127.0.0.1', '-p', String(UI_PORT)], {
      env: {
        ...process.env,
        NODE_ENV: 'production',
        CONTROL_PLANE_MODE: 'managed',
        CONTROL_PLANE_MULTI_TENANT: 'true',
        CONTROL_PLANE_CONFIG_MODE: 'versioned',
        CONTROL_PLANE_DATABASE_URL: dbUrl,
        CONTROL_PLANE_INSECURE_LOCAL_COOKIE: 'true',
        CONTROL_PLANE_RUNTIME_OPTIONS: JSON.stringify(runtimeOptions)
      },
      stdio: 'pipe'
    })
    await waitForHttp(`${UI_ORIGIN}/api/control-plane/v1/auth/me`)

    const alice = await loginAs('alice', DEMO_PASS)
    const bob = await loginAs('bob', DEMO_PASS)
    const mary = await loginAs('mary', DEMO_PASS)
    const maryRev = await loginAs('mary_rev', DEMO_PASS)
    const techRev = await loginAs('tech_rev', DEMO_PASS)

    // CFG-09 / CFG-16-A: Direct legacy write blocked with 409 config_managed_by_platform
    const blockedLegacy = await apiReq(alice, '/runtimes', {
      method: 'POST',
      body: { name: 'x', environment: 'UAT', teamId: teamInsId, endpointId: 'ep-uat', credentialMode: 'service_account', credentialId: 'cred-1' }
    })
    assert.equal(blockedLegacy.status, 409)
    assert.equal(blockedLegacy.json.code, 'config_managed_by_platform')
    for (const [path, method, body] of [
      ['/teams', 'POST', { name: 'No direct team' }],
      ['/role-bindings', 'PUT', {}],
      ['/users', 'POST', { username: 'identity_test', password: DEMO_PASS, role: 'viewer', teamId: teamInsId }]
    ]) {
      const blocked = await apiReq(alice, path, { method, body })
      assert.equal(blocked.status, 409, path + ' ' + blocked.json.code)
      assert.equal(blocked.json.code, 'config_managed_by_platform')
    }
    const identity = await apiReq(alice, '/users', {
      method: 'POST', body: { username: 'identity_test', password: DEMO_PASS }
    })
    assert.ok([200, 201].includes(identity.status), identity.json.code)
    report.checks.cfg09LegacyWriteBlocked = 'PASS'

    // FLOW 1 (CFG-11-A): Tenant v12 (20) -> 25 direct save -> 200 applied v13 (no Git, no review!)
    const p25 = await apiReq(alice, '/platform/config/plans', {
      method: 'POST',
      body: {
        changes: [{
          op: 'update', kind: 'Tenant', id: 'insurance', expectedRevision: 12,
          document: {
            apiVersion: 'agent-platform/v1alpha1', kind: 'Tenant', metadata: { id: 'insurance' },
            spec: { orgUnitId: 'org-ins', name: '保險系統部', isolationMode: 'dedicated_schema', environments: ['DEV', 'UAT', 'PROD'], quota: { maxConcurrentRuns: 25 } }
          }
        }]
      }
    })
    assert.equal(p25.status, 200)
    assert.equal(p25.json.decision, 'direct', `p25 unexpected: ${JSON.stringify(p25.json)}`)

    const saveKey = `save-25-${RUN_ID}`
    const s25 = await apiReq(alice, '/platform/config/changes', {
      method: 'POST',
      headers: { 'Idempotency-Key': saveKey },
      body: { planId: p25.json.planId, digest: p25.json.digest, intent: 'save', reason: '核定內調整 20 -> 25' }
    })
    assert.equal(s25.status, 200)
    assert.equal(s25.json.status, 'applied')
    assert.equal(s25.json.results[0].previousRevision, 12)
    assert.equal(s25.json.results[0].revision, 13)

    // Idempotent retry of same save returns original result (not 412!)
    const s25Retry = await apiReq(alice, '/platform/config/changes', {
      method: 'POST',
      headers: { 'Idempotency-Key': saveKey },
      body: { planId: p25.json.planId, digest: p25.json.digest, intent: 'save', reason: '核定內調整 20 -> 25' }
    })
    assert.equal(s25Retry.status, 200)
    assert.equal(s25Retry.json.deduplicated, true)
    report.checks.cfg11DirectSaveV12ToV13 = 'PASS'

    // FLOW 2 (CFG-12-A): Tenant v13 (25) -> 40 review -> 202 in_review (active stays 25!) -> self-approve 403 -> Bob approves -> 200 applied v14!
    const p40 = await apiReq(alice, '/platform/config/plans', {
      method: 'POST',
      body: {
        changes: [{
          op: 'update', kind: 'Tenant', id: 'insurance', expectedRevision: 13,
          document: {
            apiVersion: 'agent-platform/v1alpha1', kind: 'Tenant', metadata: { id: 'insurance' },
            spec: { orgUnitId: 'org-ins', name: '保險系統部', isolationMode: 'dedicated_schema', environments: ['DEV', 'UAT', 'PROD'], quota: { maxConcurrentRuns: 40 } }
          }
        }]
      }
    })
    assert.equal(p40.status, 200)
    assert.equal(p40.json.decision, 'review')

    // Trying to save a review-required plan directly must fail with 409 review_required!
    const badSave = await apiReq(alice, '/platform/config/changes', {
      method: 'POST',
      headers: { 'Idempotency-Key': `bad-save-${RUN_ID}` },
      body: { planId: p40.json.planId, digest: p40.json.digest, intent: 'save', reason: 'try bypass' }
    })
    assert.equal(badSave.status, 409)
    assert.equal(badSave.json.code, 'review_required')

    const sub40 = await apiReq(alice, '/platform/config/changes', {
      method: 'POST',
      headers: { 'Idempotency-Key': `sub-40-${RUN_ID}` },
      body: { planId: p40.json.planId, digest: p40.json.digest, intent: 'submit', reason: '超額申請 40' }
    })
    assert.equal(sub40.status, 202)
    assert.equal(sub40.json.status, 'in_review')

    // Self-approve rejected (403)
    const selfApp = await apiReq(alice, `/platform/config/changes/${sub40.json.changeId}/decisions`, {
      method: 'POST',
      headers: { 'Idempotency-Key': `self-${RUN_ID}` },
      body: { decision: 'approve', expectedChangeRevision: 1, reason: 'self' }
    })
    assert.equal(selfApp.status, 403)
    assert.equal(selfApp.json.code, 'self_approval_forbidden')

    // Bob (independent Platform Admin #2) sees it in ?reviewable=true and approves -> applied v14!
    const bobQueue = await apiReq(bob, '/platform/config/changes?reviewable=true')
    assert.equal(bobQueue.status, 200)
    assert.ok(bobQueue.json.items.some((i) => i.changeId === sub40.json.changeId))

    const bobApp = await apiReq(bob, `/platform/config/changes/${sub40.json.changeId}/decisions`, {
      method: 'POST',
      headers: { 'Idempotency-Key': `bob-app-${RUN_ID}` },
      body: { decision: 'approve', expectedChangeRevision: 1, reason: 'Approved by independent admin' }
    })
    assert.equal(bobApp.status, 200)
    assert.equal(bobApp.json.status, 'applied')
    assert.equal(bobApp.json.results[0].revision, 14)
    report.checks.cfg12ReviewAndApplyV14 = 'PASS'

    // FLOW 3 (CFG-11-D): Rollback v14 (40) -> v12 (20) using sourceRevision: 12 -> creates v15 preserving v14!
    const pRollback = await apiReq(alice, '/platform/config/plans', {
      method: 'POST',
      body: {
        changes: [{ op: 'update', kind: 'Tenant', id: 'insurance', expectedRevision: 14, sourceRevision: 12, reason: '回復至 v12' }]
      }
    })
    assert.equal(pRollback.status, 200)
    assert.equal(pRollback.json.decision, 'direct') // 20 <= approved 30 -> direct save rollback!
    const sRollback = await apiReq(alice, '/platform/config/changes', {
      method: 'POST',
      headers: { 'Idempotency-Key': `rb-${RUN_ID}` },
      body: { planId: pRollback.json.planId, digest: pRollback.json.digest, intent: 'save', reason: '回復至 v12' }
    })
    assert.equal(sRollback.status, 200)
    assert.equal(sRollback.json.status, 'applied')
    assert.equal(sRollback.json.results[0].revision, 15)
    report.checks.cfg11RollbackCreatesV15 = 'PASS'

    // FLOW 4 (CFG-13-A): Cross-tenant ServiceSubscription dual-party in-platform review!
    const pSub = await apiReq(mary, '/tenants/insurance/config/plans', {
      method: 'POST',
      tenantId: 'insurance',
      body: {
        environment: 'UAT',
        changes: [{
          op: 'create', kind: 'ServiceSubscription', id: 'sub-reg', tenantId: 'insurance', environment: 'UAT',
          document: {
            apiVersion: 'agent-platform/v1alpha1', kind: 'ServiceSubscription',
            metadata: { id: 'sub-reg', tenantId: 'insurance', environment: 'UAT' },
            spec: {
              providerTenantId: 'technology-services', publicationId: 'regression-test-v1', contractVersion: 'v1',
              consumerRuntimeId: rtInsUatId, workflowId: 'software-delivery', stepId: 'regression',
              actions: ['invoke'], maxConcurrentRuns: 5, timeoutSeconds: 30, expiresAt: '2027-12-31T00:00:00Z'
            }
          }
        }]
      }
    })
    assert.equal(pSub.status, 200)
    assert.equal(pSub.json.decision, 'review')
    const subReq = await apiReq(mary, '/tenants/insurance/config/changes', {
      method: 'POST',
      tenantId: 'insurance',
      headers: { 'Idempotency-Key': `ins-sub-${RUN_ID}` },
      body: { planId: pSub.json.planId, digest: pSub.json.digest, intent: 'submit', reason: '保險申請 Regression Test' }
    })
    assert.equal(subReq.status, 202)

    // Vote 1: Consumer reviewer approves -> STILL in_review!
    const v1 = await apiReq(maryRev, `/tenants/insurance/config/changes/${subReq.json.changeId}/decisions`, {
      method: 'POST',
      tenantId: 'insurance',
      headers: { 'Idempotency-Key': `v1-${RUN_ID}` },
      body: { decision: 'approve', expectedChangeRevision: 1, reason: 'Consumer OK' }
    })
    assert.equal(v1.status, 200)
    assert.equal(v1.json.status, 'in_review')
    assert.equal(v1.json.missingApprovals.length, 1)

    // Vote 2: Provider reviewer approves -> APPLIED!
    const v2 = await apiReq(techRev, `/tenants/technology-services/config/changes/${subReq.json.changeId}/decisions`, {
      method: 'POST',
      tenantId: 'technology-services',
      headers: { 'Idempotency-Key': `v2-${RUN_ID}` },
      body: { decision: 'approve', expectedChangeRevision: 2, reason: 'Provider OK' }
    })
    assert.equal(v2.status, 200)
    assert.equal(v2.json.status, 'applied')

    // Verify subscription is now active for insurance!
    const insCap = await apiReq(mary, '/tenants/insurance/capabilities?q=regression-test-v1', { tenantId: 'insurance' })
    assert.equal(insCap.json.items[0].subscriptionStatus, 'active')
    report.checks.cfg13DualPartyInPlatformApproval = 'PASS'

    const preflight = await apiReq(mary, '/tenants/insurance/workflows/software-delivery/preflight', {
      method: 'POST', tenantId: 'insurance', body: {
        consumerRuntimeId: rtInsUatId, environment: 'UAT',
        requiredSteps: [{ stepId: 'regression', mode: 'remote', requiredPublicationId: 'regression-test-v1', requiredContractVersion: 'v1' }]
      }
    })
    assert.equal(preflight.status, 200)
    assert.equal(preflight.json.steps[0].reasonCode, 'allowed')
    assert.equal(preflight.json.canStart, false)
    assert.ok(preflight.json.steps.some(step => step.reasonCode === 'workflow_definition_unverified'))
    report.checks.cfg13VersionedPreflightSubscription = 'PASS'

    // Exercise the real form and approval UI with two admins and no tenant memberships.
    if (process.env.TEST_TENANT_UI === '1') {
      const { chromium } = await import('playwright-core')
      const browser = await chromium.launch({ channel: 'chrome' })
      const check = new pg.Client({ connectionString: dbUrl })
      try {
        await check.connect()
        await check.query('DELETE FROM cp_tenant_members WHERE user_id IN ($1,$2)', [aliceId, bobId])
        const unexpected = []
        async function adminPage(username) {
          const page = await browser.newPage({ baseURL: UI_ORIGIN })
          page.setDefaultTimeout(10000)
          page.on('pageerror', err => unexpected.push(err.message))
          page.on('request', req => {
            if (req.url().includes('/api/control-plane/v1/tenants/')) unexpected.push(req.url())
          })
          const login = await page.request.post('/api/control-plane/v1/auth/login', {
            headers: { Origin: UI_ORIGIN }, data: { username, password: DEMO_PASS }
          })
          assert.equal(login.status(), 200)
          await page.goto('/?view=control&control_tab=tenants-services')
          return page
        }
        const author = await adminPage('alice')
        await author.getByRole('button', { name: /Add tenant/ }).click()
        await author.getByPlaceholder('risk-unit').fill(' risk-unit ')
        await author.getByLabel(/Display name/).fill('風控部')
        await author.getByPlaceholder('org-risk').fill('org-risk')
        await author.getByPlaceholder(/Describe the purpose/).fill('建立風控租戶')
        const planResponse = author.waitForResponse(r => r.url().endsWith('/platform/config/plans'))
        await author.getByRole('button', { name: /Preview changes/ }).click()
        const plan = await (await planResponse).json()
        assert.equal(plan.decision, 'review', JSON.stringify(plan.blockingReasons))
        const submitted = author.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/platform/config/changes'))
        await author.getByRole('button', { name: 'Submit for review' }).click()
        const change = await (await submitted).json()
        assert.equal(change.status, 'in_review')
        const ownDecision = await apiReq(alice, `/platform/config/changes/${change.changeId}/decisions`, {
          method: 'POST', headers: { 'Idempotency-Key': `tenant-self-${RUN_ID}` },
          body: { decision: 'approve', expectedChangeRevision: 1, reason: 'self' }
        })
        assert.equal(ownDecision.status, 403)
        assert.equal(ownDecision.json.code, 'self_approval_forbidden')
        const readTenant = () => check.query("SELECT name, status, revision FROM cp_tenants WHERE id = 'risk-unit'")
        assert.equal((await readTenant()).rowCount, 0)
        const reviewer = await adminPage('bob')
        await reviewer.getByRole('tab', { name: /Change Center/ }).click()
        const approved = reviewer.waitForResponse(r => r.url().endsWith('/' + change.changeId + '/decisions'))
        await reviewer.getByRole('button', { name: 'Approve', exact: true }).click()
        assert.equal((await (await approved).json()).status, 'applied')
        assert.deepEqual((await readTenant()).rows, [{ name: '風控部', status: 'active', revision: 1 }])
        assert.equal((await check.query("SELECT 1 FROM cp_tenant_members WHERE tenant_id = 'risk-unit'")).rowCount, 0)
        assert.deepEqual(unexpected, [])
        report.checks.cfg09aTenantUI = 'PASS'
      } finally {
        await browser.close()
        await check.end()
      }
    }

    console.log(JSON.stringify({ ok: true, ...report }, null, 2))
  } finally {
    if (uiProc) uiProc.kill('SIGTERM')
    upstream.close()
    try { docker(['rm', '-f', PG_NAME]) } catch {}
  }
}

main().catch((err) => {
  console.error('CFG-16 LIVE E2E FAILED:', err)
  process.exit(1)
})
