import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const requireFromHere = createRequire(import.meta.url)
const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src')

function loadModules() {
  const cache = new Map()
  function loadFile(absPath) {
    if (cache.has(absPath)) return cache.get(absPath)
    const source = readFileSync(absPath, 'utf8')
    const js = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022
      }
    }).outputText
    const exportsObj = {}
    cache.set(absPath, exportsObj)
    const dir = dirname(absPath)
    Function('require', 'exports', js)((spec) => {
      if (spec.startsWith('./') || spec.startsWith('../')) {
        return loadFile(resolve(dir, spec.endsWith('.ts') ? spec : spec + '.ts'))
      }
      if (spec.startsWith('@/')) {
        const target = resolve(srcRoot, spec.slice(2))
        return loadFile(target.endsWith('.ts') ? target : target + '.ts')
      }
      return requireFromHere(spec)
    }, exportsObj)
    return exportsObj
  }
  return {
    db: loadFile(resolve(srcRoot, 'lib/server/controlPlane/db.ts')),
    rbac: loadFile(resolve(srcRoot, 'lib/server/controlPlane/rbac.ts')),
    fleet: loadFile(resolve(srcRoot, 'lib/server/controlPlane/fleet.ts')),
    prefs: loadFile(resolve(srcRoot, 'control/fleetPrefs.ts'))
  }
}

const { db, rbac, fleet, prefs } = loadModules()
const { computeRuntimePermissionsBatch } = rbac
const {
  getFleetSummary,
  invalidateFleetCache,
  checkFleetRefreshThrottle,
  recordFleetRefresh,
  resetFleetCachesForTests
} = fleet
const {
  togglePinnedId,
  recordRecentId,
  sortFleetItems,
  isFaultHealth,
  MAX_PINNED,
  MAX_RECENT
} = prefs

test('FLT-01: computeRuntimePermissionsBatch handles 200 runtimes cleanly with exact role isolation', () => {
  const adminPrincipal = {
    id: 'u-admin',
    username: 'admin',
    displayName: 'Admin',
    status: 'active',
    issuer: 'local',
    subject: null,
    teamIds: ['t-eng', 't-fin'],
    sessionId: 's-1',
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    csrfTokenHash: 'hash'
  }
  const devPrincipal = {
    ...adminPrincipal,
    id: 'u-dev',
    username: 'dev',
    teamIds: ['t-eng']
  }

  const bindings = [
    {
      id: 'b-admin',
      subjectType: 'user',
      subjectId: 'u-admin',
      teamId: null,
      environment: null,
      runtimeId: null,
      role: 'platform_admin',
      sensitiveActions: [],
      revision: 1
    },
    {
      id: 'b-dev',
      subjectType: 'user',
      subjectId: 'u-dev',
      teamId: 't-eng',
      environment: null,
      runtimeId: null,
      role: 'developer',
      sensitiveActions: ['trace.read'],
      revision: 1
    }
  ]

  const envs = ['DEV', 'UAT', 'PROD']
  const teams = ['t-eng', 't-fin', 't-ops', 't-data']
  const runtimes = Array.from({ length: 200 }, (_, i) => ({
    id: `rt-${i + 1}`,
    teamId: teams[i % teams.length],
    environment: envs[i % envs.length]
  }))

  const adminMap = computeRuntimePermissionsBatch(adminPrincipal, bindings, runtimes)
  assert.equal(adminMap.size, 200)
  for (const rt of runtimes) {
    const p = adminMap.get(rt.id)
    assert.ok(p)
    assert.deepEqual(p.effectiveRoles, ['platform_admin'])
    assert.ok(p.allowedActions.includes('runtime.read'))
    assert.ok(!p.allowedActions.includes('runtime.run'))
  }

  const devMap = computeRuntimePermissionsBatch(devPrincipal, bindings, runtimes)
  assert.equal(devMap.size, 200)
  let devVisible = 0
  for (const rt of runtimes) {
    const p = devMap.get(rt.id)
    assert.ok(p)
    if (rt.teamId === 't-eng') {
      devVisible++
      assert.deepEqual(p.effectiveRoles, ['developer'])
      assert.ok(p.allowedActions.includes('runtime.run'))
    } else {
      assert.equal(p.effectiveRoles.length, 0)
    }
  }
  assert.equal(devVisible, 50)
})

