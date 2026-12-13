import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const { chromium } = require(
  join(process.cwd(), 'coverage/qa/node_modules/playwright-core')
)

const UI_PORT = Number(process.env.PROVIDER_TEST_UI_PORT || 3219)
const UI_ORIGIN = `http://127.0.0.1:${UI_PORT}`

const requestsToAgentOS = []
const postsToAgentOS = []

const nativeServer = createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', UI_ORIGIN)
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Authorization, Content-Type, X-Agno-Work-Id, X-Agno-Scenario-Id'
  )
  if (req.method === 'OPTIONS') {
    res.writeHead(204)
    res.end()
    return
  }

  const url = new URL(req.url, 'http://127.0.0.1')
  requestsToAgentOS.push({
    method: req.method,
    path: url.pathname,
    auth: req.headers.authorization || '',
    workHeader: req.headers['x-agno-work-id'] || null,
    scenarioHeader: req.headers['x-agno-scenario-id'] || null
  })

  if (req.method === 'POST') {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    postsToAgentOS.push({
      path: url.pathname,
      headers: { ...req.headers },
      body: Buffer.concat(chunks).toString('utf8')
    })
  }

  const json = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
  }

  if (url.pathname === '/health') return json(200, { status: 'ok' })
  if (url.pathname === '/info') {
    return json(200, {
      os_id: 'example-os',
      agno_version: '3.2.1',
      auth_mode: 'bearer'
    })
  }

  if (req.headers.authorization !== 'Bearer native-test-token') {
    return json(401, { detail: 'Unauthorized' })
  }

  if (url.pathname === '/config') {
    return json(200, {
      agents: [{ id: 'writer', name: 'Writer' }],
      teams: [{ id: 'editors', name: 'Editors' }],
      workflows: [{ id: 'draft', name: 'Draft Workflow' }],
      available_models: [{ id: 'gpt-4o-mini', name: 'gpt-4o-mini', provider: 'openai' }],
      session: { dbs: [] },
      interfaces: []
    })
  }
  if (url.pathname === '/agents') {
    return json(200, [{ id: 'writer', name: 'Writer', model: { name: 'gpt-4o-mini', model: 'gpt-4o-mini', provider: 'openai' } }])
  }
  if (url.pathname === '/agents/writer') {
    return json(200, {
      id: 'writer',
      name: 'Writer',
      role: 'Drafts clear content',
      model: { name: 'gpt-4o-mini', model: 'gpt-4o-mini', provider: 'openai' },
      tools: [{ name: 'web_lookup', description: 'Lookup reference' }],
      system_message: { instructions: 'Write concisely.' }
    })
  }
  if (url.pathname === '/teams') {
    return json(200, [{ id: 'editors', name: 'Editors' }])
  }
  if (url.pathname === '/teams/editors') {
    return json(200, {
      id: 'editors',
      name: 'Editors',
      mode: 'coordinate',
      members: [{ id: 'writer', name: 'Writer' }]
    })
  }
  if (url.pathname === '/workflows') {
    return json(200, [{ id: 'draft', name: 'Draft Workflow' }])
  }
  if (url.pathname === '/workflows/draft') {
    return json(200, {
      id: 'draft',
      name: 'Draft Workflow',
      description: 'Native runtime workflow',
      steps: [
        { name: 'Compose', type: 'agent', agent: { id: 'writer', name: 'Writer' } },
        { name: 'Editorial Review', type: 'team', team: { id: 'editors', name: 'Editors' } }
      ]
    })
  }
  if (url.pathname === '/workflows/draft/runs' && req.method === 'POST') {
    return json(200, {
      run_id: 'run-native-1',
      session_id: 'sess-native-1',
      workflow_id: 'draft',
      status: 'COMPLETED'
    })
  }
  if (url.pathname === '/eval-runs') {
    return json(200, { data: [], meta: { page: 1, limit: 20, total_pages: 0, total_count: 0 } })
  }
  if (url.pathname === '/traces') {
    return json(200, { data: [], meta: { page: 1, limit: 10, total_pages: 0, total_count: 0 } })
  }
  return json(404, { detail: 'Not found' })
})

await new Promise((resolve) => nativeServer.listen(0, '127.0.0.1', resolve))
const agentOsPort = nativeServer.address().port
const agentOsOrigin = `http://127.0.0.1:${agentOsPort}`

