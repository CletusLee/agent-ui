// NODE_PATH=coverage/qa/node_modules node --experimental-strip-types tests/capability-ui-matrix.mjs
// Optional positional arguments restrict checks to registry keys, e.g. knowledgeSearch.
// --retest [keys] reruns selected (default failed) groups on the same build.
// Run against a local Direct production build. Only the QA host is intercepted.
import { createRequire } from 'node:module'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { registry, keys, operation } from '../src/control/capabilities.ts'
import { reply } from './capability-ui-fixture.mjs'

const { chromium } = createRequire(import.meta.url)('playwright-core')
const host = 'http://127.0.0.1:7856'
const origin = 'http://127.0.0.1:3215'
const directory = 'coverage/capability-ui'
const extensions = [
  ...new Set(
    Object.values(registry)
      .map((item) => item.extension)
      .filter(Boolean)
  )
]
const scenarios = ['success', 'restricted', 'unsupported']
const runRoute =
  'runs&session_type=workflow&component_id=qa-workflow&db_id=sample&session_id=qa-session&run_id=qa-run'
const traceRoute = 'observability&observability_view=traces&db_id=sample'
const knowledgeRoute = 'data&data_type=knowledge&db_id=sample'
const fileRoute = 'data&data_type=filesystem'
const evaluationRoute = 'observability&observability_view=evals&db_id=sample'
const workflowRoute = 'workflows&factory_kind=workflow&factory_id=qa-workflow'
const agentRoute = 'agents&factory_kind=agent&factory_id=qa-agent'
const teamRoute = 'agents&factory_kind=team&factory_id=qa-team'
const experimentRoute = evaluationRoute + '&eval_source=experiments'
const inspect = 'system&system_section=capabilities'
const previous = process.argv.includes('--retest')
  ? JSON.parse(await readFile(directory + '/report.json', 'utf8'))
  : null
const requested = process.argv.slice(2).filter((value) => value !== '--retest')
const selected =
  previous && !requested.length
    ? keys.filter((key) => previous.results[key].result !== 'pass')
    : requested
