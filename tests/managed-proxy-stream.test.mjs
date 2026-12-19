import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

test('an active run stream stops forwarding when execution permission is revoked', async () => {
  let allowed = true, upstreamCancelled = false, push
  const principal = { id: 'user', displayName: 'User', teamIds: ['team'] }
  const authz = {
    getRuntimePermissions: async () => ({ effectiveRoles: ['developer'], conflict: false }),
    authorize: async () => ({ allow: allowed, reasonCode: allowed ? 'allowed' : 'denied' }),
    getUserSummary: async () => ({ isPlatformAdmin: false })
  }
  const row = { id: 'runtime', team_id: 'team', environment: 'UAT', enabled: true, revision: 1, endpoint_id: 'endpoint' }
  const modules = {
    '@/lib/server/controlPlane/audit': { emitAuditEvent: async () => {} },
    '@/lib/server/controlPlane/db': { cpDb: { query: async sql => ({ rows: sql.includes('cp_runtimes') ? [row] : [] }) } },
    '@/lib/server/controlPlane/http': { cpError: status => new Response(null, { status }), handleControlPlaneError: () => new Response(null, { status: 500 }), newRequestId: () => 'request', requireAuthenticated: async () => ({ ok: true, principal, authz }) },
    '@/lib/server/controlPlane/tenants': { requireTenantScope: async () => ({ ok: true, tenantId: 'tenant' }) },
    '@/lib/server/controlPlane/runtimes': { findApprovedEndpoint: () => ({ baseUrl: 'http://runtime.test' }), mapAgentOSProxyRoute: () => ({ action: 'runtime.run' }), resolveRuntimeCredential: async () => ({ ok: true, token: null }) }
  }
  const source = readFileSync(new URL('../src/app/api/control-plane/v1/runtimes/[id]/agentos/[...path]/route.ts', import.meta.url), 'utf8')
  const exports = {}
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  Function('require', 'exports', js)(specifier => {
    if (modules[specifier]) return modules[specifier]
    throw new Error('Unexpected import: ' + specifier)
  }, exports)
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(new ReadableStream({
    start(controller) { push = value => controller.enqueue(new TextEncoder().encode(value)) },
    cancel() { upstreamCancelled = true }
  }), { headers: { 'content-type': 'text/event-stream' } })
  try {
    const response = await exports.POST(new Request('http://control.test/proxy', { method: 'POST' }), { params: Promise.resolve({ id: 'runtime', path: ['agents', 'agent', 'runs'] }) })
    const reader = response.body.getReader()
    push('first')
    assert.equal(new TextDecoder().decode((await reader.read()).value), 'first')
    allowed = false
    push('secret-after-revocation')
    const next = await reader.read()
    assert.equal(next.done, true)
    assert.equal(upstreamCancelled, true)
  } finally { globalThis.fetch = originalFetch }
})
