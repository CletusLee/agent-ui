import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import * as crypto from 'node:crypto'
import * as path from 'node:path'
import ts from 'typescript'

const source = readFileSync(
  new URL(
    '../src/app/api/control-plane/v1/tenants/[tenantId]/capabilities/[publicationId]/invoke/route.ts',
    import.meta.url
  ),
  'utf8'
)
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText
const body = {
  providerTenantId: 'knowledge',
  environment: 'UAT',
  contractVersion: 'v1',
  input: { message: 'test' }
}
const params = Promise.resolve({ tenantId: 'payment', publicationId: 'impact' })
function fixture({
  csrf = true,
  tenant = true,
  allowed = true,
  active = true,
  enabled = true,
  status = 202
} = {}) {
  const sent = []
  const cpJson = (data, status) => Response.json(data, { status })
  const cpError = (status, code) => cpJson({ code }, status)
  const modules = {
    'node:crypto': crypto,
    'node:path': path,
    'node:fs/promises': { readFile: async () => Buffer.from('test') },
    'node:https': {
      request(url, opts, callback) {
        assert.equal(url, 'https://control:8443/internal/v1/invoke')
        assert.equal(opts.rejectUnauthorized, true)
        const req = new EventEmitter()
        req.end = (data) => {
          sent.push(JSON.parse(data))
          const res = new EventEmitter()
          res.setEncoding = () => {}
          res.statusCode = status
          callback(res)
          res.emit(
            'data',
            JSON.stringify({
              status: 'queued',
              runId: 'run',
              correlationId: 'id',
              secret: 'hidden'
            })
          )
          res.emit('end')
        }
        return req
      }
    },
    config: { isMultiTenantEnabled: () => true, getTenantRbacMode: () => 'tenant_rbac_only' },
    http: {
      cpJson,
      cpError,
      newRequestId: () => 'test',
      requireAuthenticated: async (_, __, options) => {
        assert.equal(options.requireCsrf, true)
        if (!csrf) return { ok: false, response: cpError(403, 'csrf') }
        return {
          ok: true,
          principal: { id: 'dev' },
          authz: {
            getRuntimePermissions: async () => ({
              allowedActions: allowed ? ['runtime.run'] : []
            })
          }
        }
      }
    },
    tenants: {
      requireTenantScope: async () =>
        tenant ? { ok: true, tenantId: 'payment' } : { ok: false, response: cpError(403, 'scope') }
    },
    db: {
      cpDb: {
        query: async () => ({
          rows: active ? [{ id: 'worker', team_id: 'team', environment: 'UAT' }] : []
        })
      }
    }
  }
  const exports = {}
  const gateway = {}
  const helper = readFileSync(
    new URL('../src/lib/server/controlPlane/gateway.ts', import.meta.url),
    'utf8'
  )
  Function(
    'exports',
    'require',
    ts.transpileModule(helper, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
    }).outputText
  )(gateway, (id) => modules[id])
  modules.gateway = gateway
  Function(
    'exports',
    'require',
    'process',
    compiled
  )(exports, (id) => modules[id] ?? modules[id.split('/').at(-1)], {
    env: enabled ? { GW_CERT_DIR: '/test', GW_CONSUMER_RUNTIME_ID: 'worker' } : {}
  })
  return {
    sent,
    invoke: (overrides = {}) =>
      exports.POST(
        new Request('https://ui.test/invoke', {
          method: 'POST',
          headers: { 'idempotency-key': 'sample' },
          body: JSON.stringify({ ...body, ...overrides })
        }),
        { params }
      )
  }
}

test('invoke checks csrf, scope, personal permission, runtime and rejects impersonation before dispatch', async () => {
  for (const options of [
    { csrf: false },
    { tenant: false },
    { allowed: false },
    { active: false },
    { enabled: false }
  ]) {
    const { sent, invoke } = fixture(options)
    assert.equal((await invoke()).status, options.enabled === false ? 503 : 403)
    assert.equal(sent.length, 0)
  }
  const { sent, invoke } = fixture()
  for (const extra of [
    { subject: 'admin' },
    { input: { message: 'test', user_id: 'other' } },
    { url: 'http://evil' }
  ]) {
    assert.equal((await invoke(extra)).status, 400)
  }
  assert.equal(sent.length, 0)
})

test('invoke uses trusted identity and stable operation key, filters receipt and fails closed', async () => {
  const { sent, invoke } = fixture()
  assert.deepEqual(await (await invoke()).json(), {
    status: 'queued',
    runId: 'run',
    correlationId: 'id'
  })
  assert.equal((await invoke()).status, 202)
  assert.equal(sent[0].subject, 'dev')
  assert.equal(sent[0].consumerRuntimeId, 'worker')
  assert.equal(sent[0].environment, 'uat')
  assert.equal(sent[0].operationId, sent[1].operationId)
  for (const status of [403, 409, 429, 302, 500]) {
    assert.equal(
      (await fixture({ status }).invoke()).status,
      [302, 500].includes(status) ? 503 : status
    )
  }
})

test('reject oversized UTF-8 before forwarding', async () => {
  const { sent, invoke } = fixture()
  const send = (message) => invoke({ input: { message } })
  assert.equal((await send('\u6f22'.repeat(21846))).status, 400)
  assert.equal(sent.length, 0)
  assert.equal((await send('\u6f22'.repeat(21845) + 'a')).status, 202)
})
