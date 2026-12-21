import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
const prod = process.argv.includes('--production')
const postgres = process.argv.includes('--postgres')
const bearer = process.argv.includes('--bearer')
const fixture = bearer || postgres || process.argv.includes('--fixture')
assert(!(postgres && bearer), 'Use --bearer and --postgres separately.')
const output = process.argv.includes('--regression')
  ? 'coverage/ui-native-05/' + (prod ? 'production/' : 'development/')
  : 'coverage/'
await mkdir(output, { recursive: true })
const { chromium } = createRequire(import.meta.url)('playwright-core')
const browser = await chromium.launch({ channel: 'chrome' })
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
const publicAccess = (prod || postgres) && !bearer
const api = postgres
  ? 'http://127.0.0.1:7818'
  : publicAccess
    ? 'http://127.0.0.1:7815'
    : fixture
      ? 'http://127.0.0.1:7817'
      : 'http://127.0.0.1:7814'
const origin = prod
  ? 'http://127.0.0.1:3215'
  : process.argv.includes('--isolated')
    ? 'http://127.0.0.1:3216'
    : 'http://127.0.0.1:3214'
const scenario = postgres ? 'postgres' : publicAccess ? 'public' : 'bearer'
const minimal = 'http://127.0.0.1:7816'
const imagePrefix = output + 'native-' + (fixture ? scenario + '-' : '')
const report = {
  browser: browser.version(),
  scenario,
  runs: [],
  data: {},
  checks: []
}
const safePath = (path) =>
  path
    .replace(/\/(agents|teams|workflows)\/[^/]+/, '/$1/{id}')
    .replace(/\/(traces|eval-runs)\/[^/]+/, '/$1/{id}')
    .replace(/\/sessions\/[^/]+/, '/sessions/{session_id}')
    .replace(/\/runs\/[^/]+/, '/runs/{run_id}')
const requestCounts = new Map()
const injectedResponses = new WeakSet()
const scenarios = new Map([
  [api, scenario],
  [minimal, 'minimal'],
  ['http://127.0.0.1:7851', 'partial-intercept'],
  ['http://127.0.0.1:7852', 'full-intercept']
])
page.on('response', (response) => {
  const { origin: server, pathname } = new URL(response.url())
  const profile = injectedResponses.has(response.request())
    ? 'directory-intercept'
    : scenarios.get(server)
  if (profile) {
    const key = [
      profile,
      response.request().method(),
      safePath(pathname),
      response.status()
    ].join(' ')
    requestCounts.set(key, (requestCounts.get(key) ?? 0) + 1)
  }
})
const paths = [],
  errors = [],
  posts = []
page.on('request', (r) => {
  const url = new URL(r.url())
  if (url.origin === api) {
    paths.push(url.pathname)
    if (publicAccess && r.headers().authorization)
      errors.push('Unexpected auth header')
    if (
      fixture &&
      !publicAccess &&
      !['/health', '/info'].includes(url.pathname) &&
      !r.headers().authorization?.startsWith('Bearer ')
    )
      errors.push('Missing authorization on a protected request')
    if (r.method() === 'POST') posts.push(url.pathname)
  }
})
page.on('pageerror', (e) => errors.push(e.name))
page.setDefaultTimeout(15000)
const click = (name) =>
  page.getByRole('button', { name, exact: true }).first().click()
const nav = (name) =>
  page
    .locator('nav[aria-label="Workspace"]:visible')
    .getByText(name, { exact: true })
    .first()
    .click()
