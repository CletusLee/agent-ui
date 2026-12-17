import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

function loadServerModules() {
  const cache = {}
  const resolveMap = {
    '@/lib/server/thirdPartyAdapters': 'lib/server/thirdPartyAdapters.ts',
    '@/providers/manifestSchema': 'providers/manifestSchema.ts'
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
    Function('require', 'exports', js)((key) => {
      if (key === 'node:fs/promises') return { readFile: async () => '{}' }
      if (key === '@/lib/server/controlPlane/http') {
        return { enforceManagedLegacyRoute: async () => null }
      }
      if (key in resolveMap) return load(resolveMap[key])
      throw new Error('Unexpected server dependency: ' + key)
    }, exportsObj)
    return exportsObj
  }

  return {
    adapters: load('lib/server/thirdPartyAdapters.ts'),
    langfuseRuns: load('app/api/providers/langfuse/runs/route.ts'),
    langfuseDetail: load('app/api/providers/langfuse/runs/[dataset]/[run]/route.ts'),
    workItemsRoute: load('app/api/providers/work-items/route.ts'),
    manifestRoute: load('app/api/providers/manifest/route.ts')
  }
}

test('PROV-08/10 server routes fail closed on missing config, block unallowlisted targets, and normalize third-party payloads', async (t) => {
  const mods = loadServerModules()
  const originalFetch = globalThis.fetch
  const savedEnv = { ...process.env }
  t.after(() => {
    globalThis.fetch = originalFetch
    process.env = savedEnv
  })

  // 1. Missing Langfuse keys -> HTTP 503 with code not_configured.
  delete process.env.LANGFUSE_PUBLIC_KEY
  delete process.env.LANGFUSE_SECRET_KEY
  delete process.env.LANGFUSE_BASE_URL
  delete process.env.LANGFUSE_HOST
  const unconfigured = await mods.langfuseRuns.GET(
    new Request('http://127.0.0.1:3000/api/providers/langfuse/runs')
  )
  assert.equal(unconfigured.status, 503)
  assert.equal((await unconfigured.json()).code, 'not_configured')

  // 2. Configured Langfuse -> enforces project allowlist and fetches datasets/runs without leaking keys.
  process.env.LANGFUSE_PUBLIC_KEY = 'pk-test-secret'
  process.env.LANGFUSE_SECRET_KEY = 'sk-test-secret'
  process.env.LANGFUSE_BASE_URL = 'https://langfuse.example.test'
  process.env.LANGFUSE_ALLOWED_PROJECTS = 'agno-poc'

  const deniedProject = await mods.langfuseRuns.GET(
    new Request('http://127.0.0.1:3000/api/providers/langfuse/runs?project=other-proj')
  )
  assert.equal(deniedProject.status, 403)

  globalThis.fetch = async (url) => {
    const target = String(url)
    if (target.includes('/api/public/datasets?')) {
      return Response.json({ data: [{ id: 'ds-1', name: 'bench-a' }], meta: { totalItems: 1, totalPages: 1 } })
    }
    if (target.includes('/api/public/datasets/bench-a/runs?')) {
      return Response.json({
        data: [
          {
            id: 'run-a',
            name: 'bench-A-1',
            datasetId: 'ds-1',
            datasetName: 'bench-a',
            createdAt: '2026-12-13T00:00:00Z',
            metadata: { poc: 'agno', variant: 'A', target: 'agent' }
          }
        ],
        meta: { totalPages: 1 }
      })
    }
    if (target.includes('/api/public/datasets/bench-a/runs/bench-A-1')) {
      return Response.json({
        id: 'run-a',
        name: 'bench-A-1',
        datasetId: 'ds-1',
        datasetName: 'bench-a',
        createdAt: '2026-12-13T00:00:00Z',
        metadata: { target: 'agent', agent_id: 'writer' },
        datasetRunItems: [{ datasetItemId: 'item-1', traceId: 'tr-1', observationId: 'obs-1' }]
      })
    }
    if (target.includes('/api/public/dataset-items/item-1')) {
      return Response.json({ input: 'hi', expectedOutput: 'hello', metadata: {} })
    }
    if (target.includes('/api/public/traces/tr-1')) {
      return Response.json({
        observations: [{ id: 'obs-1', output: JSON.stringify({ status: 'COMPLETED', run_id: 'r1', session_id: 's1' }) }],
        scores: [{ id: 'sc-1', name: 'accuracy', value: 1 }]
      })
    }
    if (target.includes('api.github.com/repos/org/demo/issues')) {
      return Response.json([
        {
          number: 42,
          title: 'Fix retry',
          body: '- Keep idempotent\n- Reject mismatch',
          html_url: 'https://github.com/org/demo/issues/42'
        }
      ])
    }
    if (target.includes('/api/v4/projects/group%2Fproj/issues')) {
      return Response.json([
        {
          iid: 7,
          title: 'Check manifest',
          description: '- Validate v1',
          web_url: 'https://gitlab.com/group/proj/-/issues/7'
        }
      ])
    }
    if (target.includes('/rest/api/3/search/jql')) {
      return Response.json({
        issues: [{ key: 'PAY-1', fields: { summary: 'Audit retry', description: '- Check ledger' } }]
      })
    }
    return new Response(null, { status: 404 })
  }

  const okRuns = await mods.langfuseRuns.GET(
    new Request('http://127.0.0.1:3000/api/providers/langfuse/runs?project=agno-poc')
  )
  assert.equal(okRuns.status, 200)
  const runsBody = await okRuns.json()
  assert.equal(runsBody.data.length, 1)
  assert.equal(JSON.stringify(runsBody).includes('sk-test-secret'), false)

  const okDetail = await mods.langfuseDetail.GET(
    new Request('http://127.0.0.1:3000/api/providers/langfuse/runs/bench-a/bench-A-1?project=agno-poc'),
    { params: Promise.resolve({ dataset: 'bench-a', run: 'bench-A-1' }) }
  )
  assert.equal(okDetail.status, 200)
  const detailBody = await okDetail.json()
  assert.equal(detailBody.items[0].scores[0].value, 1)
  assert.equal(detailBody.items[0].trace_url, 'https://langfuse.example.test/trace/tr-1')

  // 3. GitHub, GitLab, Jira Work Item adapters + path traversal / allowlist checks.
  process.env.GITHUB_TOKEN = 'ghp_test_secret'
  process.env.GITHUB_ALLOWED_REPOS = 'org/demo'
  const ghOk = await mods.workItemsRoute.GET(
    new Request('http://127.0.0.1:3000/api/providers/work-items?source=github&target=org/demo')
  )
  assert.equal(ghOk.status, 200)
  const ghBody = await ghOk.json()
  assert.equal(ghBody.work_items[0].id, 'GH-42')
  assert.equal(JSON.stringify(ghBody).includes('ghp_test_secret'), false)

  const ghDenied = await mods.workItemsRoute.GET(
    new Request('http://127.0.0.1:3000/api/providers/work-items?source=github&target=evil/repo')
  )
  assert.equal(ghDenied.status, 403)

  process.env.GITLAB_TOKEN = 'glpat_secret'
  process.env.GITLAB_ALLOWED_PROJECTS = 'group/proj'
  const glOk = await mods.workItemsRoute.GET(
    new Request('http://127.0.0.1:3000/api/providers/work-items?source=gitlab&target=group/proj')
  )
  assert.equal(glOk.status, 200)
  assert.equal((await glOk.json()).work_items[0].id, 'GL-7')

  process.env.JIRA_BASE_URL = 'https://jira.example.test'
  process.env.JIRA_EMAIL = 'bot@example.test'
  process.env.JIRA_API_TOKEN = 'jira_secret'
  process.env.JIRA_ALLOWED_PROJECTS = 'PAY'
  const jiraOk = await mods.workItemsRoute.GET(
    new Request('http://127.0.0.1:3000/api/providers/work-items?source=jira&target=PAY')
  )
  assert.equal(jiraOk.status, 200)
  assert.equal((await jiraOk.json()).work_items[0].id, 'PAY-1')

  // Manifest route rejects path traversal & non-json paths.
  const badPath = await mods.manifestRoute.GET(
    new Request('http://127.0.0.1:3000/api/providers/manifest?source=github&target=org/demo&path=../secret.json')
  )
  assert.equal(badPath.status, 400)
})
