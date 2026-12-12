// Local browser interception only. Run with a separately started Direct build
// and the Chrome / NODE_PATH setup in docs/testing.md.
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)('playwright-core')
const port = process.argv.includes('--production') ? 3215 : 3216
const api = 'http://127.0.0.1:7854'
const requests = []
const errors = []
const browser = await chromium.launch({ channel: 'chrome' })
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
const empty = { data: [], meta: { page: 1, total_count: 0, total_pages: 0 } }
const unsupported = [501, { detail: { code: 'unsupported_operation' } }]
const replies = {
  '/health': [200, { status: 'ok' }],
  '/info': [200, { agno_version: 'intercept' }],
  '/config': [200, { agents: [], session: { dbs: [{ db_id: 'sample' }] } }],
  '/sessions': [200, empty],
  '/approvals': [403, {}],
  '/schedules': [200, empty],
  '/queue/stats': unsupported,
  '/queue/jobs': [200, empty],
  '/memories': [200, empty],
  '/learnings': unsupported,
  '/knowledge/config': [503, { code: 'not_configured' }],
  '/traces': unsupported,
  '/trace_session_stats': [200, empty],
  '/metrics': [200, { metrics: [] }],
  '/eval-runs': [200, empty]
}
const count = (path) => requests.filter((r) => r.path === path).length
const main = page.locator('main:visible').first()
const button = (name) => page.getByRole('button', { name, exact: true }).first()
const tab = (name) => page.getByRole('tab', { name, exact: true })
const nav = (name) =>
  page.locator('nav[aria-label="Workspace"]:visible').getByText(name, { exact: true }).first().click()
const entry = (name) =>
  page.locator('nav[aria-label="Workspace"]:visible').getByRole('button', { name, exact: true })
async function capture(name) {
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.screenshot({ path: 'coverage/cap-' + name + '.png' })
}
async function bothWidths(name) {
  await capture(name)
  await page.setViewportSize({ width: 375, height: 812 })
  await capture(name + '-375')
  await page.setViewportSize({ width: 1440, height: 960 })
}

async function verifyHiddenWorkspace(name, title, sources) {
  const heading = main.getByRole('heading', { name: title + ' unavailable', exact: true })
  await heading.waitFor()
  await entry(name).waitFor({ state: 'hidden' })
  await entry('Control Plane').waitFor()
  await page.waitForFunction(() => document.activeElement?.matches('main h1'))
  const before = requests.length
  await capture('workspaces-' + name.toLowerCase() + '-unavailable')
  await page.keyboard.press('Tab')
  assert(await button('Open Overview').evaluate((el) => document.activeElement === el))
  await page.keyboard.press('Tab')
  assert(await button('Check capabilities').evaluate((el) => document.activeElement === el))
  await page.keyboard.press('Enter')
  const inspector = page.locator('#capabilities')
  await inspector.waitFor()
  await page.waitForFunction(() => document.activeElement?.id === 'capabilities-heading')
  for (const source of sources) {
    const item = inspector.locator('li').filter({
      has: page.getByRole('heading', { name: source, exact: true })
    })
    await item.getByText('Unsupported', { exact: true }).waitFor()
  }
  await page.goBack()
  await heading.waitFor()
  assert.equal(requests.length, before, 'Opening diagnostics and returning should not repeat the requests')
}

async function verifyParents() {
  // Traces is already gone. Metrics and Evaluations each worked earlier.
  // Remove them separately while in compact navigation.
  replies['/metrics'] = unsupported
  await button('Refresh').click()
  await tab('Metrics').waitFor({ state: 'hidden' })
  await entry('Observe').waitFor()
  replies['/eval-runs'] = unsupported
  await tab('Evaluations').focus()
  await page.keyboard.press('Enter')
  await verifyHiddenWorkspace('Observe', 'Observability', ['Traces', 'Metrics', 'Evaluations'])

  await page.setViewportSize({ width: 1440, height: 960 })
  await entry('Data').click()
  await main.getByText('No Memory records were returned for this database.').waitFor()
  replies['/memories'] = unsupported
  await button('Refresh').click()
  await button('Memory').waitFor({ state: 'hidden' })
  await entry('Data').waitFor()

  replies['/knowledge/config'] = unsupported
  replies['/knowledge/content'] = unsupported
  await button('Knowledge').click()
  await main.getByRole('button', { name: /^content$/i }).waitFor()
  await main.getByRole('button', { name: /^configuration$/i }).waitFor({ state: 'hidden' })
  await main.getByRole('button', { name: /^content$/i }).click()
  await button('Knowledge').waitFor({ state: 'hidden' })
  await entry('Data').waitFor()

  await button('File System').click()
  await main.getByLabel('Scope type').selectOption('namespace')
  await main.getByPlaceholder('File System namespace').fill('sample')
  await main.getByPlaceholder('Optional filter').fill('demo')
  for (const [label, route] of [
    ['Browse entries', '/filesystem/entries'],
    ['List files', '/filesystem/files'],
    ['Search files', '/filesystem/search']
  ]) {
    await entry('Data').waitFor()
    replies[route] = unsupported
    await button(label).click()
    await button(label).waitFor({ state: 'hidden' })
    assert.equal(count(route), 1)
  }
  await verifyHiddenWorkspace('Data', 'Knowledge, Memory & Learnings', [
    'Memory', 'Learnings', 'Knowledge', 'Knowledge content', 'File entries', 'File list', 'File search'
  ])
  assert.equal(await entry('Observe').count(), 0)
  await entry('System').waitFor()
  await page.setViewportSize({ width: 375, height: 812 })
  await entry('System and integrations').waitFor()
  assert.equal(await entry('Data').count(), 0)
  assert.equal(await entry('Observe').count(), 0)
  await capture('workspaces-both-hidden-375')
}
await mkdir('coverage', { recursive: true })
page.setDefaultTimeout(15000)
page.on('pageerror', (e) => errors.push(e.name))
await page.route(api + '/**', async (route) => {
  const request = route.request()
  const path = new URL(request.url()).pathname
  const [status, json] = replies[path] ?? [404, {}]
  requests.push({ method: request.method(), path, status })
  await route.fulfill({ status, json })
})

