import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { describe, it, beforeEach } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const requireFromHere = createRequire(import.meta.url)
const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src')

function loadControlPlaneModules() {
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
  const cpDir = resolve(srcRoot, 'lib', 'server', 'controlPlane')
  return {
    config: loadFile(resolve(cpDir, 'config.ts')),
    password: loadFile(resolve(cpDir, 'password.ts')),
    rbac: loadFile(resolve(cpDir, 'rbac.ts')),
    types: loadFile(resolve(cpDir, 'types.ts')),
    http: loadFile(resolve(cpDir, 'http.ts')),
    providers: loadFile(resolve(cpDir, 'providers.ts')),
    runtimes: loadFile(resolve(cpDir, 'runtimes.ts'))
  }
}

const {
  config: { ControlPlaneConfigError, getControlPlaneMode, getOptionalIntegrationSummaries },
  password: { hashPassword, verifyPassword },
  rbac: { computeRuntimePermissions, evaluatePolicy },
  types: { SENSITIVE_ACTIONS },
  http: {
    checkLoginRateLimit,
    clearLoginFailures,
    enforceManagedLegacyRoute,
    guardManagedRoute,
    newRequestId,
    recordLoginFailure,
    resetLoginRateLimiterForTests,
    verifyCsrf
  },
  providers: { sha256Hex },
  runtimes: { mapAgentOSProxyRoute, redactAgentInstructions, redactTracePayloads, runRuntimeThreeStepCheck }
} = loadControlPlaneModules()

describe('MGD-01 Mode Isolation & Optional Config', () => {
  it('defaults to direct mode and refuses unknown mode values', () => {
    const prev = process.env.CONTROL_PLANE_MODE
    try {
      delete process.env.CONTROL_PLANE_MODE
      assert.equal(getControlPlaneMode(), 'direct')

      const res404 = guardManagedRoute(newRequestId())
      assert.equal(res404?.status, 404)
      assert.equal(res404?.headers.get('cache-control'), 'no-store')

      process.env.CONTROL_PLANE_MODE = 'managed'
      assert.equal(getControlPlaneMode(), 'managed')
      assert.equal(guardManagedRoute(newRequestId()), null)

      process.env.CONTROL_PLANE_MODE = 'invalid-mode'
      assert.throws(() => getControlPlaneMode(), ControlPlaneConfigError)
    } finally {
      if (prev === undefined) delete process.env.CONTROL_PLANE_MODE
      else process.env.CONTROL_PLANE_MODE = prev
    }
  })

  it('blocks /api/agentos universal proxy in managed mode but allows pass-through in direct mode', async () => {
    const prev = process.env.CONTROL_PLANE_MODE
    try {
      process.env.CONTROL_PLANE_MODE = 'direct'
      const req = new Request('http://127.0.0.1:3000/api/agentos/health')
      assert.equal(await enforceManagedLegacyRoute(req, 'block'), null)

      process.env.CONTROL_PLANE_MODE = 'managed'
      const blocked = await enforceManagedLegacyRoute(req, 'block')
      assert.equal(blocked?.status, 403)
      const body = await blocked?.json()
      assert.equal(body.code, 'managed_proxy_required')
    } finally {
      if (prev === undefined) delete process.env.CONTROL_PLANE_MODE
      else process.env.CONTROL_PLANE_MODE = prev
    }
  })

  it('reports unconfigured optional integrations as not_configured without probing', () => {
    const items = getOptionalIntegrationSummaries()
    assert.ok(items.length >= 4)
    for (const item of items) {
      assert.ok(item.state === 'not_configured' || item.state === 'unknown')
      assert.equal(item.checkedAt, null)
    }
  })
})