const browser = await chromium.launch({ channel: 'chrome' })
const pageErrors = []

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  page.on('pageerror', (err) => pageErrors.push(err.message))
  page.setDefaultTimeout(15000)

  // 1. Connect to pure native AgentOS (no /factory/* routes).
  await page.goto(`${UI_ORIGIN}/?view=control`)
  await page.getByRole('button', { name: 'Add AgentOS' }).first().click()
  const dialog = page.locator('dialog[open]')
  await dialog.getByLabel('Connection name').fill('Native Local')
  await dialog.getByLabel('AgentOS URL').fill(agentOsOrigin)
  await dialog.locator('input[type=password]').fill('native-test-token')
  await dialog.getByRole('button', { name: 'Save & switch' }).click()
  await dialog.waitFor({ state: 'hidden' })

  // 2. Verify Metadata & Provider Sources panel is rendered on Connections and defaults to Native.
  await page.getByRole('heading', { name: 'Metadata & Provider Sources' }).waitFor()
  const agentSourceSelect = page.getByLabel('Source for Agent definitions')
  assert.equal(await agentSourceSelect.inputValue(), 'native')

  // 3. Navigate to Agents & Teams: verify Derived workflow reference works without /factory/*!
  await page.locator('nav[aria-label="Workspace"]:visible').getByText('Agents', { exact: true }).first().click()
  await page.getByText('Workflow references · 1').waitFor()
  await page.getByText('Source: Frontend Derived · coverage: complete.').waitFor()
  assert.equal(
    requestsToAgentOS.some((r) => r.path.startsWith('/factory/')),
    false,
    'Native + Derived mode must issue zero /factory/* requests'
  )

  // 4. Import Manifest v1 in Control Plane, switch Agent definitions & Skills to Manifest, verify Unverified badge + UI enrichment.
  await page.locator('nav[aria-label="Workspace"]:visible').getByText('Control Plane', { exact: true }).first().click()
  const manifestInput = page.locator('input[type="file"][accept=".json,application/json"]').first()
  await manifestInput.setInputFiles(join(process.cwd(), 'docs/examples/manifest-v1.example.json'))
  await page.getByText('Manifest: Unverified').waitFor()
  await page.getByLabel('Source for Agent definitions').selectOption('manifest')
  await page.getByLabel('Source for Skills catalog').selectOption('manifest')
  await page.getByLabel('Source for Definition revision').selectOption('manifest')

  // 5. Open Agents -> sees Manifest group & skill without /factory/agents!
  await page.locator('nav[aria-label="Workspace"]:visible').getByText('Agents', { exact: true }).first().click()
  await page.getByText('Editorial', { exact: true }).waitFor()
  await page.getByText('Metadata Manifest v1 · unverified').first().waitFor()

  // 6. Open Tools -> Skills tab appears & renders Manifest skill without /factory/catalog!
  await page.locator('nav[aria-label="Workspace"]:visible').getByText('Tools', { exact: true }).first().click()
  await page.getByRole('button', { name: 'Skills' }).click()
  await page.locator('text="Summarize an article" >> visible=true').first().waitFor()
  await page.getByText('Metadata Manifest v1 · defs-42').waitFor()

  // 7. Import local Work Items JSON, switch Work Items to Provider, run Workflow once -> verify NO X-Agno-* headers!
  await page.locator('nav[aria-label="Workspace"]:visible').getByText('Control Plane', { exact: true }).first().click()
  const workItemInput = page.locator('input[type="file"][accept=".json,application/json"]').nth(1)
  const tmpWorkItemPayload = {
    work_items: [
      {
        id: 'WI-900',
        title: 'Provider Launch Check',
        problem: 'Verify native POST sends no custom headers.',
        acceptance_criteria: ['Native message field only'],
        scenarios: [{ id: 'baseline', recommendation: 'READY', reason: 'All green' }]
      }
    ]
  }
  await workItemInput.setInputFiles({
    name: 'work-items.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(tmpWorkItemPayload))
  })
  await page.locator('nav[aria-label="Workspace"]:visible').getByText('Workflows', { exact: true }).first().click()
  await page.getByRole('button', { name: 'Run workflow' }).click()
  await page.locator('#workflow-run-work-item').selectOption('WI-900')
  await page.locator('#workflow-run-scenario').selectOption('baseline')
  await page.getByText('Native form fields only (message, stream, background)').waitFor()
  assert.equal(postsToAgentOS.length, 0, 'Selecting work item/scenario must not trigger POST')
  await page.locator('#workflow-run-message').fill('Run native check')
  await page.getByRole('button', { name: 'Run once' }).click()
  await page.getByText('run-native-1').first().waitFor()
  assert.equal(postsToAgentOS.length, 1)
  assert.equal(postsToAgentOS[0].headers['x-agno-work-id'], undefined)
  assert.equal(postsToAgentOS[0].headers['x-agno-scenario-id'], undefined)

  // 8. Switch Experiments to Provider (unconfigured Langfuse on UI server) -> clean 503 message without breaking Native!
  await page.locator('nav[aria-label="Workspace"]:visible').getByText('Control Plane', { exact: true }).first().click()
  await page.getByLabel('Source for Experiments (Langfuse A/B)').selectOption('provider')
  await page.locator('nav[aria-label="Workspace"]:visible').getByText('Observe', { exact: true }).first().click()
  await page.getByRole('tab', { name: 'Evaluations' }).click()
  await page.getByRole('tab', { name: 'Langfuse A/B Comparison' }).click()
  await page.getByText('Langfuse provider is not configured on the UI server.').waitFor()
  await page.getByRole('tab', { name: 'AgentOS Evaluations' }).click()

  // 9. System -> Capabilities shows Provider & metadata sources inspector!
  await page.locator('nav[aria-label="Workspace"]:visible').getByText('System', { exact: true }).first().click()
  await page.getByRole('link', { name: 'Capabilities' }).click()
  await page.getByText('Provider & metadata sources').click()
  await page.getByText('Loaded manifest: example-os · rev defs-42').waitFor()

  // 10. 375px mobile viewport check on Control Plane (MetadataSourcesPanel).
  await page.setViewportSize({ width: 375, height: 844 })
  await page.goto(`${UI_ORIGIN}/?view=control`)
  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth)
  assert.ok(scrollWidth <= 375, `375px viewport overflow: scrollWidth=${scrollWidth}`)

  assert.equal(
    requestsToAgentOS.some((r) => r.path.startsWith('/factory/')),
    false,
    'Entire Native + Manifest + Provider browser run must make zero /factory/* requests'
  )
  assert.deepEqual(pageErrors, [], 'No uncaught page errors allowed')

  console.log(
    JSON.stringify(
      {
        status: 'PASS',
        agentOsRequests: requestsToAgentOS.length,
        factoryRequests: requestsToAgentOS.filter((r) => r.path.startsWith('/factory/')).length,
        workflowPosts: postsToAgentOS.length,
        mobileScrollWidth: scrollWidth,
        pageErrors: pageErrors.length
      },
      null,
      2
    )
  )
} finally {
  await browser.close()
  nativeServer.close()
}
