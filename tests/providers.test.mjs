import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import * as zustand from 'zustand'

function createModuleHarness() {
  const storage = new Map()
  const fetchCalls = []
  let fetchHandler = async () => new Response('{}', { status: 200 })

  const context = {
    location: new URL('http://127.0.0.1:3000/?view=overview'),
    history: {
      state: {},
      replaceState(state) {
        this.state = state
      }
    },
    localStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k)
    },
    sessionStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {}
    },
    fetch: async (input, init = {}) => {
      const url = typeof input === 'string' || input instanceof URL ? String(input) : input.url
      fetchCalls.push({ url, method: init.method ?? 'GET', headers: init.headers, signal: init.signal })
      return fetchHandler(url, init)
    }
  }

  const cache = {}
  const baseAliases = {
    zustand,
    react: { useCallback: (cb) => cb, useMemo: (fn) => fn(), useEffect: () => {} },
    sonner: { toast: { success: () => {}, error: () => {} } }
  }

  function load(relPath) {
    if (cache[relPath]) return cache[relPath]
    const source = readFileSync(new URL('../src/' + relPath, import.meta.url), 'utf8')
    const js = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022
      }
    }).outputText
    const exportsObj = {}
    cache[relPath] = exportsObj
    const resolveMap = {
      '@/views/conditions': 'views/conditions.ts',
      './views/conditions': 'views/conditions.ts',
      '@/api/routes': 'api/routes.ts',
      './routes': 'api/routes.ts',
      '@/api/os': 'api/os.ts',
      '@/control/connections': 'control/connections.ts',
      './control/connections': 'control/connections.ts',
      './connections': 'control/connections.ts',
      '@/control/capabilities': 'control/capabilities.ts',
      './control/capabilities': 'control/capabilities.ts',
      './capabilities': 'control/capabilities.ts',
      '@/store': 'store.ts',
      '@/control/transport': 'control/transport.ts',
      './transport': 'control/transport.ts',
      '@/providers/types': 'providers/types.ts',
      './types': 'providers/types.ts',
      '@/providers/scope': 'providers/scope.ts',
      './scope': 'providers/scope.ts',
      '@/providers/manifestSchema': 'providers/manifestSchema.ts',
      './manifestSchema': 'providers/manifestSchema.ts',
      '@/providers/store': 'providers/store.ts',
      './store': 'providers/store.ts',
      '@/providers/nativeAgnoProvider': 'providers/nativeAgnoProvider.ts',
      './nativeAgnoProvider': 'providers/nativeAgnoProvider.ts',
      '@/providers/derivedMetadataProvider': 'providers/derivedMetadataProvider.ts',
      './derivedMetadataProvider': 'providers/derivedMetadataProvider.ts',
      '@/providers/legacyFactoryProvider': 'providers/legacyFactoryProvider.ts',
      './legacyFactoryProvider': 'providers/legacyFactoryProvider.ts',
      '@/providers/manifestProvider': 'providers/manifestProvider.ts',
      './manifestProvider': 'providers/manifestProvider.ts',
      '@/providers/workItemsProvider': 'providers/workItemsProvider.ts',
      './workItemsProvider': 'providers/workItemsProvider.ts',
      '@/providers/langfuseProvider': 'providers/langfuseProvider.ts',
      './langfuseProvider': 'providers/langfuseProvider.ts',
      '@/providers/thirdPartyProvider': 'providers/thirdPartyProvider.ts',
      './thirdPartyProvider': 'providers/thirdPartyProvider.ts',
      '@/providers/resolver': 'providers/resolver.ts',
      './resolver': 'providers/resolver.ts'
    }

    Function(
      'require',
      'exports',
      ...Object.keys(context),
      js
    )(
      (key) => {
        if (key in baseAliases) return baseAliases[key]
        if (key in resolveMap) return load(resolveMap[key])
        throw new Error('Unexpected module dependency: ' + key)
      },
      exportsObj,
      ...Object.values(context)
    )
    return exportsObj
  }

  return {
    storage,
    fetchCalls,
    setFetch: (fn) => {
      fetchHandler = fn
    },
    store: load('store.ts'),
    os: load('api/os.ts'),
    manifestSchema: load('providers/manifestSchema.ts'),
    providerScope: load('providers/scope.ts'),
    providerStore: load('providers/store.ts'),
    nativeProvider: load('providers/nativeAgnoProvider.ts'),
    derivedProvider: load('providers/derivedMetadataProvider.ts'),
    legacyProvider: load('providers/legacyFactoryProvider.ts'),
    manifestProvider: load('providers/manifestProvider.ts'),
    workItemsProvider: load('providers/workItemsProvider.ts'),
    langfuseProvider: load('providers/langfuseProvider.ts'),
    resolver: load('providers/resolver.ts')
  }
}