describe('MGD-04 Argon2id Password Hashing, Rate Limit & CSRF', () => {
  beforeEach(() => {
    resetLoginRateLimiterForTests()
  })

  it('hashes passwords with salted Argon2id and verifies accurately', async () => {
    const h1 = await hashPassword('SuperSecret#2026')
    const h2 = await hashPassword('SuperSecret#2026')
    assert.ok(h1.startsWith('$argon2id$v=19$'))
    assert.notEqual(h1, h2, 'each hash must use a fresh random salt')
    assert.equal(await verifyPassword('SuperSecret#2026', h1), true)
    assert.equal(await verifyPassword('WrongPassword#2026', h1), false)
    assert.equal(await verifyPassword('SuperSecret#2026', '$bcrypt$invalid'), false)
    await assert.rejects(() => hashPassword('short'))
  })

  it('enforces login rate limiting and resets on success', () => {
    const key = '127.0.0.1:alice'
    for (let i = 0; i < 5; i++) {
      assert.equal(checkLoginRateLimit(key).allowed, true)
      recordLoginFailure(key)
    }
    const blocked = checkLoginRateLimit(key)
    assert.equal(blocked.allowed, false)
    assert.ok(blocked.retryAfterSec >= 1)

    clearLoginFailures(key)
    assert.equal(checkLoginRateLimit(key).allowed, true)
  })

  it('verifies same-origin and CSRF token hash', () => {
    const csrfToken = 'csrf-secret-token-123'
    const principal = {
      id: 'u1',
      username: 'alice',
      displayName: 'Alice',
      status: 'active',
      issuer: 'local',
      subject: null,
      teamIds: [],
      sessionId: 's1',
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      csrfTokenHash: sha256Hex(csrfToken)
    }

    const okReq = new Request('http://127.0.0.1:3000/api/control-plane/v1/auth/logout', {
      method: 'POST',
      headers: {
        Origin: 'http://127.0.0.1:3000',
        'X-CSRF-Token': csrfToken
      }
    })
    assert.equal(verifyCsrf(okReq, principal), true)

    const badOrigin = new Request('http://127.0.0.1:3000/api/control-plane/v1/auth/logout', {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example',
        'X-CSRF-Token': csrfToken
      }
    })
    assert.equal(verifyCsrf(badOrigin, principal), false)

    const badToken = new Request('http://127.0.0.1:3000/api/control-plane/v1/auth/logout', {
      method: 'POST',
      headers: {
        Origin: 'http://127.0.0.1:3000',
        'X-CSRF-Token': 'wrong-token'
      }
    })
    assert.equal(verifyCsrf(badToken, principal), false)
  })
})

