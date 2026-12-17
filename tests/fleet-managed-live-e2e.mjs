import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'

const RUN_ID = randomBytes(4).toString('hex')
const PG_NAME = `flt-e2e-pg-${RUN_ID}`
const PG_PORT = 15540 + (parseInt(RUN_ID.slice(0, 2), 16) % 200)
const UI_PORT = 3260 + (parseInt(RUN_ID.slice(2, 4), 16) % 100)
const UI_ORIGIN = `http://127.0.0.1:${UI_PORT}`
const ADMIN_PASS = `FltAdmin_${RUN_ID}_#99`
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

async function main() {
  // Start local contract upstream AgentOS (simulating 3.2.1 with Queue 503, 3.2.1 with Queue 200, and 401 unauthorized)
  const upstream = createServer((req, res) => {
    const url = req.url || '/'
    const send = (code, body) => {
      res.writeHead(code, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (url.startsWith('/ok-q')) {
      const s = url.slice('/ok-q'.length)
      if (s === '/health') return send(200, { status: 'ok' })
      if (s === '/info') return send(200, { agno_version: '3.2.1', os_id: 'live-q' })
      if (s === '/config') return send(200, { agents: [], teams: [], workflows: [] })
      if (s.startsWith('/approvals')) return send(200, { meta: { total_count: 2 }, data: [] })
      if (s === '/queue/stats') return send(200, { counts: { queued: 4 }, oldest_queued_age_seconds: 30 })
    }
    if (url.startsWith('/ok-noq')) {
      const s = url.slice('/ok-noq'.length)
      if (s === '/health') return send(200, { status: 'ok' })
      if (s === '/info') return send(200, { agno_version: '3.2.1', os_id: 'live-noq' })
      if (s === '/config') return send(200, { agents: [], teams: [], workflows: [] })
      if (s.startsWith('/approvals')) return send(200, { meta: { total_count: 1 }, data: [] })
      if (s === '/queue/stats') {
        return send(503, { detail: 'Queue not available: pass a queue=QueueConfig(durable=True) to AgentOS' })
      }
    }
    if (url.startsWith('/unauth')) {
      const s = url.slice('/unauth'.length)
      if (s === '/health') return send(200, { status: 'ok' })
      if (s === '/info') return send(200, { agno_version: '3.2.1', os_id: 'live-unauth' })
      if (s === '/config') return send(401, { detail: 'Invalid token' })
    }
    return send(404, { detail: 'not found' })
  })
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r))
  const upBase = `http://127.0.0.1:${upstream.address().port}`

  let uiProc = null
  try {
    // 1. Start real PostgreSQL 16 container
    docker([
      'run', '-d', '--name', PG_NAME,
      '-e', `POSTGRES_PASSWORD=${PG_PASS}`,
      '-e', 'POSTGRES_DB=agent_control_plane',
      '-p', `127.0.0.1:${PG_PORT}:5432`,
      'pgvector/pgvector:pg16'
    ])

    const dbUrl = `postgresql://postgres:${PG_PASS}@127.0.0.1:${PG_PORT}/agent_control_plane`

    // Wait for real TCP Postgres readiness (post-initdb restart)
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

    // 2. Run versioned migrations + bootstrap admin
    execFileSync(process.execPath, [join(process.cwd(), 'scripts/cp-migrate.mjs')], {
      env: { ...process.env, CONTROL_PLANE_MIGRATION_URL: dbUrl, CONTROL_PLANE_APP_ROLE: 'postgres' },
      stdio: 'pipe'
    })
    execFileSync(
      process.execPath,
      [join(process.cwd(), 'scripts/cp-bootstrap-admin.mjs'), '--username', 'admin', '--display-name', 'Fleet Admin'],
      {
        env: {
          ...process.env,
          CONTROL_PLANE_DATABASE_URL: dbUrl,
          BOOTSTRAP_ADMIN_PASSWORD: ADMIN_PASS
        },
        stdio: 'pipe'
      }
    )

    // 3. Start real Next.js Managed server
    const runtimeOptions = {
      endpoints: [
        { id: 'ep-q', label: 'Live Queue', baseUrl: `${upBase}/ok-q`, allowedEnvironments: ['PROD', 'UAT', 'DEV'], allowedTeams: null },
        { id: 'ep-noq', label: 'Live NoQueue', baseUrl: `${upBase}/ok-noq`, allowedEnvironments: ['PROD', 'UAT', 'DEV'], allowedTeams: null },
        { id: 'ep-unauth', label: 'Live Unauth', baseUrl: `${upBase}/unauth`, allowedEnvironments: ['PROD', 'UAT', 'DEV'], allowedTeams: null }
      ],
      credentials: [
        { id: 'cred-ok', label: 'Live Cred', vaultKvPath: 'secret/data/ok', allowedEnvironments: ['PROD', 'UAT', 'DEV'], allowedTeams: null }
      ]
    }
    const nextBin = join(process.cwd(), 'node_modules/next/dist/bin/next')
    uiProc = spawn(process.execPath, [nextBin, 'start', '-H', '127.0.0.1', '-p', String(UI_PORT)], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        CONTROL_PLANE_MODE: 'managed',
        CONTROL_PLANE_DATABASE_URL: dbUrl,
        CONTROL_PLANE_RUNTIME_OPTIONS: JSON.stringify(runtimeOptions),
        CONTROL_PLANE_TEST_CREDENTIALS: JSON.stringify({ 'cred-ok': 'live-tok' }),
        CONTROL_PLANE_FLEET_CONCURRENCY: '6'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    await waitForHttp(`${UI_ORIGIN}/api/control-plane/v1/auth/me`)

    // 4. Login via real Argon2id + HttpOnly Cookie + CSRF
    let cookies = ''
    let csrf = ''
    async function api(path, method = 'GET', body = undefined) {
      const headers = { Cookie: cookies }
      if (body !== undefined) headers['Content-Type'] = 'application/json'
      if (method !== 'GET' && csrf) headers['X-CSRF-Token'] = csrf
      const res = await fetch(`${UI_ORIGIN}/api/control-plane/v1${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined
      })
      const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : []
      if (setCookies.length) {
        const jar = Object.fromEntries(cookies.split('; ').filter(Boolean).map((s) => s.split('=')))
        for (const sc of setCookies) {
          const [pair] = sc.split(';')
          const idx = pair.indexOf('=')
          if (idx > 0) jar[pair.slice(0, idx)] = pair.slice(idx + 1)
        }
        cookies = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ')
        if (jar.cp_csrf) csrf = jar.cp_csrf
      }
      const data = await res.json().catch(() => null)
      return { status: res.status, data }
    }

    const login = await api('/auth/login', 'POST', { username: 'admin', password: ADMIN_PASS })
    assert.equal(login.status, 200, 'Managed login must succeed')

    // Create team & register 26 runtimes (testing batch authz + pagination + fleet aggregation)
    const teamRes = await api('/teams', 'POST', { name: 'Engineering', slug: 'engineering', description: 'Eng' })
    assert.equal(teamRes.status, 201)
    const teamId = teamRes.data.id

    const envs = ['PROD', 'UAT', 'DEV']
    const eps = ['ep-q', 'ep-noq', 'ep-unauth']
    for (let i = 0; i < 26; i++) {
      const createRes = await api('/runtimes', 'POST', {
        name: `Live-RT-${String(i + 1).padStart(2, '0')} ${envs[i % 3]}`,
        environment: envs[i % 3],
        teamId,
        endpointId: eps[i % 3],
        credentialMode: 'service_account',
        credentialId: i === 25 ? null : 'cred-ok',
        enabled: i !== 24
      })
      assert.equal(createRes.status, 201, `Create runtime ${i + 1} failed: ${JSON.stringify(createRes.data)}`)
    }

    // 5. Verify FLT-01: GET /runtimes pagination + summary invariant
    const p1 = await api('/runtimes?page=1&pageSize=10&sort=fault_first')
    assert.equal(p1.status, 200)
    assert.equal(p1.data.items.length, 10)
    assert.equal(p1.data.pagination.totalItems, 26)
    assert.equal(p1.data.pagination.totalPages, 3)
    const s = p1.data.summary
    assert.equal(s.visible, 26)
    assert.equal(s.disabled, 1)
    assert.equal(s.visible, s.available + s.needsCheck + s.disabled)

    // 6. Verify FLT-02: GET /fleet/summary real live aggregation + 401 isolation + Queue 503 not_configured
    const fleet1 = await api('/fleet/summary')
    assert.equal(fleet1.status, 200)
    assert.equal(fleet1.data.totals.authorizedEnabled, 25)
    assert.equal(fleet1.data.totals.healthy, 16) // 8 ok-q (i=24 disabled) + 8 ok-noq (i=25 missing cred)
    assert.equal(fleet1.data.totals.attention, 9) // 8 unauth + 1 missing cred
    assert.ok(fleet1.data.totals.pendingApprovals.count > 0)
    assert.ok(fleet1.data.totals.queuedJobs.notConfiguredRuntimes > 0)
    assert.ok(fleet1.data.items.some((x) => x.health === 'unauthorized' && x.reasonCode === 'upstream_unauthorized'))
    assert.ok(fleet1.data.items.some((x) => x.health === 'missing_credential'))

    // Confirm platform session is STILL valid after upstream 401s!
    const meStillOk = await api('/auth/me')
    assert.equal(meStillOk.status, 200, 'Upstream 401 must NEVER invalidate platform session')

    // 7. Verify POST /fleet/refresh succeeds once, then 429 throttle on immediate repeat
    const ref1 = await api('/fleet/refresh', 'POST', {})
    assert.equal(ref1.status, 200)
    const ref2 = await api('/fleet/refresh', 'POST', {})
    assert.equal(ref2.status, 429, 'Immediate second /fleet/refresh must be throttled with 429')

    console.log(JSON.stringify({
      ok: true,
      runId: RUN_ID,
      pagination: p1.data.pagination,
      summary: p1.data.summary,
      fleetTotals: fleet1.data.totals,
      refreshThrottleStatus: ref2.status
    }, null, 2))
  } finally {
    if (uiProc && !uiProc.killed) uiProc.kill()
    upstream.close()
    try { docker(['rm', '-f', PG_NAME]) } catch {}
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