test('FLT-07: fleetPrefs enforces max pinned (5), max recent (3), and fault-first sorting', () => {
  let pinned = []
  for (let i = 1; i <= MAX_PINNED; i++) {
    const res = togglePinnedId(pinned, `rt-${i}`)
    assert.equal(res.limitReached, false)
    assert.equal(res.pinned, true)
    pinned = res.pinnedIds
  }
  assert.equal(pinned.length, MAX_PINNED)

  const over = togglePinnedId(pinned, 'rt-6')
  assert.equal(over.limitReached, true)
  assert.equal(over.pinnedIds.length, MAX_PINNED)

  let recent = []
  for (let i = 1; i <= 5; i++) {
    recent = recordRecentId(recent, `rt-${i}`)
  }
  assert.equal(recent.length, MAX_RECENT)
  assert.deepEqual(recent, ['rt-5', 'rt-4', 'rt-3'])

  const sorted = sortFleetItems(
    [
      { name: 'Z-Avail-DEV', environment: 'DEV', health: 'available', checkedAt: null },
      { name: 'A-Disabled-PROD', environment: 'PROD', health: 'disabled', checkedAt: null },
      { name: 'B-Avail-PROD', environment: 'PROD', health: 'available', checkedAt: null },
      { name: 'C-Unchecked-UAT', environment: 'UAT', health: 'unchecked', checkedAt: null },
      { name: 'D-Offline-DEV', environment: 'DEV', health: 'offline', checkedAt: null },
      { name: 'E-Error-PROD', environment: 'PROD', health: 'error', checkedAt: null }
    ],
    'fault_first'
  )
  assert.deepEqual(
    sorted.map((x) => x.name),
    [
      'D-Offline-DEV',
      'E-Error-PROD',
      'C-Unchecked-UAT',
      'B-Avail-PROD',
      'Z-Avail-DEV',
      'A-Disabled-PROD'
    ]
  )
  assert.equal(isFaultHealth('offline'), true)
  assert.equal(isFaultHealth('available'), false)
})