try {
  await page.goto('http://127.0.0.1:' + port + '/?view=control', { timeout: 90000 })
  await page.locator('.cp-title').getByText('Add AgentOS').click()
  const dialog = page.locator('dialog[open]')
  await dialog.getByLabel('Connection name').fill('Workspace checks')
  await dialog.getByLabel('AgentOS URL').fill(api)
  await dialog.getByLabel(/Connect without/).check()
  await button('Save & switch').click()
  await dialog.waitFor({ state: 'hidden' })

  await nav('Overview')
  await button('Retry Pending approvals').waitFor()
  await main.getByText('Schedules', { exact: true }).waitFor()
  await main.getByText('Queued jobs', { exact: true }).waitFor({ state: 'hidden' })
  assert.equal(await main.getByText('Count unavailable').count(), 2)
  const queueRequests = count('/queue/stats')
  assert(queueRequests > 0)
  const schedules = count('/schedules')
  await bothWidths('overview')
  replies['/approvals'] = [200, empty]
  await button('Retry Pending approvals').click()
  await button('Retry Pending approvals').waitFor({ state: 'hidden' })
  assert.equal(count('/schedules'), schedules)
  await button('Refresh all').click()
  await main.getByText('No sessions were returned for this database.').waitFor()
  assert.equal(count('/queue/stats'), queueRequests)

  await nav('Control Plane')
  await button('Operations').click()
  await main.getByText('No visible schedules.').waitFor()
  await button('View jobs').click()
  await main.getByText('No visible jobs.').waitFor()
  assert.equal(await button('Refresh queue').count(), 0)
  assert.equal(count('/queue/stats'), queueRequests)
  await bothWidths('operations')

  await nav('Data')
  await main.getByText('No Memory records were returned for this database.').waitFor()
  await button('Learnings').click()
  await main.getByText('Check capabilities', { exact: true }).waitFor()
  assert.equal(await button('Learnings').count(), 0)
  const learnings = count('/learnings')
  assert(learnings > 0)
  await button('Knowledge').click()
  await main.getByText('Knowledge is not configured', { exact: true }).waitFor()
  await bothWidths('knowledge')
  await page.goBack()
  await main.getByText('Check capabilities', { exact: true }).waitFor()
  assert.equal(count('/learnings'), learnings)
  await bothWidths('data-bookmark')
  replies['/memories'] = [200, { data: {}, meta: {} }]
  await button('Memory').click()
  await main.getByText(/invalid record list/).waitFor()
  replies['/memories'] = [200, empty]
  await button('Retry').click()
  await main.getByText('No Memory records were returned for this database.').waitFor()

  // Simulate an old same-connection history entry for an extension that
  // is switched off. It must never select or load another evaluation.
  await page.evaluate(() => {
    history.pushState(null, '', '/?view=observability&observability_view=evals&eval_source=experiments')
  })
  await main.getByText(/Optional extension is off/).waitFor()
  await tab('AgentOS Evaluations').waitFor()
  assert.equal(count('/eval-runs'), 0)
  await capture('workspaces-experiments-off')
  await page.goBack()
  await main.getByText('No Memory records were returned for this database.').waitFor()
  await nav('Observe')
  await main.getByText('Check capabilities', { exact: true }).waitFor()
  assert.equal(await tab('Traces').count(), 0)
  const traces = count('/traces')
  assert(traces > 0)
  assert.equal(await tab('Metrics').getAttribute('tabindex'), '0')
  await tab('Metrics').focus()
  await page.keyboard.press('ArrowRight')
  await main.getByText('No native evaluation runs for this database.').waitFor()
  assert.equal(await tab('Langfuse A/B Comparison').count(), 0)
  await page.setViewportSize({ width: 375, height: 812 })
  await capture('evaluations-375')
  await tab('Metrics').click()
  await main.getByText('No daily metrics returned for this range.').waitFor()
  await capture('metrics-375')
  assert.equal(count('/traces'), traces)
  await verifyParents()
  assert(!requests.some(({ path, method }) => path.startsWith('/factory/') || method !== 'GET'))
  assert.deepEqual(errors, [])
  console.log('CAP-04–07 intercepted Overview, Operations, Data and Observe passed')
} finally {
  const suffix = port === 3215 ? '-production' : ''
  await writeFile('coverage/cap-workspaces' + suffix + '.json', JSON.stringify(requests, null, 2))
  await browser.close()
}