describe('MGD-05a / MGD-05b RBAC 5-Role Matrix, Overrides, Conflict & Sensitive Actions', () => {
  const TEAM_ENG = '11111111-1111-4111-8111-111111111111'
  const TEAM_FIN = '22222222-2222-4222-8222-222222222222'
  const RT_DEV = 'aaaa1111-1111-4111-8111-111111111111'
  const RT_UAT = 'aaaa2222-2222-4222-8222-222222222222'
  const RT_PROD = 'aaaa3333-3333-4333-8333-333333333333'
  const RT_FIN = 'aaaa4444-4444-4444-8444-444444444444'

  const makePrincipal = (id, teamIds) => ({
    id,
    username: id,
    displayName: id,
    status: 'active',
    issuer: 'local',
    subject: null,
    teamIds,
    sessionId: 'sess-1',
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    csrfTokenHash: 'hash'
  })

  it('enforces Platform Admin has NO default runtime execution or secret read', () => {
    const admin = makePrincipal('alice', [])
    const bindings = [
      {
        id: 'b1',
        subjectType: 'user',
        subjectId: 'alice',
        teamId: null,
        environment: null,
        runtimeId: null,
        role: 'platform_admin',
        sensitiveActions: [],
        revision: 1
      }
    ]
    const devRes = { type: 'runtime', id: RT_DEV, runtimeId: RT_DEV, teamId: TEAM_ENG, environment: 'DEV' }
    assert.equal(evaluatePolicy(admin, bindings, 'users.write', { type: 'user' }).allow, true)
    assert.equal(evaluatePolicy(admin, bindings, 'runtimes.manage', { type: 'runtime' }).allow, true)
    assert.equal(evaluatePolicy(admin, bindings, 'runtime.read', devRes).allow, true)
    assert.equal(evaluatePolicy(admin, bindings, 'runtime.test', devRes).allow, true)
    assert.equal(evaluatePolicy(admin, bindings, 'runtime.run', devRes).allow, false)
    assert.equal(evaluatePolicy(admin, bindings, 'runtime.cancel.own', devRes).allow, false)
    assert.equal(evaluatePolicy(admin, bindings, 'secret.read', devRes).allow, false)
    for (const sAct of SENSITIVE_ACTIONS) {
      assert.equal(evaluatePolicy(admin, bindings, sAct, devRes).allow, false)
    }
  })

  it('isolates DEV Developer, UAT Operator, PROD Viewer, and Finance unbound for the same user', () => {
    const cletus = makePrincipal('cletus', [TEAM_ENG])
    const bindings = [
      {
        id: 'b-dev',
        subjectType: 'user',
        subjectId: 'cletus',
        teamId: TEAM_ENG,
        environment: 'DEV',
        runtimeId: null,
        role: 'developer',
        sensitiveActions: ['agent.instructions.read'],
        revision: 1
      },
      {
        id: 'b-uat',
        subjectType: 'user',
        subjectId: 'cletus',
        teamId: TEAM_ENG,
        environment: 'UAT',
        runtimeId: null,
        role: 'operator',
        sensitiveActions: [],
        revision: 1
      },
      {
        id: 'b-prod',
        subjectType: 'user',
        subjectId: 'cletus',
        teamId: TEAM_ENG,
        environment: 'PROD',
        runtimeId: null,
        role: 'viewer',
        sensitiveActions: [],
        revision: 1
      }
    ]

    const devRes = { type: 'runtime', id: RT_DEV, runtimeId: RT_DEV, teamId: TEAM_ENG, environment: 'DEV' }
    const uatRes = { type: 'runtime', id: RT_UAT, runtimeId: RT_UAT, teamId: TEAM_ENG, environment: 'UAT' }
    const prodRes = { type: 'runtime', id: RT_PROD, runtimeId: RT_PROD, teamId: TEAM_ENG, environment: 'PROD' }
    const finRes = { type: 'runtime', id: RT_FIN, runtimeId: RT_FIN, teamId: TEAM_FIN, environment: 'PROD' }

    // DEV Developer: can run, cancel own (not other's), read prompt (explicit grant)
    assert.equal(evaluatePolicy(cletus, bindings, 'runtime.run', devRes).allow, true)
    assert.equal(evaluatePolicy(cletus, bindings, 'runtime.cancel.own', { ...devRes, ownerUserId: 'cletus' }).allow, true)
    assert.equal(evaluatePolicy(cletus, bindings, 'runtime.cancel.own', { ...devRes, ownerUserId: 'other' }).allow, false)
    assert.equal(evaluatePolicy(cletus, bindings, 'runtime.queue.manage', devRes).allow, false)
    assert.equal(evaluatePolicy(cletus, bindings, 'agent.instructions.read', devRes).allow, true)

    // UAT Operator: can cancel team & manage queue, NO prompt read
    assert.equal(evaluatePolicy(cletus, bindings, 'runtime.cancel.team', uatRes).allow, true)
    assert.equal(evaluatePolicy(cletus, bindings, 'runtime.queue.manage', uatRes).allow, true)
    assert.equal(evaluatePolicy(cletus, bindings, 'agent.instructions.read', uatRes).allow, false)

    // PROD Viewer: read only, NO test, NO run, NO prompt
    assert.equal(evaluatePolicy(cletus, bindings, 'runtime.read', prodRes).allow, true)
    assert.equal(evaluatePolicy(cletus, bindings, 'runtime.test', prodRes).allow, false)
    assert.equal(evaluatePolicy(cletus, bindings, 'runtime.run', prodRes).allow, false)
    assert.equal(evaluatePolicy(cletus, bindings, 'agent.instructions.read', prodRes).allow, false)

    // Finance unbound: completely denied
    assert.equal(evaluatePolicy(cletus, bindings, 'runtime.read', finRes).allow, false)

    // Removing user from Engineering immediately invalidates all Engineering bindings
    const removed = makePrincipal('cletus', [])
    assert.equal(evaluatePolicy(removed, bindings, 'runtime.read', devRes).allow, false)
    assert.equal(evaluatePolicy(removed, bindings, 'agent.instructions.read', devRes).allow, false)
  })

  it('denies on contradictory same-specificity role bindings instead of picking highest role', () => {
    const user = makePrincipal('david', [TEAM_ENG])
    const bindings = [
      {
        id: 'b1',
        subjectType: 'user',
        subjectId: 'david',
        teamId: TEAM_ENG,
        environment: 'PROD',
        runtimeId: null,
        role: 'viewer',
        sensitiveActions: [],
        revision: 1
      },
      {
        id: 'b2',
        subjectType: 'team',
        subjectId: TEAM_ENG,
        teamId: TEAM_ENG,
        environment: 'PROD',
        runtimeId: null,
        role: 'operator',
        sensitiveActions: [],
        revision: 1
      }
    ]
    const perms = computeRuntimePermissions(user, bindings, {
      id: RT_PROD,
      teamId: TEAM_ENG,
      environment: 'PROD'
    })
    assert.equal(perms.conflict, true)
    assert.deepEqual(perms.allowedActions, [])
  })
})

