// From tests/: python -m uvicorn native_compare_fixture:app --factory --host 127.0.0.1 --port 7819
// From repo root with playwright-core on NODE_PATH and production UI on 3216:
// node tests/native-compare.mjs --seed   (omit --seed for read-only repeat)
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'

const { chromium } = createRequire(import.meta.url)('playwright-core')
const api = 'http://127.0.0.1:7819'
const origin =
  'http://127.0.0.1:' +
  (process.argv.includes('--production') ? '3215' : '3216')
const seed = process.argv.includes('--seed')
const sampleInput = 'Sample'
const sampleReply = 'Hello from the local model.'
const report = { seeded: seed, checks: [], responses: {}, errors: 0 }
let stage = 'offline fixture identity'
let browser
function pass() {
  report.checks.push(stage)
  console.log('OK', stage)
}
async function get(path) {
  const r = await fetch(api + path, { redirect: 'error' })
  assert.equal(r.status, 200)
  return r.json()
}
async function submit(component) {
  const body = new FormData()
  body.set('message', sampleInput)
  // The native streaming endpoint persists workflow events even if store_events
  // is false. A synchronous run provides the negative case without API mocks.
  body.set('stream', String(component === 'review'))
  body.set('background', 'false')
  const response = await fetch(api + '/workflows/' + component + '/runs', {
    method: 'POST',
    body,
    redirect: 'error'
  })
  assert.equal(response.status, 200)
  if (component === 'plain') {
    const result = await response.json()
    return { session: result.session_id, run: result.run_id, component }
  }
  const events = (await response.text())
    .split('\n')
    .filter((l) => l.startsWith('data:'))
    .map((l) => JSON.parse(l.slice(5)))
  const root = events.filter((e) =>
    ['WorkflowStarted', 'WorkflowCompleted'].includes(e.event)
  )
  assert.deepEqual(
    root.map((e) => e.event),
    ['WorkflowStarted', 'WorkflowCompleted']
  )
  assert(
    root.every(
      (e) =>
        e.workflow_id === component &&
        e.session_id === root[0].session_id &&
        e.run_id === root[0].run_id &&
        e.nested_depth === 0
    )
  )
  return {
    session: root[0].session_id,
    run: root[0].run_id,
    component
  }
}
async function existing(component, count) {
  const rows = (await get('/sessions?db_id=compare&type=agent')).data
  const found = []
  for (const s of rows.filter((s) => s.workflow_id === component)) {
    const runs = await get(
      '/sessions/' + s.session_id + '/runs?type=workflow&db_id=compare'
    )
    const run = runs.find(
      (r) => r.workflow_id === component && !r.parent_run_id
    )
    if (run) found.push({ session: s.session_id, run: run.run_id, component })
    if (found.length === count) break
  }
  assert.equal(found.length, count)
  return found
}
async function detail({ session, run, component }) {
  const record = await get(
    '/sessions/' + session + '/runs/' + run + '?type=workflow&db_id=compare'
  )
  assert(
    session &&
      run &&
      record.run_id === run &&
      record.workflow_id === component &&
      !record.parent_run_id
  )
  assert(!('session_id' in record))
  assert.equal(record.status, 'COMPLETED')
  const lifecycle = (record.events ?? []).filter((e) =>
    ['WorkflowStarted', 'WorkflowCompleted'].includes(e.event)
  )
  if (component === 'plain') assert.equal(lifecycle.length, 0)
  else {
    assert.deepEqual(
      lifecycle.map((e) => e.event),
      ['WorkflowStarted', 'WorkflowCompleted']
    )
    assert(
      lifecycle.every(
        (e) =>
          e.run_id === run &&
          e.session_id === session &&
          e.workflow_id === component &&
          e.nested_depth === 0
      )
    )
    assert(
      typeof record.metrics?.duration === 'number' &&
        record.metrics.total_tokens === undefined
    )
    assert.deepEqual(
      record.step_results.map((row) => row.step_name),
      ['Compose', 'Review']
    )
    assert.equal(record.step_results[1].steps[0].step_name, 'Edit')
    return [
      record.step_results[0].step_id,
      record.step_results[1].step_id,
      record.step_results[1].steps[0].step_id
    ]
  }
}
try {
  await mkdir('coverage', { recursive: true })
  const config = await get('/config')
  const agents = await get('/agents')
  assert.equal((await get('/info')).agno_version, '3.2.1')
  assert.deepEqual(
    config.session.dbs.map((d) => d.db_id),
    ['compare']
  )
  assert.deepEqual(config.workflows.map((w) => w.id).sort(), [
    'plain',
    'review'
  ])
  assert(
    agents.length === 1 &&
      agents[0].id === 'writer' &&
      agents[0].model.model === 'local-reply' &&
      agents[0].model.provider === 'Offline'
  )
  pass()
  stage = 'native workflow details with and without persisted root events'
  const [a, b, plain] = seed
    ? [await submit('review'), await submit('review'), await submit('plain')]
    : [...(await existing('review', 2)), ...(await existing('plain', 1))]
  assert(a.session !== b.session && a.run !== b.run)
  const [leftIds, rightIds] = await Promise.all([a, b, plain].map(detail))
  // Agno 3.2.1 generates fresh step IDs on each run, despite equal labels.
  const ids = [...leftIds, ...rightIds]
  assert(ids.every(Boolean) && new Set(ids).size === 6)
  pass()
  stage = 'public connection'
  browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  page.setDefaultTimeout(10000)
  page.on('pageerror', () => report.errors++)
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (
      url.origin === api &&
      (request.method() !== 'GET' ||
        request.headers().authorization ||
        url.pathname.startsWith('/factory'))
    )
      report.errors++
  })
  page.on('response', (response) => {
    const url = new URL(response.url())
    if (url.origin !== api) return
    const path = url.pathname.replace(
      /\/(traces|sessions|runs|workflows|agents)\/[^/]+/g,
      '/$1/{id}'
    )
    const key = path + ' ' + response.status()
    report.responses[key] = (report.responses[key] ?? 0) + 1
    if (!response.ok()) report.errors++
  })
  const button = (name) =>
    page.getByRole('button', { name, exact: true }).first()
  await page.goto(origin + '/?view=control')
  await page.locator('.cp-title').getByText('Add AgentOS').click()
  const dialog = page.locator('dialog[open]')
  await dialog.getByLabel('Connection name').fill('Local comparison')
  await dialog.getByLabel('AgentOS URL').fill(api)
  await dialog.getByLabel(/Connect without/).check()
  await button('Save & switch').click()
  await dialog.waitFor({ state: 'hidden' })
  await page
    .locator('nav[aria-label="Workspace"]:visible')
    .getByText('Runs', { exact: true })
    .first()
    .click()
  pass()
  const filters = page.locator('[aria-label="Run history filters"] select')
  const compare = button('Compare runs')
  const runsMatch = (url, id) =>
    url.searchParams.get('session_id') === id.session &&
    url.searchParams.get('run_id') === id.run &&
    url.searchParams.get('db_id') === 'compare' &&
    url.searchParams.get('component_id') === id.component
  async function choose(id) {
    await filters.nth(1).selectOption(id.component)
    await page.waitForURL(
      (url) => url.searchParams.get('component_id') === id.component
    )
    await filters.nth(2).selectOption('compare')
    await page.waitForURL((url) => url.searchParams.get('db_id') === 'compare')
    await page
      .locator('button[aria-controls="run-history"]')
      .filter({ hasText: id.session })
      .click()
    await page
      .locator('button[aria-controls="selected-run-details"]')
      .filter({ hasText: id.run })
      .click()
    await page.waitForURL((url) => runsMatch(url, id))
    await page
      .locator('#selected-run-details h3')
      .filter({ hasText: id.run })
      .first()
      .waitFor()
    await compare.waitFor()
  }
  stage = 'comparison disabled without events'
  await filters.first().selectOption('workflow')
  await choose(plain)
  assert(await compare.isDisabled())
  await page.getByText(/Comparison requires a parent run/).waitFor()
  pass()
  stage = 'two verified parents in explicit database'
  await choose(b)
  assert(await compare.isEnabled())
  await compare.click()
  const session = page.getByLabel('Baseline session')
  const run = page.getByLabel('Baseline run')
  await session.selectOption(a.session)
  await run.selectOption(a.run)
  const viewA = page.getByRole('link', { name: 'View run A' })
  await viewA.waitFor()
  assert(runsMatch(new URL(await viewA.getAttribute('href'), origin), a))
  pass()
  stage = 'summary and absent token and duration units'
  const tables = page.locator('.cp-compare table')
  const values = (label) =>
    tables
      .first()
      .locator('tbody tr')
      .filter({ hasText: label })
      .locator('td')
      .allTextContents()
  assert.deepEqual(await values('Result'), ['COMPLETED', 'COMPLETED', 'Same'])
  assert.deepEqual(await values('Tokens'), Array(3).fill('Unavailable'))
  const duration = await values('Total duration')
  assert(
    duration[0].endsWith(' (unit unknown)') &&
      duration[1].endsWith(' (unit unknown)') &&
      duration[2] === 'Unavailable'
  )
  pass()
  stage =
    'public input and output, missing calls and errors, no content in URL or Web Storage'
  const disclosure = page.locator('.cp-compare .cp-disclosure dl')
  assert.equal(await disclosure.count(), 2)
  for (const side of await disclosure.all()) {
    assert.deepEqual(await side.locator('dd').allTextContents(), [
      'Unavailable',
      'Unavailable',
      sampleInput,
      sampleReply
    ])
  }
  assert(
    await page.evaluate(
      (samples) =>
        [
          decodeURIComponent(location.href),
          JSON.stringify(localStorage),
          JSON.stringify(sessionStorage)
        ].every((source) =>
          samples.every((sample) => !source.includes(sample))
        ),
      [sampleInput, sampleReply]
    )
  )
  pass()
  stage = 'unpaired workflow steps and nested status'
  const steps = tables.nth(1).locator('tbody tr')
  for (const label of ['Compose', 'Review', 'Review / Edit']) {
    const rows = steps.filter({
      has: page
        .locator('th')
        .filter({ hasText: new RegExp('^' + label + '(A only|B only)$') })
    })
    assert.deepEqual(await rows.locator('.warn').allTextContents(), [
      'A only',
      'B only'
    ])
    assert.deepEqual(await rows.locator('td:last-child').allTextContents(), [
      'Unavailable',
      'Unavailable'
    ])
    assert.deepEqual(await rows.locator('small').allTextContents(), [
      'COMPLETED',
      'COMPLETED'
    ])
  }
  report.stepRows = await steps.count()
  assert.equal(report.stepRows, 6)
  pass()
  for (const width of [1440, 375]) {
    stage = 'comparison layout ' + width
    await page.setViewportSize({ width, height: 960 })
    await tables.nth(1).scrollIntoViewIfNeeded()
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      )
    )
    for (const [index, key] of ['results', 'steps'].entries()) {
      await tables.nth(index).screenshot({
        path: 'coverage/native-compare-' + key + '-' + width + '.png'
      })
    }
    pass()
  }
  await page.setViewportSize({ width: 1440, height: 960 })
  for (const [side, id] of [
    ['A', a],
    ['B', b]
  ]) {
    stage = 'trace list, detail and return ' + side
    const [response] = await Promise.all([
      page.waitForResponse((r) => {
        const url = new URL(r.url())
        return (
          url.origin === api &&
          url.pathname === '/traces' &&
          url.searchParams.get('run_id') === id.run &&
          url.searchParams.get('session_id') === id.session &&
          url.searchParams.get('db_id') === 'compare'
        )
      }),
      button('Traces ' + side).click()
    ])
    const traces = await response.json()
    const trace = traces.data.find(
      (t) => t.run_id === id.run && t.session_id === id.session
    )
    assert(trace?.trace_id)
    await page.getByTitle(trace.trace_id, { exact: true }).first().click()
    await page
      .getByLabel('Trace details')
      .getByText(trace.trace_id, { exact: true })
      .first()
      .waitFor()
    await page.getByRole('link', { name: /Back to Run Compare/ }).click()
    await viewA.waitFor()
    assert(
      (await session.inputValue()) === a.session &&
        (await run.inputValue()) === a.run
    )
    await page.waitForURL((url) => runsMatch(url, b))
    pass()
  }
  stage = 'exit to B without writes or page errors'
  await button('Exit comparison').click()
  await compare.waitFor()
  assert(runsMatch(new URL(page.url()), b) && (await compare.isEnabled()))
  assert.equal(report.errors, 0)
  pass()
  await writeFile(
    'coverage/native-compare.json',
    JSON.stringify(report, null, 2) + '\n'
  )
} catch (error) {
  console.error(
    'FAILED',
    stage,
    error.name,
    error.stack?.match(/native-compare\.mjs:\d+:\d+/)?.[0],
    report
  )
  process.exitCode = 1
} finally {
  await browser?.close()
}
