import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

test('dependency response suppresses unverified child summaries and own-only run links', async () => {
  const source = readFileSync(new URL('../src/app/api/control-plane/v1/tenants/[tenantId]/runtimes/[id]/runs/[runId]/dependencies/route.ts', import.meta.url), 'utf8')
  const exports = {}
  const dep = { correlation_id: 'c', step_id: 's', child_runtime_id: 'child', child_run_id: 'other-run', provider_tenant_id: 'tenant', status: 'running', attempt: 1, summary: { rawPrompt: 'private' } }
  let actions = ['session.read.own']
  const authz = { getRuntimePermissions: async () => ({ effectiveRoles: ['developer'], conflict: false, allowedActions: actions }) }
  const modules = {
    '@/lib/server/controlPlane/db': { cpDb: { query: async sql => ({ rows: sql.includes('cp_workflow_run_dependencies') ? [dep] : [{ id: 'runtime', team_id: 'team', environment: 'UAT' }] }) } },
    '@/lib/server/controlPlane/http': { cpError: status => new Response(null, { status }), cpJson: value => Response.json(value), handleControlPlaneError: () => new Response(null, { status: 500 }), newRequestId: () => 'request', requireAuthenticated: async () => ({ ok: true, principal: { id: 'user' }, authz }) },
    '@/lib/server/controlPlane/tenants': { requireTenantScope: async () => ({ ok: true, tenantId: 'tenant' }) }
  }
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  Function('require', 'exports', js)(specifier => modules[specifier] ?? (() => { throw new Error(specifier) })(), exports)
  const response = await exports.GET(new Request('http://local.test'), { params: Promise.resolve({ tenantId: 'tenant', id: 'runtime', runId: 'parent' }) })
  const data = await response.json()
  assert.deepEqual(data.steps[0].summary, {})
  assert.equal(data.steps[0].canInspectChildRun, false)
  assert.equal(data.steps[0].childRunId, null)
  actions = ['session.read.team']
  const teamData = await (await exports.GET(new Request('http://local.test'), { params: Promise.resolve({ tenantId: 'tenant', id: 'runtime', runId: 'parent' }) })).json()
  assert.equal(teamData.steps[0].canInspectChildRun, true)
  assert.equal(teamData.steps[0].summary.rawPrompt, 'private')
  dep.provider_tenant_id = 'other-tenant'
  const crossTenant = await (await exports.GET(new Request('http://local.test'), { params: Promise.resolve({ tenantId: 'tenant', id: 'runtime', runId: 'parent' }) })).json()
  assert.deepEqual(crossTenant.steps[0].summary, {})
})