function connectProfile(h, overrides = {}) {
  const row = {
    id: overrides.id ?? 'conn-1',
    name: overrides.name ?? 'Local Native',
    environment: 'LOCAL',
    baseUrl: overrides.baseUrl ?? 'http://127.0.0.1:7777',
    token: overrides.token ?? 'secret-native-token',
    anonymous: overrides.anonymous ?? false,
    extensions: overrides.extensions ?? [],
    revision: overrides.revision ?? 1,
    checks: {
      health: { label: 'OK', ok: true, status: 200, time: Date.now() },
      info: {
        label: 'Agno 3.2.1',
        ok: true,
        status: 200,
        version: '3.2.1',
        osId: overrides.osId ?? 'example-os',
        time: Date.now()
      },
      config: {
        label: 'Readable',
        ok: true,
        status: 200,
        time: Date.now(),
        config: {
          agents: [],
          teams: [],
          workflows: [],
          session_db_ids: [],
          session_databases: [],
          interfaces: []
        }
      }
    }
  }
  h.store.commitConnections([row], row.id, row.id)
  return row
}

test('PROV-01/02 Native and Derived providers resolve nested references, bound concurrency, and keep partial coverage distinct from zero', async () => {
  const h = createModuleHarness()
  const row = connectProfile(h)
  const scope = h.providerScope.buildProviderScope(row)

  // Verify scopeKey never contains raw token.
  assert.equal(scope.scopeKey.includes('secret-native-token'), false)

  let activeFetches = 0
  let maxConcurrent = 0

  h.setFetch(async (url) => {
    activeFetches++
    maxConcurrent = Math.max(maxConcurrent, activeFetches)
    await new Promise((r) => setTimeout(r, 10))
    activeFetches--

    const path = new URL(url).pathname
    if (path === '/workflows') {
      return Response.json([
        { id: 'wf-1', name: 'Flow One' },
        { id: 'wf-2', name: 'Flow Two' },
        { id: 'wf-3', name: 'Flow Three' },
        { id: 'wf-4', name: 'Flow Four' },
        { id: 'wf-5', name: 'Flow Five' },
        { id: 'wf-6', name: 'Flow Six' }
      ])
    }
    if (path === '/workflows/wf-1') {
      return Response.json({
        id: 'wf-1',
        name: 'Flow One',
        steps: [
          {
            name: 'Condition',
            type: 'condition',
            steps: [{ name: 'Same Label', type: 'agent', agent: { id: 'other-id', name: 'writer' } }],
            else_steps: [{ name: 'Nested Writer', type: 'agent', agent: { id: 'writer', name: 'Writer' } }]
          }
        ]
      })
    }
    if (path === '/workflows/wf-2') {
      return Response.json({
        id: 'wf-2',
        name: 'Flow Two',
        steps: [{ name: 'Opaque Step', type: 'executor' }]
      })
    }
    if (path === '/workflows/wf-3') {
      return new Response(null, { status: 403 })
    }
    return Response.json({ id: path.split('/').pop(), name: 'Other', steps: [] })
  })

  const refs = await h.derivedProvider.derivedMetadataProvider.read(
    'workflowReferences',
    scope,
    { kind: 'agent', id: 'writer' }
  )

  assert.equal(refs.status, 'available')
  assert.equal(refs.sourceKind, 'derived')
  assert.equal(refs.coverage, 'partial')
  assert.equal(refs.data.items.length, 1)
  assert.equal(refs.data.items[0].id, 'wf-1')
  assert.deepEqual(refs.data.items[0].matchPaths, ['root.0.else.0'])
  assert.equal(refs.data.failureCount, 1)
  assert.equal(refs.data.unresolvedStepCount, 1)
  assert.ok(maxConcurrent <= 4, `Expected concurrency <= 4, got ${maxConcurrent}`)
  assert.equal(h.fetchCalls.some((c) => c.url.includes('/factory/')), false)

  // Second query for another component on the same scope reuses cached workflow reads!
  const beforeCount = h.fetchCalls.length
  const teamRefs = await h.derivedProvider.derivedMetadataProvider.read(
    'workflowReferences',
    scope,
    { kind: 'team', id: 'editors' }
  )
  assert.equal(teamRefs.data.items.length, 0)
  // Only the failed wf-3 may be retried, never re-fetching all 6 workflows.
  assert.ok(h.fetchCalls.length - beforeCount <= 1)
})