describe('MGD-07 Proxy Allowlist & Redaction', () => {
  it('authenticates protected runtime info and reads its version', async () => {
    const saved = { ...process.env }
    const originalFetch = globalThis.fetch
    try {
      delete process.env.CONTROL_PLANE_RUNTIME_OPTIONS_FILE
      delete process.env.VAULT_ADDR
      process.env.CONTROL_PLANE_RUNTIME_OPTIONS = JSON.stringify({
        endpoints: [{ id: 'ep', label: 'ep', baseUrl: 'http://runtime.test' }],
        credentials: [{ id: 'cred', label: 'cred', vaultKvPath: 'test' }]
      })
      process.env.CONTROL_PLANE_TEST_CREDENTIALS = JSON.stringify({ cred: 'test-token' })
      globalThis.fetch = async (url, options) => {
        if (url.endsWith('/info')) {
          return options.headers?.Authorization === 'Bearer test-token'
            ? Response.json({ version: '1.2.3' }) : new Response(null, { status: 401 })
        }
        return Response.json({})
      }
      const report = await runRuntimeThreeStepCheck({ id: 'r', revision: 1, endpoint_id: 'ep', environment: 'UAT', team_id: 't', credential_mode: 'service_account', credential_id: 'cred' }, { teamIds: ['t'] }, false)
      assert.equal(report.version, '1.2.3')
      assert.equal(report.checks.find((c) => c.step === 'info').state, 'ok')
    } finally {
      globalThis.fetch = originalFetch
      for (const key of ['CONTROL_PLANE_RUNTIME_OPTIONS_FILE', 'CONTROL_PLANE_RUNTIME_OPTIONS', 'CONTROL_PLANE_TEST_CREDENTIALS', 'VAULT_ADDR']) {
        if (saved[key] === undefined) delete process.env[key]
        else process.env[key] = saved[key]
      }
    }
  })

  it('does not forward destructive operations without verified resource ownership', () => {
    for (const path of [
      ['runs', 'other-run', 'cancel'],
      ['agents', 'agent', 'runs', 'other-run', 'cancel'],
      ['teams', 'team', 'runs', 'other-run', 'cancel'],
      ['workflows', 'workflow', 'runs', 'other-run', 'cancel']
    ]) assert.equal(mapAgentOSProxyRoute('POST', path), null)
    assert.equal(mapAgentOSProxyRoute('DELETE', ['sessions', 'other-session']), null)
  })

  it('redacts instructions nested in arbitrary upstream objects and arrays', () => {
    const result = redactAgentInstructions({ data: [{ model: { system_message: 'secret' } }] })
    assert.equal(result.data[0].model.system_message, '[redacted: requires agent.instructions.read]')
  })

  it('maps allowed routes and rejects unmapped paths', () => {
    assert.equal(mapAgentOSProxyRoute('GET', ['agents'])?.action, 'runtime.read')
    assert.equal(mapAgentOSProxyRoute('GET', ['agents'])?.redactInstructions, true)
    assert.equal(mapAgentOSProxyRoute('POST', ['workflows', 'wf1', 'runs'])?.action, 'runtime.run')
    assert.equal(mapAgentOSProxyRoute('GET', ['sessions'])?.sessionScopeCheck, true)
    assert.equal(mapAgentOSProxyRoute('GET', ['traces'])?.action, 'trace.read')
    assert.equal(mapAgentOSProxyRoute('DELETE', ['agents', 'a1']), null)
    assert.equal(mapAgentOSProxyRoute('GET', ['internal', 'secret']), null)
  })

  it('redacts instructions and trace payloads cleanly', () => {
    const agent = redactAgentInstructions({
      id: 'writer',
      name: 'Writer',
      instructions: 'Top secret system prompt',
      members: [{ id: 'm1', system_message: 'Hidden' }]
    })
    assert.equal(agent.name, 'Writer')
    assert.ok(String(agent.instructions).includes('redacted'))
    assert.ok(String(agent.members[0].system_message).includes('redacted'))

    const trace = redactTracePayloads({
      trace_id: 'tr-1',
      spans: [{ span_id: 's1', name: 'llm', input: 'PII input', output: 'PII output' }]
    })
    assert.equal(trace.trace_id, 'tr-1')
    assert.ok(String(trace.spans[0].input).includes('redacted'))
    assert.ok(String(trace.spans[0].output).includes('redacted'))
  })
})