if (previous) assert(selected.length, 'No failed groups to retry')
const groups = []
function group(route, features, action = 'Open view') {
  groups.push({ route, keys: features.split(' '), action })
}
group(
  'system&system_section=management',
  'health info config components serviceAccounts',
  'Open deployment and management route checks'
)
group(
  'system&system_section=approvals',
  'approvals schedules queue jobs registry',
  'Open operational lists'
)
group('system&system_section=schedules', 'scheduleHistory', 'View history')
group(agentRoute, 'agents', 'Open agent directory')
group(teamRoute, 'teams', 'Open team directory')
group(agentRoute, 'agentDetail factoryAgents', 'Select agent')
group(teamRoute, 'teamDetail factoryTeams', 'Select team')
group(workflowRoute, 'workflows', 'Open workflow directory')
group(
  workflowRoute,
  'workflowDetail factoryWorkflows revision',
  'Open workflow graph'
)
group('chat&agent=qa-agent', 'agentRun', 'Send agent message')
group('chat&team=qa-team', 'teamRun', 'Send team message')
group(workflowRoute, 'workflowRun', 'Run once')
group(workflowRoute, 'work-items', 'Open launcher')
group(runRoute, 'sessions', 'Open session list')
group('overview&overview_db=sample', 'previews', 'Open session previews')
group(runRoute, 'history', 'Open session history')
group(runRoute, 'runDetail compactions', 'Inspect session and run')
group(runRoute, 'compare', 'Compare runs')
group(
  'system&system_section=integrations',
  'models',
  'Read fallback models and open Tools'
)
group('tools&catalog=skills', 'catalog', 'Open skills')
group('data&data_type=memory&db_id=sample', 'memories')
group('data&data_type=learnings&db_id=sample', 'learnings')
group(knowledgeRoute + '&knowledge_view=configuration', 'knowledge')
group(knowledgeRoute + '&knowledge_view=content', 'knowledgeContent')
group(
  knowledgeRoute + '&knowledge_view=search',
  'knowledgeSearch',
  'Search knowledge'
)
group(fileRoute, 'files fileList fileSearch', 'Browse, list and search files')
group(fileRoute, 'fileContent', 'Preview file')
group(traceRoute, 'traces', 'Open traces')
group(traceRoute, 'traceStats', 'Open session statistics')
group(traceRoute + '&trace_id=qa-trace', 'traceDetail', 'Inspect trace')
group(
  'observability&observability_view=metrics&db_id=sample',
  'metrics',
  'Open daily metrics'
)
group(
  'observability&observability_view=metrics&db_id=sample',
  'osMetrics',
  'Open OS metrics'
)
group(evaluationRoute + '&eval_source=native', 'evaluations')
group(
  evaluationRoute + '&eval_source=native&eval_run_id=qa-evaluation',
  'evaluationDetail',
  'Inspect evaluation'
)
group(experimentRoute, 'experiments')
group(
  experimentRoute + '&experiment_a=qa-experiment',
  'experimentDetail',
  'Inspect experiment A'
)
assert.deepEqual(groups.flatMap((g) => g.keys).sort(), [...keys].sort())
assert(selected.every((key) => keys.includes(key)))
const results = {}
const queue = []
for (const g of groups) {
  const targets = previous
    ? g.keys.some((key) => selected.includes(key))
      ? g.keys
      : []
    : g.keys.filter((key) => !selected.length || selected.includes(key))
  if (!targets.length) continue
  for (const key of targets)
    results[key] = {
      ...registry[key],
      entry: '/?view=' + g.route,
      action: g.action,
      screenshots: targets[0] + '-{success,unsupported}-{1440,375}.png',
      scenarios: {}
    }
  const modes = targets.includes('compare')
    ? ['success', 'unverified']
    : targets.includes('knowledgeSearch')
      ? [...scenarios, 'invalid']
      : targets.includes('models')
        ? [...scenarios, 'configured', 'configOnly']
        : scenarios
  for (const mode of modes) queue.push({ ...g, targets, mode })
}
const labels = {
  success: 'Available',
  restricted: 'Restricted',
  unsupported: 'Unsupported',
  invalid: 'Error',
  unverified: 'Unknown',
  configured: 'Unsupported',
  configOnly: 'Unknown'
}
const browser = await chromium.launch({ channel: 'chrome' })
await mkdir(directory, { recursive: true })
const button = (page, name) =>
  page.getByRole('button', { name, exact: true }).first()
