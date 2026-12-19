import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const file = '../src/app/api/control-plane/v1/tenants/[tenantId]/members/route.ts'
const source = readFileSync(new URL(file, import.meta.url), 'utf8')
const transpile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText
const policyExports = {}
Function('exports', transpile(readFileSync(new URL('../src/lib/server/controlPlane/tenantRolePolicy.ts', import.meta.url), 'utf8')))(policyExports)
const adapterExports = {}
Function('require', 'exports', transpile(readFileSync(new URL('../src/lib/server/controlPlane/tenantAuthzAdapter.ts', import.meta.url), 'utf8')))(specifier => {
  if (specifier === './tenantRolePolicy') return policyExports
  throw new Error('Unexpected import ' + specifier)
}, adapterExports)
const tenantId = 'payment-dev'
const userId = '12345678-1234-1234-1234-123456789012'
const defaultBinding = { userId, tenantId, role: 'tenant_admin', environments: ['UAT', 'PROD'] }

function loadRoute(options = {}, candidates = false) {
  let listed = 0
  const principal = { id: userId, status: 'active' }
  const stubs = {
    '@/lib/server/controlPlane/db': { cpDb: { query: async sql => ({
      rows: sql.includes('SELECT environments') ? [{ environments: ['UAT', 'PROD'] }] : [{ complete: options.legacyComplete !== false }],
      rowCount: 1
    }) } },
    '@/lib/server/controlPlane/http': {
      cpError: (status, code) => Response.json({ code }, { status }),
      cpJson: value => Response.json(value),
      handleControlPlaneError: () => Response.json({}, { status: 500 }),
      newRequestId: () => 'request',
      requireAuthenticated: async () => options.unauthenticated
        ? { ok: false, response: new Response(null, { status: 401 }) }
        : { ok: true, principal, authz: {
          isLocalManaged: () => options.external !== true,
          getUserSummary: async () => ({ isPlatformAdmin: options.platform === true })
        } }
    },
    '@/lib/server/controlPlane/configStore': {
      loadActorAuthzContext: async () => ({ managedScopes: [{ teamId: userId, environment: null }] })
    },
    '@/lib/server/controlPlane/config': { getTenantRbacMode: () => options.rbacMode ?? 'legacy_only' },
    '@/lib/server/controlPlane/tenantAuthzAdapter': adapterExports,
    '@/lib/server/controlPlane/tenantRolePolicy': policyExports,
    '@/lib/server/controlPlane/tenantRoleStore': {
      readTenantRoleBinding: async () => options.binding === undefined ? defaultBinding : options.binding,
      readTenantMembers: async (_db, id, cursor, limit) => {
        listed++
        return { items: [{ tenantId: id }], nextCursor: null, cursor, limit }
      },
      readTenantMemberCandidates: async (_db, params) => {
        listed++
        return { items: [{ tenantId: params.tenantId }], nextCursor: null }
      }
    },
    '@/lib/server/controlPlane/tenants': {
      requireTenantScope: async () => options.legacyMember === false
        ? { ok: false, response: new Response(null, { status: 403 }) } : { ok: true }
    }
  }
  const access = {}
  const accessSource = readFileSync(new URL('../src/lib/server/controlPlane/tenantMemberAccess.ts', import.meta.url), 'utf8')
  Function('require', 'exports', transpile(accessSource))((key) => {
    const normalized = key.startsWith('./') ? '@/lib/server/controlPlane/' + key.slice(2) : key
    if (!stubs[normalized]) throw new Error('Unexpected import ' + key)
    return stubs[normalized]
  }, access)
  stubs['@/lib/server/controlPlane/tenantMemberAccess'] = access
  const out = {}
  const routeSource = candidates ? readFileSync(new URL('../src/app/api/control-plane/v1/tenants/[tenantId]/member-candidates/route.ts', import.meta.url), 'utf8') : source
  Function('require', 'exports', transpile(routeSource))(key => {
    if (!stubs[key]) throw new Error('Unexpected import ' + key)
    return stubs[key]
  }, out)
  return { get: out.GET, listed: () => listed }
}

async function call(route, headers = { 'x-tenant-id': tenantId }, query = '') {
  return route.get(new Request('http://localhost/api?' + query, { headers }),
    { params: Promise.resolve({ tenantId }) })
}

test('member endpoint validates identity and matching tenant selector', async () => {
  assert.equal((await call(loadRoute({ unauthenticated: true }))).status, 401)
  const route = loadRoute()
  assert.equal((await call(route, { 'x-tenant-id': 'other' })).status, 400)
  assert.equal(route.listed(), 0)
})

test('candidate search uses the same authorization and validates input', async () => {
  const denied = loadRoute({ binding: { ...defaultBinding, role: 'viewer' } }, true)
  assert.equal((await call(denied)).status, 403)
  assert.equal(denied.listed(), 0)
  const allowed = loadRoute({}, true)
  assert.equal((await call(allowed, undefined, 'q=Alice&limit=10')).status, 200)
  assert.equal(allowed.listed(), 1)
  const invalid = loadRoute({}, true)
  assert.equal((await call(invalid, undefined, 'limit=1000')).status, 400)
  assert.equal(invalid.listed(), 0)
})

test('member endpoint denies partial or mismatched tenant roles and incomplete legacy delegation', async () => {
  for (const options of [
    { binding: null }, { binding: { ...defaultBinding, role: 'viewer' } },
    { binding: { ...defaultBinding, tenantId: 'other' } },
    { binding: { ...defaultBinding, environments: ['UAT'] } },
    { binding: { ...defaultBinding, runtimeIds: ['r1'] } },
    { legacyComplete: false }, { legacyMember: false }, { external: true }
  ]) {
    const route = loadRoute(options)
    assert.equal((await call(route)).status, 403, JSON.stringify(options))
    assert.equal(route.listed(), 0)
  }
})

test('fully delegated tenant administrators and platform administrators receive scoped pages', async () => {
  for (const options of [{}, { platform: true }]) {
    const route = loadRoute(options)
    const response = await call(route, undefined, 'limit=20')
    assert.equal(response.status, 200)
    assert.equal((await response.json()).items[0].tenantId, tenantId)
    assert.equal(route.listed(), 1)
  }
  const route = loadRoute({ platform: true })
  assert.equal((await call(route, undefined, 'cursor=not-a-uuid')).status, 400)
  assert.equal((await call(route, undefined, 'limit=101')).status, 400)
  assert.equal(route.listed(), 0)
})