test('PROV-03 Legacy extensions stay off by default and switch per category without silent fallback', async () => {
  const h = createModuleHarness()
  const row = connectProfile(h)
  const scope = h.providerScope.buildProviderScope(row)

  const disabledSkills = await h.resolver.readSkillsCatalogByPreference(scope)
  assert.equal(disabledSkills.reasonCode, 'disabled_by_user')
  assert.equal(h.fetchCalls.length, 0)

  // Select Manifest for skills, keep agents on native -> zero /factory/* calls.
  h.providerStore.setConnectionCategorySource(row.id, 'skills', 'manifest')
  const missingManifestSkills = await h.resolver.readSkillsCatalogByPreference(scope)
  assert.equal(missingManifestSkills.status, 'notConfigured')
  assert.equal(missingManifestSkills.sourceKind, 'manifest')
  assert.equal(h.fetchCalls.length, 0)

  // Enable legacy catalog explicitly -> reads /factory/catalog; still zero /factory/agents!
  const legacyRow = connectProfile(h, { id: 'conn-legacy', extensions: ['catalog'] })
  const legacyScope = h.providerScope.buildProviderScope(legacyRow)
  h.setFetch(async (url) => {
    if (new URL(url).pathname === '/factory/catalog') {
      return Response.json({
        revision: 'rev-9',
        scope: 'test',
        skills: [{ id: 'summary', description: 'Summarize', instructions: 'Keep brief.' }]
      })
    }
    return new Response(null, { status: 404 })
  })

  const skillsRes = await h.resolver.readSkillsCatalogByPreference(legacyScope)
  assert.equal(skillsRes.status, 'available')
  assert.equal(skillsRes.sourceKind, 'legacy-extension')
  assert.equal(skillsRes.data.skills[0].id, 'summary')

  const agentRes = await h.resolver.readAgentDetailsCombined(
    legacyScope,
    'writer',
    { canReadNativeRuntime: false }
  )
  assert.equal(agentRes.designResult.reasonCode, 'disabled_by_user')
  assert.equal(h.fetchCalls.filter((c) => c.url.includes('/factory/agents')).length, 0)
})

test('PROV-04 enforces 403 restriction isolation, third-party 401 independence, and scope invalidation', async () => {
  const h = createModuleHarness()
  const row = connectProfile(h, { id: 'conn-sec', osId: 'example-os' })
  const scope = h.providerScope.buildProviderScope(row)

  const exampleManifest = readFileSync(
    new URL('../docs/examples/manifest-v1.example.json', import.meta.url),
    'utf8'
  )
  const parsed = h.manifestSchema.parseMetadataManifestText(exampleManifest)
  h.providerStore.setConnectionManifest(row.id, {
    baseUrl: row.baseUrl,
    manifest: parsed,
    origin: 'file',
    loadedAt: Date.now()
  })
  h.providerStore.setConnectionCategorySource(row.id, 'agentDefinitions', 'manifest')
  h.providerStore.setConnectionCategorySource(row.id, 'experiments', 'provider')

  // Native 403 on /agents/writer MUST prevent Manifest from substituting restricted resource details.
  h.setFetch(async (url) => {
    const pathname = new URL(url, 'http://127.0.0.1:3000').pathname
    if (pathname === '/agents/writer') {
      return new Response(null, { status: 403 })
    }
    if (pathname === '/api/providers/langfuse/runs') {
      return Response.json(
        { code: 'upstream_unauthorized', detail: 'Langfuse rejected server credentials.' },
        { status: 401 }
      )
    }
    return new Response('{}', { status: 200 })
  })

  const agentCombined = await h.resolver.readAgentDetailsCombined(
    scope,
    'writer',
    { canReadNativeRuntime: true }
  )
  assert.equal(agentCombined.runtimeResult.status, 'restricted')
  assert.equal(agentCombined.design, null)
  assert.equal(agentCombined.designResult.status, 'restricted')

  // Third-party Langfuse 401 MUST NOT revoke AgentOS Bearer token!
  const langfuseRes = await h.resolver.readExperimentRunsByPreference(scope)
  assert.equal(langfuseRes.status, 'restricted')
  assert.equal(h.store.useStore.getState().isEndpointActive, true)
  assert.equal(h.store.useStore.getState().authToken, 'secret-native-token')

  // Notice Langfuse request never received the AgentOS Bearer token.
  const lfCall = h.fetchCalls.find((c) => c.url.includes('/api/providers/langfuse/runs'))
  assert.ok(lfCall)
  assert.equal(new Headers(lfCall.headers).get('authorization'), null)

  // Multi-connection isolation: second connection with same agent ID ("writer") keeps separate manifest & preferences.
  const row2 = connectProfile(h, {
    id: 'conn-2',
    baseUrl: 'http://127.0.0.1:8888',
    osId: 'second-os'
  })
  const scope2 = h.providerScope.buildProviderScope(row2)
  assert.notEqual(scope.scopeKey, scope2.scopeKey)
  assert.equal(
    h.providerStore.getConnectionManifest(row2.id, row2.baseUrl),
    undefined
  )
  h.providerStore.setConnectionCategorySource(row2.id, 'agentDefinitions', 'manifest')
  const secondConnAgent = await h.resolver.readAgentDetailsCombined(
    scope2,
    'writer',
    { canReadNativeRuntime: false }
  )
  assert.equal(secondConnAgent.designResult.status, 'notConfigured')
})