const elapsed = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(fn, ms = 3000) {
  const deadline = Date.now() + ms
  do {
    if (await fn()) return true
    await elapsed(60)
  } while (Date.now() < deadline)
  return false
}
async function enter(page, route) {
  // Follow a same-document deep link without erasing the connection-scoped
  // evidence, as a full page reload would. No store or React internals.
  await page.evaluate(
    (target) => window.history.pushState(null, '', '/?view=' + target),
    route
  )
  if (route === inspect) await page.locator('#capabilities').waitFor()
  else await page.locator('#capabilities').waitFor({ state: 'hidden' })
}
async function connect(page) {
  await page.goto(origin + '/?view=control', { timeout: 30000 })
  await page.locator('.cp-title').getByText('Add AgentOS').click()
  const dialog = page.locator('dialog[open]')
  await dialog.getByLabel('Connection name').fill('Matrix')
  await dialog.getByLabel('AgentOS URL').fill(host)
  await dialog.getByLabel(/Connect without/).check()
  await dialog.locator('summary').click()
  for (const ext of extensions)
    await dialog.getByLabel('/factory/' + ext, { exact: true }).check()
  await button(page, 'Save & switch').click()
  await dialog.waitFor({ state: 'hidden' })
  await enter(page, inspect)
}
async function activate(page, g, seen, setConfigured) {
  const click = (name) => button(page, name).click()
  switch (g.action) {
    case 'Read fallback models and open Tools':
      assert(
        await until(() =>
          seen.includes(g.mode === 'configOnly' ? 'config' : 'models')
        )
      )
      await elapsed(240)
      if (g.mode === 'configured') setConfigured()
      await enter(page, 'tools&catalog=models')
      await page.getByRole('navigation', { name: 'Catalog type' }).waitFor()
      break
    case 'View history':
      await click('View history')
      break
    case 'Send agent message':
    case 'Send team message': {
      const input = page.getByPlaceholder(/Write a message/)
      await input.fill('Offline sample')
      await input.press('Enter')
      break
    }
    case 'Run once':
      await click('Run workflow')
      await page
        .getByPlaceholder(/Describe the work item/)
        .fill('Offline sample')
      await click('Run once')
      break
    case 'Open launcher':
      await click('Run workflow')
      await page
        .getByPlaceholder(/Describe the work item/)
        .fill('Offline sample')
      assert(await button(page, 'Run once').isEnabled())
      break
    case 'Compare runs': {
      const compare = button(page, 'Compare runs')
      await compare.waitFor()
      if (g.mode === 'unverified') {
        assert(await compare.isDisabled())
        await page.getByText(/Comparison requires a parent run/).waitFor()
      } else {
        await compare.click()
        await page.getByLabel('Baseline session').selectOption('qa-session')
        await page.getByLabel('Baseline run').selectOption('qa-baseline')
        await page.getByText('View run A', { exact: true }).waitFor()
      }
      seen.push('compare')
      break
    }
    case 'Search knowledge':
      await page.getByPlaceholder(/Ask a question/).fill('Offline lookup')
      await click('Search knowledge')
      if (g.mode === 'success')
        await page
          .getByText('No matching Knowledge results were returned.')
          .waitFor()
      if (g.mode === 'invalid')
        await page
          .getByText('AgentOS returned an invalid record list.')
          .waitFor()
      break
    case 'Browse, list and search files':
    case 'Preview file':
      await page.getByLabel('Scope type').selectOption('namespace')
      await page.getByPlaceholder('File System namespace').fill('sample')
      await page.getByPlaceholder('Optional filter').fill('matrix')
      await click('Browse entries')
      if (g.action === 'Preview file')
        await page.getByText('matrix.txt', { exact: true }).first().click()
      else {
        await click('List files')
        await click('Search files')
      }
      break
  }
}
const searchTerms = {
  agents: 'MatrixAgent',
  teams: 'MatrixTeam',
  agentDetail: 'MatrixTool',
  teamDetail: 'MatrixTeamTool',
  workflows: 'MatrixWorkflow',
  models: 'MatrixModel',
  catalog: 'qa-skill',
  sessions: 'qa-session',
  history: 'qa-run',
  traces: 'qa-trace',
  runDetail: 'Find Run ID',
  traceDetail: 'Find Trace ID'
}
async function search(page, key) {
  const term = searchTerms[key]
  if (!term) return 'not applicable'
  await page.keyboard.press('Control+k')
  const input = page.getByLabel('Search by name or ID')
  await input.fill(term.startsWith('Find ') ? 'qa-record' : term)
  const match = term.startsWith('Find ')
    ? button(page, term)
    : page
        .locator('#global-search-results strong')
        .filter({ hasText: term })
        .first()
  const present = await until(() => match.isVisible(), 300)
  await page.keyboard.press('Escape')
  await input.waitFor({ state: 'hidden' })
  return present ? 'visible' : 'hidden'
}
const workspaceTerms = {
  system: 'System',
  overview: 'Overview',
  chat: 'Chat',
  agents: 'Agents',
  workflows: 'Workflows',
  runs: 'Runs',
  tools: 'Tools',
  data: 'Data',
  observability: 'Observe'
}
async function workspaceCheck(page, g) {
  const hidden = g.mode === 'unsupported' && g.targets.includes('workflows')
  const view = g.targets.includes('models') ? 'tools' : g.route.split('&')[0]
  const term =
    g.mode === 'unsupported' && g.targets.includes('agents')
      ? 'Teams'
      : workspaceTerms[view]
  const pattern = new RegExp(
    view === 'runs' ? '^(Sessions and runs|Runs)$' : '^' + term + '(\\b|$)',
    'i'
  )
  const nav = page
    .locator('nav[aria-label="Workspace"]:visible')
    .getByRole('button', { name: pattern })
    .first()
  const result = {}
  for (const width of [375, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await page.locator('nav[aria-label="Workspace"]:visible').first().waitFor()
    result[width] = (await nav.isVisible()) && (await nav.isEnabled())
  }
  await page.keyboard.press('Control+k')
  const input = page.getByLabel('Search by name or ID')
  await input.fill(term)
  const option = page
    .locator('#global-search-results [role=option]')
    .filter({ hasText: 'Workspace' })
    .locator('strong')
    .filter({ hasText: pattern })
    .first()
  result.search = await until(() => option.isVisible(), 250)
  await page.keyboard.press('Escape')
  await input.waitFor({ state: 'hidden' })
  return {
    ...result,
    expected: !hidden,
    ok: Object.values(result).every((v) => v === !hidden)
  }
}
const controls = {
  agents: 'Agents',
  teams: 'Teams',
  approvals: 'Refresh approvals',
  schedules: 'Refresh schedules',
  queue: 'Refresh queue counts',
  jobs: 'Refresh queue jobs',
  registry: 'Refresh registry records',
  components: 'Recheck components',
  serviceAccounts: 'Recheck service accounts',
  memories: 'Memory',
  learnings: 'Learnings',
  files: 'Browse entries',
  fileList: 'List files',
  fileSearch: 'Search files',
  catalog: 'Skills'
}
async function controlState(page, key) {
  const main = page.locator('#workspace-content')
  let control
  if (controls[key])
    control = main.getByRole('button', { name: controls[key], exact: true })
  if (key === 'scheduleHistory')
    control = main.getByRole('button', { name: /^(View|Hide) history$/ })
  if (['agentRun', 'teamRun'].includes(key))
    control = page.getByLabel('Message', { exact: true })
  if (key === 'workflowRun') control = button(page, 'Run once')
  if (key === 'work-items') control = page.getByLabel(/Local work item/)
  if (key === 'compactions')
    control = main.locator('#session-compactions-heading')
  if (key === 'sessions')
    control = main.locator('button[aria-controls="run-history"]')
  if (key === 'history')
    control = main.locator('[aria-label="Run history table"]')
  if (key === 'runDetail' || key === 'compare')
    control = button(page, 'Compare runs')
  if (key === 'fileContent')
    control = main.getByRole('button', { name: /matrix.txt/ })
  const knowledge = {
    knowledge: 'configuration',
    knowledgeContent: 'content',
    knowledgeSearch: 'search'
  }
  if (knowledge[key])
    control = main.getByLabel('Knowledge views').getByRole('button', {
      name: new RegExp('^' + knowledge[key] + '$', 'i')
    })
  const tabs = {
    traces: 'Traces',
    metrics: 'Metrics',
    evaluations: 'AgentOS Evaluations',
    experiments: 'Langfuse A/B Comparison'
  }
  if (tabs[key])
    control = main.getByRole('tab', { name: tabs[key], exact: true })
  if (key === 'traceDetail')
    control = main.getByRole('button', { name: /MatrixTrace/ })
  if (key === 'evaluationDetail')
    control = main.getByRole('button', { name: /MatrixEvaluation/ })
  if (!control) return 'automatic read'
  if (!(await control.first().isVisible())) return 'hidden'
  return (await control.first().isEnabled()) ? 'enabled' : 'disabled'
}
async function run(g) {
  const { targets, mode, route } = g
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  page.setDefaultTimeout(5000)
  const seen = [],
    errors = []
  let testing = false
  let configured = false
  let stage = 'connect'
  const cases = {}
  for (const key of targets) cases[key] = { result: 'blocked' }
  page.on('pageerror', (error) => errors.push(error.name))
  await page.route(host + '/**', async (intercepted) => {
    const request = intercepted.request()
    const url = new URL(request.url())
    const key = operation(request.method(), url.pathname)
    if (testing) seen.push(key || 'unmapped')
    if (!key || request.headers().authorization)
      errors.push('unexpected request')
    if (
      request.method() !== 'GET' &&
      (!testing ||
        !targets.includes(key) ||
        !['action', 'requests'].includes(stage))
    )
      errors.push('unexpected write')
    const inject =
      testing &&
      (targets.includes(key) || (mode === 'unverified' && key === 'runDetail'))
    const fixture =
      mode === 'configOnly'
        ? 'configured'
        : mode === 'configured'
          ? key === 'models'
            ? 'unsupported'
            : !testing || configured
              ? 'configured'
              : 'success'
          : inject
            ? mode
            : 'success'
    const response = reply(key, url, fixture)
    if (testing && cases[key]) cases[key].http = response.status
    await intercepted.fulfill(response)
  })
  try {
    await connect(page)
    testing = true
    stage = 'entry'
    await enter(page, route)
    stage = 'action'
    await activate(page, g, seen, () => {
      configured = true
    })
    stage = 'requests'
    if (mode !== 'configOnly')
      await until(() => targets.every((key) => seen.includes(key)), 1400)
    await elapsed(210)
    for (const key of targets) {
      const row = cases[key]
      row.requests =
        key === 'compare' ? 0 : seen.filter((k) => k === key).length
      row.control = await controlState(page, key)
    }
    if (mode === 'success' || mode === 'unsupported') {
      const widths = []
      for (const width of [1440, 375]) {
        await page.setViewportSize({ width, height: 900 })
        const ok = await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth
        )
        if (ok) widths.push(width)
        await page.screenshot({
          path:
            directory + '/' + targets[0] + '-' + mode + '-' + width + '.png',
          animations: 'disabled'
        })
      }
      for (const key of targets) cases[key].widths = widths
      await page.setViewportSize({ width: 1440, height: 960 })
    }
    stage = 'search'
    const toolSource = targets.find(
      (key) => key === 'agentDetail' || key === 'teamDetail'
    )
    if (toolSource) {
      // Tool names enter the index from runtime details in Tools. A denied
      // source must leave tools from the other component kind searchable.
      await enter(page, 'tools&catalog=tools')
      const sibling =
        toolSource === 'agentDetail' ? 'teamDetail' : 'agentDetail'
      await page
        .locator('#workspace-content')
        .getByText(searchTerms[sibling], { exact: true })
        .first()
        .waitFor()
      const row = cases[toolSource]
      row.siblingSearch = await search(page, sibling)
      assert.equal(row.siblingSearch, 'visible')
      row.toolRequests =
        seen.filter((k) => k === toolSource).length - row.requests
      if (mode === 'unsupported') assert.equal(row.toolRequests, 0)
    }
    for (const key of targets) cases[key].search = await search(page, key)
    stage = 'inspector'
    await enter(page, inspect)
    const inspector = page.locator('#capabilities')
    const workspace = await workspaceCheck(page, g)
    for (const key of targets) {
      const filter = inspector.getByLabel('Filter capabilities')
      await filter.fill(registry[key].title)
      const item = inspector.locator('li').filter({
        has: page.getByRole('heading', {
          name: registry[key].title,
          exact: true
        })
      })
      const row = cases[key]
      row.workspace = workspace
      assert((await item.innerText()).includes(registry[key].workspace))
      row.expected =
        mode === 'unsupported' && key === 'osMetrics' ? 'Error' : labels[mode]
      row.status = await item.locator('span').first().innerText()
      row.result =
        !row.requests && mode !== 'configOnly' && key !== 'compare'
          ? 'blocked'
          : row.expected !== row.status
            ? 'fail'
            : errors.length
              ? 'fail'
              : 'pass'
      if (mode === 'configOnly' && row.requests) row.result = 'fail'
      if (
        key === toolSource &&
        mode === 'restricted' &&
        row.search !== 'hidden'
      )
        row.result = 'fail'
      if (!workspace.ok || row.widths?.length < 2) row.result = 'fail'
      if (
        row.search === 'visible' &&
        mode === 'unsupported' &&
        key !== 'history'
      )
        row.result = 'fail'
      if (
        row.search === 'hidden' &&
        ['success', 'configured', 'configOnly'].includes(mode)
      )
        row.result = 'fail'
      const write =
        key === 'agentRun' || key === 'teamRun' || key === 'workflowRun'
      if (mode === 'unsupported' && row.control === 'enabled')
        row.result = 'fail'
      if (write && mode === 'restricted' && row.control === 'enabled')
        row.result = 'fail'
      if (
        mode === 'success' &&
        row.control === 'hidden' &&
        !['compare', 'workflowRun'].includes(key)
      )
        row.result = 'fail'
      if (write && row.requests !== 1) row.result = 'fail'
    }
    if (mode === 'unsupported') {
      stage = 'return'
      const initial = seen.length
      await enter(page, route)
      await elapsed(320)
      for (const key of targets) {
        if (cases[key].expected !== 'Unsupported') continue
        cases[key].replays = seen.slice(initial).filter((k) => k === key).length
        if (cases[key].replays) cases[key].result = 'fail'
      }
    }
  } catch (error) {
    for (const row of Object.values(cases)) {
      row.result = 'blocked'
      row.stage = stage
      row.cause =
        error.name +
        ' ' +
        (error.stack?.match(/capability-ui-matrix\.mjs:\d+:\d+/)?.[0] || '')
    }
  } finally {
    await page.close()
    for (const key of targets) {
      const row = cases[key]
      if (errors.length) {
        row.errors = errors
        if (row.result === 'pass') row.result = 'fail'
      }
      if (row.result !== 'pass') row.observed = [...new Set(seen)]
      results[key].scenarios[mode] = row
      await writeFile(
        directory + '/' + key + '-' + mode + '.json',
        JSON.stringify(row) + '\n'
      )
      if (row.result !== 'pass') console.log(key, mode, JSON.stringify(row))
    }
  }
}
async function worker() {
  for (let test = queue.shift(); test; test = queue.shift()) await run(test)
}
try {
  await Promise.all(Array.from({ length: 5 }, worker))
  const totals = { pass: 0, fail: 0, blocked: 0 }
  for (const [key, outcome] of Object.entries(results)) {
    const rows = Object.values(outcome.scenarios)
    outcome.result = rows.some((r) => r.result === 'fail')
      ? 'fail'
      : rows.some((r) => r.result !== 'pass')
        ? 'blocked'
        : 'pass'
    await writeFile(
      directory + '/' + key + '.json',
      JSON.stringify(outcome, null, 2) + '\n'
    )
  }
  if (previous) {
    await writeFile(
      directory +
        (requested.length ? '/before-supplement.json' : '/before-retest.json'),
      JSON.stringify(previous, null, 2) + '\n'
    )
    for (const key of keys) results[key] ??= previous.results[key]
  }
  let count = 0
  for (const outcome of Object.values(results)) {
    totals[outcome.result]++
    count += Object.keys(outcome.scenarios).length
  }
  if (!selected.length || previous)
    await writeFile(
      directory + '/report.json',
      JSON.stringify(
        {
          scope: 'Playwright intercepted responses, no live AgentOS',
          retested: previous
            ? [...new Set([...(previous.retested ?? []), ...selected])]
            : [],
          checks: count,
          totals,
          results
        },
        null,
        2
      ) + '\n'
    )
  console.log(totals)
  if (totals.fail || totals.blocked) process.exitCode = 1
} finally {
  await browser.close()
}