const dialog = page.locator('dialog[open]')
async function connect(name, url, token, extensions = []) {
  await page.locator('.cp-title').getByText('Add AgentOS').click()
  await dialog.getByLabel('Connection name').fill(name)
  await dialog.getByLabel('AgentOS URL').fill(url)
  if (token) await dialog.locator('input[type=password]').fill(token)
  else await dialog.getByLabel(/Connect without/).check()
  if (extensions.length) {
    await dialog.locator('summary').click()
    for (const key of extensions)
      await dialog.getByLabel('/factory/' + key, { exact: true }).check()
  }
  await click('Save & switch')
  await dialog.waitFor({ state: 'hidden' })
}
async function run(path, event, send, target = api) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) => r.url() === target + path && r.request().method() === 'POST',
      { timeout: 30000 }
    ),
    send()
  ])
  const body = await response.text()
  const events = [...body.matchAll(/"event"\s*:\s*"([A-Za-z]+)"/g)].map(
    (x) => x[1]
  )
  const id = body.match(/"run_id"\s*:\s*"([a-f0-9-]+)"/)?.[1]
  const session = body.match(/"session_id"\s*:\s*"([a-f0-9-]+)"/)?.[1]
  console.log(path, response.status(), event, events.includes(event))
  assert.equal(response.status(), 200)
  assert(events.includes(event))
  assert(!events.some((name) => /(Error|Failed|Cancelled)$/.test(name)))
  assert(id && session)
  if (fixture) {
    assert(body.includes('Hello from the local model.'))
    assert.match(response.headers()['content-type'], /^text\/event-stream/)
    const frames = body
      .split('\n')
      .filter((l) => l.startsWith('data:'))
      .map((l) => JSON.parse(l.slice(5)))
    const start = event.replace('Completed', 'Started')
    const lifecycle = frames.filter(
      (e) => e.run_id === id && (e.event === start || e.event === event)
    )
    assert.deepEqual(
      lifecycle.map((e) => e.event),
      [start, event]
    )
    assert(lifecycle.every((e) => e.session_id === session))
    report.runs.push({
      target: target === minimal ? 'minimal' : scenario,
      path: safePath(path),
      stream: [start, event],
      fixedReply: true
    })
  }
  return { id, session }
}

function verifySavedRun(record, run, field, component) {
  assert.equal(record.run_id, run.id)
  if (record.session_id) assert.equal(record.session_id, run.session)
  assert.equal(record[field], component)
  assert.equal(record.status, 'COMPLETED')
  Object.assign(report.runs.at(-1), {
    componentMatches: true,
    historyRunMatches: true,
    sessionIdInDetail: !!record.session_id,
    persistedStatus: record.status
  })
}

async function verifyFixture(target, publicMode) {
  const info = await (
    await fetch(target + '/info', { redirect: 'error' })
  ).json()
  assert.equal(info.agno_version, '3.2.1')
  const check = await fetch(target + '/config', { redirect: 'error' })
  assert.equal(check.status, publicMode ? 200 : 401)
  const agents = await (
    await fetch(target + '/agents', {
      redirect: 'error',
      headers: publicMode
        ? {}
        : { Authorization: 'Bearer native-example-local' }
    })
  ).json()
  assert(
    agents.some(
      (a) =>
        a.id === 'writer' &&
        a.model?.provider === 'Offline' &&
        a.model?.model === (postgres ? 'local-reply-pg' : 'local-reply')
    )
  )
  return {
    version: info.agno_version,
    anonymousConfig: check.status,
    model: 'Offline'
  }
}

// Development mode can cancel an effect after headers arrive. Match the
// completed request so an aborted response cannot stand in for the UI data.
async function read(path, open) {
  const [request] = await Promise.all([
    page.waitForEvent(
      'requestfinished',
      (r) => r.url().split('?')[0] === api + path && r.method() === 'GET'
    ),
    open()
  ])
  const response = await request.response()
  assert.equal(response.status(), 200)
  const result = await response.json()
  if (
    [
      '/metrics',
      '/memories',
      '/eval-runs',
      '/knowledge/content',
      '/traces'
    ].includes(path)
  )
    report.data[path] = result.data?.length ?? result.metrics?.length
  console.log(
    'GET',
    safePath(path),
    response.status(),
    result.data?.length ?? result.metrics?.length ?? ''
  )
  return result
}