test('FLT-02: getFleetSummary enforces concurrency cap, 401 isolation, Queue 503 suppression, and cache invalidation', async () => {
  resetFleetCachesForTests()

  let queueStatsHits = 0
  let inFlight = 0
  let maxInFlight = 0

  const server = http.createServer((req, res) => {
    inFlight++
    maxInFlight = Math.max(maxInFlight, inFlight)
    const finish = (code, body) => {
      inFlight--
      res.writeHead(code, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }

    const url = req.url || '/'
    if (url.startsWith('/ok-noqueue')) {
      const sub = url.slice('/ok-noqueue'.length)
      if (sub === '/health') return setTimeout(() => finish(200, { status: 'ok' }), 20)
      if (sub === '/info') return finish(200, { agno_version: '3.2.1', os_id: 'os-1' })
      if (sub === '/config') return finish(200, { agents: [], teams: [], workflows: [] })
      if (sub.startsWith('/approvals')) return finish(200, { meta: { total_count: 3 }, data: [] })
      if (sub === '/queue/stats') {
        queueStatsHits++
        return finish(503, {
          detail: 'Queue not available: pass a queue=QueueConfig(durable=True) to AgentOS'
        })
      }
    }
    if (url.startsWith('/ok-queue')) {
      const sub = url.slice('/ok-queue'.length)
      if (sub === '/health') return setTimeout(() => finish(200, { status: 'ok' }), 20)
      if (sub === '/info') return finish(200, { agno_version: '3.2.1', os_id: 'os-2' })
      if (sub === '/config') return finish(200, { agents: [], teams: [], workflows: [] })
      if (sub.startsWith('/approvals')) return finish(200, { meta: { total_count: 2 }, data: [] })
      if (sub === '/queue/stats') return finish(200, { counts: { queued: 7 }, oldest_queued_age_seconds: 42 })
    }
    if (url.startsWith('/unauth')) {
      const sub = url.slice('/unauth'.length)
      if (sub === '/health') return finish(200, { status: 'ok' })
      if (sub === '/info') return finish(200, { agno_version: '3.2.1', os_id: 'os-3' })
      if (sub === '/config') return finish(401, { detail: 'Invalid token' })
    }
    return finish(404, { detail: 'not found' })
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const base = `http://127.0.0.1:${port}`

  const prevOptions = process.env.CONTROL_PLANE_RUNTIME_OPTIONS
  const prevCreds = process.env.CONTROL_PLANE_TEST_CREDENTIALS
  const prevConc = process.env.CONTROL_PLANE_FLEET_CONCURRENCY

  process.env.CONTROL_PLANE_FLEET_CONCURRENCY = '2'
  process.env.CONTROL_PLANE_RUNTIME_OPTIONS = JSON.stringify({
    endpoints: [
      { id: 'ep-1', label: 'OK NoQueue', baseUrl: `${base}/ok-noqueue`, allowedEnvironments: ['PROD'], allowedTeams: null },
      { id: 'ep-2', label: 'OK Queue', baseUrl: `${base}/ok-queue`, allowedEnvironments: ['UAT'], allowedTeams: null },
      { id: 'ep-3', label: 'Unauth', baseUrl: `${base}/unauth`, allowedEnvironments: ['DEV'], allowedTeams: null }
    ],
    credentials: [
      { id: 'cred-1', label: 'Cred 1', vaultKvPath: 'secret/data/c1', allowedEnvironments: ['PROD', 'UAT', 'DEV'], allowedTeams: null }
    ]
  })
  process.env.CONTROL_PLANE_TEST_CREDENTIALS = JSON.stringify({ 'cred-1': 'tok-test' })

  const principal = {
    id: 'u-1',
    username: 'alice',
    displayName: 'Alice',
    status: 'active',
    issuer: 'local',
    subject: null,
    teamIds: ['t-eng'],
    sessionId: 's-1',
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    csrfTokenHash: 'h'
  }

  const runtimes = [
    {
      id: 'rt-1', name: 'Prod NoQueue', environment: 'PROD', team_id: 't-eng', team_name: 'Engineering',
      endpoint_id: 'ep-1', credential_mode: 'service_account', credential_id: 'cred-1', team_credentials: {},
      enabled: true, health_status: 'unchecked', version: null, capabilities: {}, last_checked_at: null, last_check_report: null, revision: 1
    },
    {
      id: 'rt-2', name: 'UAT Queue', environment: 'UAT', team_id: 't-eng', team_name: 'Engineering',
      endpoint_id: 'ep-2', credential_mode: 'service_account', credential_id: 'cred-1', team_credentials: {},
      enabled: true, health_status: 'unchecked', version: null, capabilities: {}, last_checked_at: null, last_check_report: null, revision: 1
    },
    {
      id: 'rt-3', name: 'DEV Unauth', environment: 'DEV', team_id: 't-eng', team_name: 'Engineering',
      endpoint_id: 'ep-3', credential_mode: 'service_account', credential_id: 'cred-1', team_credentials: {},
      enabled: true, health_status: 'unchecked', version: null, capabilities: {}, last_checked_at: null, last_check_report: null, revision: 1
    },
    {
      id: 'rt-4', name: 'DEV MissingCred', environment: 'DEV', team_id: 't-eng', team_name: 'Engineering',
      endpoint_id: 'ep-3', credential_mode: 'service_account', credential_id: null, team_credentials: {},
      enabled: true, health_status: 'unchecked', version: null, capabilities: {}, last_checked_at: null, last_check_report: null, revision: 1
    }
  ]

  const permsById = new Map(
    runtimes.map((r) => [
      r.id,
      {
        effectiveRoles: ['operator'],
        allowedActions: ['runtime.read', 'runtime.test', 'runtime.queue.manage'],
        conflict: false,
        restrictionReasons: {}
      }
    ])
  )

  const stubAuthz = {
    kind: 'postgres',
    isLocalManaged: () => true,
    authorize: async () => ({ allow: true, reasonCode: 'ok', effectiveRoles: ['operator'], grantedSensitive: [] }),
    getUserSummary: async () => ({ isPlatformAdmin: false, managedTeamIds: [], allowedNav: ['fleet'] }),
    getRuntimePermissions: async (_p, rt) => permsById.get(rt.id),
    getRuntimePermissionsBatch: async () => permsById
  }

  const origQuery = db.cpDb.query
  db.cpDb.query = async () => ({ rows: runtimes })

  try {
    const first = await getFleetSummary({
      principal,
      authz: stubAuthz
    })
    assert.ok(maxInFlight <= 2, `Expected maxInFlight <= 2, got ${maxInFlight}`)
    assert.equal(first.totals.authorizedEnabled, 4)
    assert.equal(first.totals.healthy, 2)
    assert.equal(first.totals.attention, 2)
    assert.equal(first.totals.pendingApprovals.count, 5)
    assert.equal(first.totals.pendingApprovals.reportedRuntimes, 2)
    assert.equal(first.totals.queuedJobs.count, 7)
    assert.equal(first.totals.queuedJobs.reportedRuntimes, 1)
    assert.equal(first.totals.queuedJobs.notConfiguredRuntimes, 1)

    const unauthItem = first.items.find((x) => x.runtimeId === 'rt-3')
    assert.equal(unauthItem?.health, 'unauthorized')
    assert.equal(unauthItem?.reasonCode, 'upstream_unauthorized')

    const missItem = first.items.find((x) => x.runtimeId === 'rt-4')
    assert.equal(missItem?.health, 'missing_credential')
    assert.equal(missItem?.ops.approvals.status, 'skipped')

    assert.equal(queueStatsHits, 1)

    // Second call within TTL hits cache -> zero additional /queue/stats requests
    const cached = await getFleetSummary({
      principal,
      authz: stubAuthz,
      runtimeIds: ['rt-1']
    })
    assert.equal(cached.items[0].ops.queue.status, 'not_configured')
    assert.equal(cached.items[0].stale, false)
    assert.equal(queueStatsHits, 1, 'Cached fleet summary must not re-probe /queue/stats')

    // Explicit invalidation (e.g. after runtime test/edit) allows recovery re-probe
    invalidateFleetCache('rt-1')
    const afterInvalidate = await getFleetSummary({
      principal,
      authz: stubAuthz,
      runtimeIds: ['rt-1'],
      forceRefresh: true
    })
    assert.equal(afterInvalidate.items[0].ops.queue.status, 'not_configured')
    assert.equal(queueStatsHits, 2, 'Explicit cache invalidation allows /queue/stats re-probe')

    // Throttle check
    assert.equal(checkFleetRefreshThrottle('u-1').allowed, true)
    recordFleetRefresh('u-1')
    const throttled = checkFleetRefreshThrottle('u-1')
    assert.equal(throttled.allowed, false)
    assert.ok(throttled.retryAfterSec >= 1)
  } finally {
    db.cpDb.query = origQuery
    server.close()
    if (prevOptions === undefined) delete process.env.CONTROL_PLANE_RUNTIME_OPTIONS
    else process.env.CONTROL_PLANE_RUNTIME_OPTIONS = prevOptions
    if (prevCreds === undefined) delete process.env.CONTROL_PLANE_TEST_CREDENTIALS
    else process.env.CONTROL_PLANE_TEST_CREDENTIALS = prevCreds
    if (prevConc === undefined) delete process.env.CONTROL_PLANE_FLEET_CONCURRENCY
    else process.env.CONTROL_PLANE_FLEET_CONCURRENCY = prevConc
    resetFleetCachesForTests()
  }
})
