import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import * as crypto from 'node:crypto'
import * as path from 'node:path'
import ts from 'typescript'

function fixture({
  status = 200,
  tenantId = 'knowledge',
  actions = ['runtime.read', 'runtime.run', 'runtime.cancel.own']
} = {}) {
  const sent = []
  const env = { GW_PROVIDER_RUNTIME_ID: 'provider', GW_CERT_DIR: '/test' }
  const row = {
    id: 'provider',
    enabled: true,
    team_id: 'team',
    tenant_id: 'knowledge',
    environment: 'UAT',
    revision: 1
  }
  const principal = { id: 'developer', displayName: 'Developer' }
  const perms = { effectiveRoles: ['developer'], allowedActions: actions, conflict: false }
  const authz = {
    getRuntimePermissions: async () => perms,
    authorize: async () => ({ allow: true }),
    getUserSummary: async () => ({ isPlatformAdmin: false })
  }
  const modules = {
    'node:crypto': crypto,
    'node:path': path,
    'node:fs/promises': { readFile: async () => Buffer.from('fixture') },
    'node:https': {
      request(url, opts, callback) {
        assert.equal(url, 'https://control:8443/internal/v1/manage')
        assert.equal(opts.rejectUnauthorized, true)
        const req = new EventEmitter()
        req.end = (data) => {
          sent.push(JSON.parse(data))
          const res = new EventEmitter()
          res.setEncoding = () => {}
          res.statusCode = status
          callback(res)
          res.emit('data', JSON.stringify({ id: 'data' }))
          res.emit('end')
        }
        return req
      }
    },
    providers: { resolveRuntimePermissionsBatch: async () => new Map([[row.id, perms]]) },
    db: { cpDb: { query: async (sql) => ({ rows: sql.includes('cp_runtimes') ? [row] : [] }) } },
    tenants: { requireTenantScope: async () => ({ ok: true, tenantId }) },
    audit: { emitAuditEvent: async () => {} },
    http: {
      requireAuthenticated: async () => ({ ok: true, authz, principal }),
      newRequestId: () => 'id',
      cpError: (status) => new Response(null, { status }),
      handleControlPlaneError: (e) => {
        throw e
      }
    },
    runtimes: { redactAgentInstructions: (data) => data }
  }
  function compile(file) {
    const source = readFileSync(new URL('../src/' + file, import.meta.url), 'utf8')
    const js = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
    }).outputText
    const result = {}
    Function(
      'exports',
      'require',
      'process',
      js
    )(result, (id) => modules[id] ?? modules[id.split('/').at(-1)], { env })
    return result
  }
  modules.gateway = compile('lib/server/controlPlane/gateway.ts')
  const fleet = compile('lib/server/controlPlane/fleet.ts')
  const runtimes = compile('lib/server/controlPlane/runtimes.ts')
  const workspace = compile('app/api/control-plane/v1/runtimes/[id]/agentos/[...path]/route.ts')
  return {
    sent,
    check: () => runtimes.runRuntimeThreeStepCheck(row, principal, false),
    summary: (evidence, revision = 1) => {
      env.GW_EVIDENCE_FILE = 'evidence.json'
      env.GW_CONFIG_HASH = 'a'.repeat(64)
      env.GW_NETWORK_HASH = 'b'.repeat(64)
      modules['node:fs/promises'].readFile = async () => JSON.stringify(evidence)
      return modules.gateway.gatewaySummary(row.id, revision)
    },
    probe: () => fleet.getFleetSummary({ principal, authz, tenantId }),
    call: (method, target, form) =>
      workspace[method](
        new Request('https://ui.test/agentos/' + target, {
          method,
          body: form ? new URLSearchParams(form) : undefined
        }),
        { params: Promise.resolve({ id: row.id, path: target.split('?')[0].split('/') }) }
      )
  }
}

test('manual checks stay on management and isolation evidence expires on drift', async () => {
  const { check, summary, sent } = fixture()
  assert.equal((await check()).health, 'available')
  assert.deepEqual(sent.map((p) => p.path), ['/health', '/info', '/config'])
  assert.equal((await fixture({ status: 503 }).check()).health, 'error')
  const proof = {
    runtimeId: 'provider', runtimeRevision: 1, configRevision: 'local-1',
    configHash: 'a'.repeat(64), networkHash: 'b'.repeat(64),
    checkedAt: new Date().toISOString(), result: 'passed'
  }
  assert.equal((await summary(proof)).result, 'passed')
  assert.equal((await summary(proof, 2)).result, 'pending')
  assert.equal((await summary({ ...proof, networkHash: 'c'.repeat(64) })).result, 'pending')
})

test('gateway fleet never falls back to legacy credentials, summaries or successful cached probes', async () => {
  const { probe, sent } = fixture()
  assert.equal((await probe()).items[0].health, 'available')
  assert.deepEqual(sent.map((p) => p.path).sort(), ['/config', '/health', '/info'])
  assert(sent.every((p) => p.action === 'probe' && p.method === 'GET'))
  await probe()
  assert.equal(sent.length, 6)
  assert.equal((await fixture({ status: 502 }).probe()).items[0].health, 'error')
})

test('workspace allows only canonical native JSON operations and trusted identities', async () => {
  const { call, sent } = fixture()
  assert.equal((await call('GET', 'agents/a')).status, 200)
  assert.equal(
    (await call('POST', 'agents/a/runs', { message: 'test', stream: 'false' })).status,
    200
  )
  assert.equal((await call('GET', 'agents/a/runs/id')).status, 200)
  assert.equal((await call('POST', 'agents/a/runs/id/cancel')).status, 200)
  assert(
    sent.every(
      (p) => p.subject === 'developer' && p.action === 'workspace' && p.tenantId === 'knowledge'
    )
  )
  assert.equal(sent[1].message, 'test')
  assert.equal((await call('GET', 'agents/a?user_id=user')).status, 400)
  assert.equal((await call('POST', 'agents/a/runs', { message: 'x', user_id: 'user' })).status, 400)
  assert.equal((await call('GET', 'sessions')).status, 403)
  assert.equal(sent.length, 4)
  assert.equal(
    (await fixture({ actions: ['runtime.read'] }).call('POST', 'agents/a/runs/id/cancel')).status,
    403
  )
  assert.equal((await fixture({ tenantId: 'other' }).call('GET', 'agents/a')).status, 403)
  assert.equal((await fixture({ status: 302 }).call('GET', 'agents/a')).status, 503)
})

test('reject oversized UTF-8 before forwarding', async () => {
  const { sent, call } = fixture()
  const send = (message) => call('POST', 'agents/a/runs', { message })
  assert.equal((await send('\u6f22'.repeat(21846))).status, 400)
  assert.equal(sent.length, 0)
  assert.equal((await send('\u6f22'.repeat(21845) + 'a')).status, 200)
})