test('PROV-06 Manifest v1 validation, alignment rules, and Factory exporter compatibility', () => {
  const h = createModuleHarness()
  const exampleText = readFileSync(
    new URL('../docs/examples/manifest-v1.example.json', import.meta.url),
    'utf8'
  )
  const manifest = h.manifestSchema.parseMetadataManifestText(exampleText)
  assert.equal(manifest.schema_version, '1.0')
  assert.equal(manifest.deployment_id, 'example-os')

  // Rejects unknown major version, duplicate IDs, missing fields, prototype keys, and bad timestamps.
  assert.throws(
    () => h.manifestSchema.validateMetadataManifest({ ...manifest, schema_version: '2.0' }),
    /schema_version/
  )
  assert.throws(
    () =>
      h.manifestSchema.validateMetadataManifest({
        ...manifest,
        agents: [manifest.agents[0], manifest.agents[0]]
      }),
    /agents\[1\]\.id/
  )
  assert.throws(
    () => h.manifestSchema.validateMetadataManifest({ ...manifest, generated_at: 'not-a-date' }),
    /generated_at/
  )
  assert.throws(
    () => h.manifestSchema.parseMetadataManifestText('{"__proto__":{"polluted":true}}'),
    /schema_version|Forbidden/
  )

  // Match evaluation: os_id + agno_version alone NEVER grants Matched!
  assert.equal(
    h.manifestSchema.evaluateManifestMatch(undefined).status,
    'missing'
  )
  assert.equal(
    h.manifestSchema.evaluateManifestMatch(manifest, 'example-os', undefined).status,
    'unverified'
  )
  assert.equal(
    h.manifestSchema.evaluateManifestMatch(manifest, 'example-os', {
      deploymentId: 'example-os',
      revision: 'defs-41'
    }).status,
    'outdated'
  )
  assert.equal(
    h.manifestSchema.evaluateManifestMatch(manifest, 'example-os', {
      deploymentId: 'example-os',
      revision: 'defs-42'
    }).status,
    'matched'
  )

  // Also validate the Factory-exported manifest if present in pocs/agno/docs/examples/.
  const factoryManifestUrl = new URL(
    '../../pocs/agno/docs/examples/manifest-v1.factory.json',
    import.meta.url
  )
  const factoryManifest = h.manifestSchema.parseMetadataManifestText(
    readFileSync(factoryManifestUrl, 'utf8')
  )
  assert.equal(factoryManifest.schema_version, '1.0')
  assert.ok(factoryManifest.agents.length >= 20)
  assert.ok(factoryManifest.workflows.length >= 2)
})

test('PROV-07 Work Item provider keeps workflow POST free of unverified headers by default', async () => {
  const h = createModuleHarness()
  const row = connectProfile(h, { id: 'conn-wi' })
  const scope = h.providerScope.buildProviderScope(row)

  h.workItemsProvider.importConnectionWorkItems({
    connectionId: row.id,
    baseUrl: row.baseUrl,
    rawText: JSON.stringify({
      work_items: [
        {
          id: 'TASK-101',
          title: 'Verify native run',
          problem: 'Confirm no custom headers leak to native runs.',
          acceptance_criteria: ['Sends message only'],
          scenarios: [{ id: 'baseline', recommendation: 'READY', reason: 'All clear' }]
        }
      ]
    })
  })
  h.providerStore.setConnectionCategorySource(row.id, 'workItems', 'provider')

  const loaded = await h.resolver.readWorkItemsByPreference(scope)
  assert.equal(loaded.status, 'available')
  assert.equal(loaded.data.work_items.length, 1)
  // Zero POSTs during read/selection.
  assert.equal(h.fetchCalls.filter((c) => c.method === 'POST').length, 0)

  // Native workflow submission without workId/scenarioId omits X-Agno-* headers.
  h.setFetch(async () => Response.json({ run_id: 'run-1', status: 'COMPLETED' }))
  await h.os.createWorkflowRunAPI(
    row.baseUrl,
    'draft',
    { message: 'Selected item TASK-101', stream: false, background: false },
    row.token
  )
  const postCall = h.fetchCalls.find((c) => c.method === 'POST')
  assert.ok(postCall)
  const postHeaders = new Headers(postCall.headers)
  assert.equal(postHeaders.get('x-agno-work-id'), null)
  assert.equal(postHeaders.get('x-agno-scenario-id'), null)
})