async function checkData() {
  const memory = await read('/memories', () => nav('Data'))
  assert.equal(memory.data.length, postgres ? 1 : 0)
  await page
    .getByText(postgres ? /Sample memory for Writer/ : /No Memory records/)
    .first()
    .waitFor()
  if (postgres) {
    await read('/knowledge/config', () => click('Knowledge'))
    const contents = await read('/knowledge/content', () =>
      page
        .getByLabel('Knowledge views')
        .getByText(/^content$/i)
        .click()
    )
    assert.equal(contents.data.length, 1)
    await page.getByText('Local guide', { exact: true }).first().waitFor()
    await page.screenshot({ path: output + 'native-knowledge.png' })
  }
  const traces = await read('/traces', () => nav('Observe'))
  if (postgres && process.argv.includes('--runs')) {
    assert(traces.data.length > 0)
    const id = traces.data[0].trace_id
    assert(id)
    await read('/traces/' + id, () =>
      page.getByTitle(id, { exact: true }).first().click()
    )
    await page
      .getByLabel('Trace details')
      .getByText(id, { exact: true })
      .first()
      .waitFor()
    await page.screenshot({
      path: output + 'native-traces.png',
      mask: [
        page.getByText(/Session [0-9]{10,}/),
        page.getByText(/Say hello in five words/),
        page.getByText(
          /\b(?:[a-f0-9]{32}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\b/i
        )
      ],
      maskColor: '#e4eaf4'
    })
  }
  const metrics = await read('/metrics', () =>
    page.getByText('Metrics', { exact: true }).first().click()
  )
  assert(Array.isArray(metrics.metrics))
  const evals = await read('/eval-runs', () =>
    page.getByText('Evaluations', { exact: true }).first().click()
  )
  assert.equal(evals.data.length, postgres ? 1 : 0)
  await page
    .getByText(postgres ? /Sample reliability/ : /No native evaluation runs/)
    .first()
    .waitFor()
  assert(!paths.some((p) => p.startsWith('/factory/')))
  console.log('Native Data and Observe passed', scenario)
}
try {
  if (fixture) report.service = await verifyFixture(api, publicAccess)
  await page.goto(origin + '/?view=control', { timeout: 90000 })
  await connect('Example', api, publicAccess ? null : 'native-example-local')
  await nav('Agents')
  const writer = page.getByText('Writer', { exact: true }).first()
  await writer.waitFor()
  assert(paths.includes('/agents'))
  await nav('Workflows')
  await page.waitForURL(/factory_id=draft/)
  await nav('Agents')
  await writer.waitFor()
  await click('Teams')
  const member = page
    .locator('[aria-label="Selected component"] button')
    .filter({ hasText: 'Writer' })
  await member.click()
  await click('Back to Editors')
  await member.waitFor()
  await page.goBack()
  await writer.waitFor()
  await page.setViewportSize({ width: 375, height: 812 })
  await page.getByLabel('Search agents by name, ID or model').focus()
  await page.keyboard.type('Writer')
  await page.keyboard.press('Tab')
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth
    )
  )
  await page
    .locator('aside button')
    .filter({ hasText: 'Writer' })
    .first()
    .waitFor()
  await page
    .getByText('Loading component details', { exact: true })
    .waitFor({ state: 'hidden' })
  await page.screenshot({ path: imagePrefix + 'mobile.png' })
  await page.setViewportSize({ width: 1440, height: 960 })
  for (const name of [
    'Overview',
    'Tools',
    'Data',
    'Observe',
    'System',
    'Control Plane',
    'Runs',
    'Chat',
    'Workflows'
  ]) {
    await nav(name)
    await page.waitForTimeout(450)
  }
  await page.getByText('Compose', { exact: true }).last().waitFor()
  await page.waitForTimeout(650)
  assert.equal(await page.getByText(/This run link needs a session/).count(), 0)
  await page.screenshot({ path: imagePrefix + 'workflow.png' })
  await click('Run workflow')
  await page
    .getByPlaceholder(/Describe the work item/)
    .fill('Say hello in five words.')
  if (process.argv.includes('--runs')) {
    const details = []
    const observeDetail = (response) => {
      const url = new URL(response.url())
      if (
        url.origin === api &&
        /^\/sessions\/[^/]+\/runs\/[^/]+$/.test(url.pathname)
      )
        details.push(response)
    }
    page.on('response', observeDetail)
    const workflow = await run(
      '/workflows/draft/runs',
      'WorkflowCompleted',
      () => click('Run once')
    )
    if (fixture) {
      const matches = (r) =>
        new URL(r.url()).pathname ===
        '/sessions/' + workflow.session + '/runs/' + workflow.id
      const detail =
        details.find(matches) ?? (await page.waitForResponse(matches))
      assert.equal(
        detail.status(),
        200,
        'New workflow detail was read before it was saved'
      )
      const record = await detail.json()
      verifySavedRun(record, workflow, 'workflow_id', 'draft')
      console.log('Workflow detail matched the completed root run')
    }
    page.off('response', observeDetail)
    await page.keyboard.press('Escape')
    for (const [kind, id] of [
      ['agents', 'writer'],
      ['teams', 'editors']
    ]) {
      await nav('Agents')
      if (kind === 'teams') await click('Teams')
      await page.getByText('Open Chat', { exact: true }).first().click()
      const input = page.getByPlaceholder(/Write a message/)
      const label = fixture
        ? 'Session ' + Date.now()
        : 'Say hello in five words.'
      await input.fill(label)
      const result = await run(
        '/' + kind + '/' + id + '/runs',
        kind === 'teams' ? 'TeamRunCompleted' : 'RunCompleted',
        () => input.press('Enter')
      )
      await page.waitForURL(
        (url) => url.searchParams.get('session') === result.session
      )
      if (fixture)
        await page
          .getByText('Hello from the local model.', { exact: true })
          .first()
          .waitFor()
      await click('New Chat')
      await page.waitForURL((url) => !url.searchParams.has('session'))
      const sessions = page.locator(
        'button[title]:has(+ button[aria-label^="Delete session"])'
      )
      const reopen = fixture
        ? sessions.filter({ hasText: label })
        : sessions.first()
      const history = await read('/sessions/' + result.session + '/runs', () =>
        reopen.click()
      )
      if (fixture) {
        assert(history.some((entry) => entry.run_id === result.id))
        await page.waitForURL(
          (url) => url.searchParams.get('session') === result.session
        )
        report.runs.at(-1).reopenedSession = true
      }
      await nav('Runs')
      const selects = page.locator('[aria-label="Run history filters"] select')
      await selects.nth(0).selectOption(kind.slice(0, -1))
      await selects.nth(1).selectOption(id)
      const record = await read(
        '/sessions/' + result.session + '/runs/' + result.id,
        async () => {
          await page
            .locator('button')
            .filter({ hasText: result.session })
            .first()
            .click()
          await page
            .locator('button')
            .filter({ hasText: result.id })
            .first()
            .click()
        }
      )
      assert.equal(record.run_id, result.id)
      if (fixture)
        verifySavedRun(
          record,
          result,
          kind === 'teams' ? 'team_id' : 'agent_id',
          id
        )
      if (fixture && !record.session_id) {
        const compare = page.getByRole('button', {
          name: 'Compare runs',
          exact: true
        })
        await compare.waitFor()
        assert(await compare.isDisabled())
        report.runs.at(-1).unverifiedComparisonDisabled = true
        await page
          .getByText(
            /Select a database above to compare|Comparison requires a parent run/
          )
          .waitFor()
        console.log(kind, 'missing session_id, comparison disabled')
      }
    }
    assert.equal(posts.length, 3)
  } else await page.keyboard.press('Escape')
  assert(!paths.includes('/agents/draft'))
  assert(!paths.some((p) => p.startsWith('/factory/')))
  console.log('Native navigation passed', paths.length, 'requests')
  report.checks.push(
    'Ten workspaces',
    '375 px keyboard and width',
    'Team member and return'
  )
  if (postgres || (fixture && process.argv.includes('--data')))
    await checkData()
  if (process.argv.includes('--workspaces')) {
    await nav('Control Plane')
    await page.keyboard.press('Control+k')
    const search = page.getByPlaceholder('Search by name or ID')
    await search.fill('Writer')
    await page
      .locator('dialog[open]')
      .getByText(/Writer/)
      .first()
      .waitFor()
    await page.keyboard.press('Escape')
    await nav('Control Plane')
    await click('Operations')
    await page.getByText('Active deployment', { exact: true }).first().waitFor()
    await click('Configuration Diff')
    await click('Capture & keep A')
    await click('Capture B')
    await page.getByText('Clear B', { exact: true }).waitFor()
    await nav('Runs')
    await page
      .locator('[aria-label="Run history filters"] select')
      .first()
      .selectOption('agent')
    await page
      .locator('[aria-label="Run history filters"] select')
      .nth(1)
      .selectOption('writer')
    await page
      .locator('[aria-label="Run history filters"] select')
      .nth(2)
      .selectOption({ index: 1 })
    await page.waitForURL(
      (url) =>
        url.searchParams.get('component_id') === 'writer' &&
        !!url.searchParams.get('db_id')
    )
    await page.waitForTimeout(850)
    await click('Save view')
    await page.getByLabel('View name').fill('Writer runs')
    await click('Save')
    await page.getByText('Writer runs', { exact: true }).first().waitFor()
    const savedDb = new URL(page.url()).searchParams.get('db_id')
    await page.keyboard.press('Escape')
    await nav('Overview')
    await page
      .getByText('Registered components', { exact: true })
      .first()
      .waitFor()
    await click('My views')
    await page
      .locator('article')
      .filter({ hasText: 'Writer runs' })
      .getByRole('button', { name: 'Open', exact: true })
      .press('Enter')
    await page.waitForURL(
      ({ searchParams: params }) =>
        params.get('view') === 'runs' &&
        params.get('session_type') === 'agent' &&
        params.get('component_id') === 'writer' &&
        params.get('db_id') === savedDb
    )
    await page.getByLabel('Run history filters').waitFor()
    assert.deepEqual(errors, [])
    console.log(
      'Search, Operations, two snapshots and saved view restore passed'
    )
    report.checks.push(
      'Search',
      'Operations',
      'Configuration snapshots',
      'Saved and restored Runs view'
    )

    await page.keyboard.press('Escape')
    assert(!paths.some((p) => p.startsWith('/factory/')))
  }
  if (process.argv.includes('--faults')) {
    await nav('Agents')
    await writer.waitFor()
    await page.route(api + '/teams', (route) => {
      injectedResponses.add(route.request())
      return route.fulfill({ status: 503, json: {} })
    })
    await click('Teams')
    await page.getByText(/503/).first().waitFor()
    await page.unroute(api + '/teams')
    await page.route(api + '/teams', (route) => {
      injectedResponses.add(route.request())
      return route.fulfill({ json: [] })
    })
    await click('Retry')
    await page.getByText(/no registered teams/).waitFor()
    await page.unroute(api + '/teams')
    await nav('Control Plane')
    const partial = 'http://127.0.0.1:7851'
    const full = 'http://127.0.0.1:7852'
    const extensions = [
      'agents',
      'teams',
      'workflows',
      'catalog',
      'revision',
      'work-items',
      'experiments'
    ]
    const seen = []
    let fault = 403
    let missing = ''
    const withdrawn = new Set()
    for (const target of [partial, full]) {
      await page.route(target + '/**', async (route) => {
        const path = new URL(route.request().url()).pathname
        if (route.request().method() !== 'GET')
          errors.push('Unexpected write during discovery')
        const json = (data) => route.fulfill({ json: data })
        if (path === '/health') return json({ status: 'ok' })
        if (path === '/info') return json({ agno_version: 'test' })
        const agents = [{ id: 'alpha', name: 'Alpha' }],
          teams = [{ id: 'beta', name: 'Beta' }],
          workflows = [{ id: 'flow', name: 'Flow' }]
        if (path === '/config') return json({ agents, teams, workflows })
        if (path === '/agents') return json(agents)
        if (path === '/teams') return json(teams)
        if (path === '/workflows') return json(workflows)
        if (path === '/agents/alpha') return json(agents[0])
        if (path === '/teams/beta') return json(teams[0])
        if (path === '/workflows/flow')
          return json({
            ...workflows[0],
            steps: [{ type: 'step', name: 'Native step' }]
          })
        if (path.startsWith('/factory/')) {
          seen.push(path)
          if (path === '/factory/' + missing) {
            withdrawn.add(path.split('/')[2])
            return route.fulfill({ status: 404, json: {} })
          }
          if (path === '/factory/catalog')
            return json({
              skills: [{ id: 'sample', description: 'Sample', agents: [] }]
            })
          if (target === partial) errors.push('Unexpected partial extension')
          if (path === '/factory/revision') return json({ revision: 'v1' })
          if (path === '/factory/work-items') return json({ work_items: [] })
          if (path === '/factory/workflows/flow') {
            await new Promise((resolve) => setTimeout(resolve, 2500))
            return json({
              id: 'flow',
              steps: [{ name: 'Extra step', type: 'agent', ref: 'alpha' }]
            })
          }
          if (path === '/factory/agents/alpha') {
            if (fault === 408) {
              await new Promise((resolve) => setTimeout(resolve, 16500))
              return route.abort()
            }
            if (fault === 200) return json({ skills: {} })
            if (fault === 404) withdrawn.add('agents')
            if (fault) return route.fulfill({ status: fault, json: {} })
            return json({ id: 'alpha', skills: [], summary: 'Extra agent' })
          }
          if (path === '/factory/teams/beta')
            return json({ id: 'beta', members: [], instructions: 'Example' })
          if (path === '/factory/experiments/runs')
            return json({ data: [], meta: { dataset_count: 0 } })
        }
        return route.fulfill({ status: 404, json: {} })
      })
    }
    await connect('Partial', partial, 'example-profile-one', ['catalog'])
    await nav('Agents')
    await page.getByText('Alpha', { exact: true }).first().waitFor()
    await nav('Tools')
    await click('Skills')
    await page.getByText('sample', { exact: true }).first().waitFor()
    assert.deepEqual([...new Set(seen)], ['/factory/catalog'])
    await nav('Control Plane')
    await connect('Full', full, 'example-profile-two', extensions)
    await nav('Agents')
    const panel = page.locator('[aria-label="Selected component"]')
    for (const [next, message] of [
      [404, /403/],
      [503, /not found/],
      [200, /503/],
      [408, /Invalid Factory/],
      [0, /timed out/]
    ]) {
      await panel.getByText(message).first().waitFor({ timeout: 20000 })
      await panel.getByText('Open Chat', { exact: true }).waitFor()
      fault = next
      await panel.getByText('Retry', { exact: true }).first().click()
    }
    await panel.getByText('Extra agent', { exact: true }).waitFor()
    missing = 'teams/beta'
    await click('Teams')
    await panel
      .getByText(/not found/)
      .first()
      .waitFor()
    await panel.getByText('Open Chat', { exact: true }).waitFor()
    missing = ''
    await panel.getByText('Retry', { exact: true }).first().click()
    await panel.getByText('Team instructions').waitFor()
    missing = 'workflows/flow'
    await nav('Workflows')
    await page
      .getByText('Native step', { exact: true })
      .last()
      .waitFor({ timeout: 2000 })
    await page.getByText(/workflow definition was not found/i).waitFor()
    missing = ''
    await click('Retry details')
    await page
      .getByText('Native step', { exact: true })
      .last()
      .waitFor({ timeout: 2000 })
    await page.getByText('Extra step', { exact: true }).last().waitFor()
    missing = 'work-items'
    await click('Run workflow')
    await page.getByText(/continue with a manually entered message/).waitFor()
    const manual = page.getByPlaceholder(/Describe the work item/)
    await manual.fill('Local draft')
    missing = ''
    await click('Retry')
    await page.getByText(/No local work item fixtures/).waitFor()
    assert.equal(await manual.inputValue(), 'Local draft')
    await manual.clear()
    await click('Close')
    missing = 'catalog'
    await nav('Tools')
    await click('Skills')
    await page.getByText(/Factory skill catalog was not found/).waitFor()
    await page.getByText('Models', { exact: true }).first().waitFor()
    missing = ''
    await click('Retry')
    await page.getByText('sample', { exact: true }).first().waitFor()
    missing = 'revision'
    await nav('System')
    await page.getByText(/definition revision \(404\)/).waitFor()
    await page.getByText('Registered components', { exact: true }).waitFor()
    missing = ''
    await page
      .locator('section')
      .filter({ hasText: 'Factory registry snapshot' })
      .last()
      .getByText('Retry', { exact: true })
      .click()
    await page.getByText('Revision v1', { exact: true }).waitFor()
    missing = 'experiments/runs'
    await nav('Observe')
    await page.getByText('Evaluations', { exact: true }).first().click()
    await page
      .getByText('Langfuse A/B Comparison', { exact: true })
      .first()
      .click()
    await page.getByText(/experiment runs was not found/).waitFor()
    await page.getByText('Evaluations', { exact: true }).first().waitFor()
    missing = ''
    await click('Retry')
    await page.getByText(/0 matching runs/).waitFor()
    assert.deepEqual(withdrawn, new Set(extensions))
    for (const key of extensions)
      assert(
        seen.some((p) => p.startsWith('/factory/' + key)),
        key
      )
    await nav('Agents')
    await panel.getByText('Extra agent', { exact: true }).waitFor()
    fault = 401
    await click('Teams')
    await panel.getByText('Team instructions').waitFor()
    await page
      .getByRole('group', { name: 'Component type' })
      .getByText('Agents')
      .click()
    await page
      .locator('.agent-ui-connection')
      .getByText(/Token rejected/)
      .waitFor()
    await nav('Control Plane')
    await page
      .locator('.cp-row')
      .filter({ hasText: 'Example' })
      .getByText('Switch', { exact: true })
      .click()
    await nav('Agents')
    await writer.waitFor()
    assert(!paths.some((p) => p.startsWith('/factory/')))
    console.log('Partial, full, fault and switch checks passed')
    report.intercepts = {
      profiles: ['partial-intercept', 'full-intercept', 'directory-intercept'],
      extensionWithdrawals: [...withdrawn].sort()
    }
  }
  await nav('Agents')
  await writer.waitFor()
  await page
    .locator('aside button')
    .filter({ hasText: 'Writer' })
    .first()
    .click()
  await page.waitForURL(/factory_id=writer/)
  await page.reload()
  await page
    .locator('.cp-panel')
    .getByText('Add token', { exact: true })
    .click()
  if (publicAccess) await dialog.getByLabel(/Connect without/).check()
  else await dialog.locator('input[type=password]').fill('native-example-local')
  await dialog.getByLabel(/Open the bookmarked/).check()
  await click('Save changes')
  await writer.waitFor()
  assert.equal(new URL(page.url()).searchParams.get('factory_id'), 'writer')
  report.checks.push('Bookmark after reauthentication')
  if (fixture && !postgres) {
    report.minimal = await verifyFixture(minimal, true)
    const requests = []
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (url.origin !== minimal) return
      if (request.headers().authorization)
        errors.push('Unexpected minimal auth')
      requests.push(request.method() + ' ' + safePath(url.pathname))
    })
    await nav('Control Plane')
    await connect('Minimal', minimal, null)
    await nav('Agents')
    await writer.waitFor()
    await click('Teams')
    await page.getByText(/no registered teams/).waitFor()
    await page
      .getByRole('group', { name: 'Component type' })
      .getByText('Agents')
      .click()
    await page.getByText('Open Chat', { exact: true }).first().click()
    const input = page.getByPlaceholder(/Write a message/)
    await input.waitFor()
    await page.getByText(/Live chat is available/).waitFor()
    if (process.argv.includes('--runs')) {
      await input.fill('Test live chat')
      await run(
        '/agents/writer/runs',
        'RunCompleted',
        () => input.press('Enter'),
        minimal
      )
      await page
        .getByText('Hello from the local model.', { exact: true })
        .waitFor()
      assert.equal(
        await page.getByRole('link', { name: /^View run / }).count(),
        0
      )
      assert.deepEqual(
        requests.filter((request) => request.startsWith('POST')),
        ['POST /agents/{id}/runs']
      )
    }
    await page.screenshot({
      path: imagePrefix + 'minimal.png',
      mask: [page.getByText('Test live chat', { exact: true })],
      maskColor: '#e4eaf4'
    })
    if (process.argv.includes('--runs')) {
      await page.reload()
      await page
        .locator('.cp-panel')
        .getByText('Add token', { exact: true })
        .first()
        .click()
      await dialog.getByLabel(/Connect without/).check()
      await dialog.getByLabel(/Open the bookmarked/).check()
      await click('Save changes')
      await page.getByText(/This conversation cannot be restored/).waitFor()
      await click('New Chat')
      await input.waitFor()
      assert.equal(
        await page
          .getByText('Hello from the local model.', { exact: true })
          .count(),
        0
      )
    }
    assert(!requests.some((r) => / \/(?:factory|sessions)\b/.test(r)))
    console.log('Minimal, empty team list and live chat availability passed')
    report.checks.push(
      'Empty Teams',
      'Live Chat without storage',
      'No session reads without storage'
    )
  }
  assert.deepEqual(errors, [])
  assert(!paths.some((p) => p.startsWith('/factory/')))
  if (fixture)
    await writeFile(
      imagePrefix + 'summary.json',
      JSON.stringify(
        {
          ...report,
          nativeFactoryRequests: 0,
          primaryPosts: posts.length
        },
        null,
        2
      ) + '\n'
    )
} catch (error) {
  console.log(paths.slice(-8).map(safePath))
  throw error
} finally {
  await browser.close()
  await writeFile(
    output + 'native-' + scenario + '-requests.json',
    JSON.stringify(Object.fromEntries([...requestCounts].sort()), null, 2) +
      '\n'
  )
}
