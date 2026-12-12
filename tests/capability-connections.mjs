// Direct production UI, isolated Chrome profile, locally intercepted endpoints.
// Only test-stage labels, path templates and response codes are written.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)('playwright-core')
const browser = await chromium.launch({ channel: 'chrome' })
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
page.setDefaultTimeout(7000)
const a = 'http://127.0.0.1:7856'
const b = 'http://127.0.0.1:7857'
const base = { A: a, B: b, C: a, D: b + '/next' }
const auth = Object.fromEntries(Object.keys(base).map((k) => [k, randomUUID()]))
const errors = []
const requests = []
const passed = []
let stage = 'A'
let release
const delayed = new Promise((resolve) => { release = resolve })
const btn = (name) => page.getByRole('button', { name, exact: true }).first()
const nav = (name) => page.locator('nav[aria-label=Workspace]:visible').getByText(name, { exact: true }).first().click()
const dialog = page.locator('dialog[open]').last()
const row = (name) => page.locator('.cp-row').filter({ hasText: name })
page.on('pageerror', (error) => errors.push(error.name))
for (const origin of [a, b]) {
  await page.route(origin + '/**', async (route) => {
    const request = route.request()
    const server = new URL(request.url())
    const path = server.pathname.replace(/^\/next\//, '/')
    const current = stage
    const open = path === '/health' || path === '/info'
    const credentials = request.headers().authorization
    if (open ? credentials : credentials !== 'Bearer ' + auth[current]) errors.push('Wrong authentication scope')
    if (!request.url().startsWith(base[current] + '/')) errors.push('Wrong target')
    if (request.method() !== 'GET') errors.push('Unexpected write')
    const memory = { data: [{ memory_id: 'sample', memory: 'Record ' + current }], meta: { page: 1, total_count: 1, total_pages: 1 } }
    const replies = {
      '/health': [200, { status: 'ok' }],
      '/info': [200, { agno_version: 'demo-' + current }],
      '/config': [200, { agents: [], teams: [], workflows: [] }],
      '/approvals': [404, {}],
      '/components': [404, {}],
      '/models': [200, []],
      '/service-accounts': [404, {}],
      '/registry': [404, {}],
      '/schedules': [404, {}],
      '/queue/stats': [404, {}],
      '/queue/jobs': [404, {}],
      '/memories': current === 'C' ? [403, {}] : [200, memory],
      '/learnings': current === 'B' ? [401, {}] : [501, { code: 'unsupported_operation' }]
    }
    if (!replies[path]) errors.push('Unexpected endpoint')
    const [status, json] = replies[path] ?? [404, {}]
    requests.push({ stage: current, path, status })
    if (current === 'B' && path === '/learnings') await delayed
    await route.fulfill({ status, json })
  })
}
async function add(name, profile) {
  stage = profile
  await page.locator('.cp-title').getByText('Add AgentOS').click()
  await dialog.getByLabel('Connection name').fill(name)
  await dialog.getByLabel('AgentOS URL').fill(base[stage])
  await dialog.locator('input[type=password]').fill(auth[stage])
  if (profile === 'A') {
    await dialog.locator('summary').click()
    await dialog.getByLabel('/factory/catalog', { exact: true }).check()
  }
  await btn('Save & switch').click()
  await row(name).locator('.cp-active').waitFor()
}
async function edit(profile) {
  await btn('More actions for Source A').click()
  await btn('Edit connection').click()
  stage = profile
  if (profile === 'D') {
    await dialog.getByLabel('AgentOS URL').fill(base.D)
    await dialog.getByText(/URL changed/).waitFor()
    assert.equal(await dialog.locator('input[type=password]').inputValue(), '')
    await dialog.locator('summary').click()
    assert.equal(await dialog.locator('details input:checked').count(), 0)
  }
  await dialog.locator('input[type=password]').fill(auth[profile])
  await btn('Save changes').click()
  if (profile === 'D') await btn('Confirm switch').click()
  await page.locator('dialog[open]').waitFor({ state: 'hidden' })
}
async function inspect(memory, learnings, skills) {
  await nav('System')
  await page.getByRole('link', { name: 'Capabilities', exact: true }).click()
  const panel = page.locator('#capabilities')
  await panel.getByText(new RegExp('Source . · Agno demo-' + stage)).waitFor()
  for (const [title, state] of [['Memory', memory], ['Learnings', learnings], ['Skills', skills]]) {
    const feature = panel.locator('li').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
    await feature.getByText(state, { exact: true }).waitFor()
  }
  const text = await panel.innerText()
  assert(!Object.values(auth).some((value) => text.includes(value)))
  assert(!text.includes('Record '))
}
async function data() {
  await nav('Data')
  if (stage === 'C') await page.getByText(/HTTP 403/).first().waitFor()
  else await page.getByText('Record ' + stage, { exact: true }).first().waitFor()
  const text = await page.locator('main').innerText()
  for (const other of Object.keys(base)) {
    if (other !== stage) assert(!text.includes('Record ' + other))
  }
}
try {
  await page.goto('http://127.0.0.1:3215/?view=control')
  await add('Source A', 'A')
  await data()
  await btn('Learnings').click()
  await btn('Learnings').waitFor({ state: 'hidden' })
  await inspect('Available', 'Unsupported', 'Unknown')
  await nav('Control Plane')
  await add('Source B', 'B')
  await inspect('Unknown', 'Unknown', 'Extension off')
  await data()
  passed.push('A to B: records, hidden tab and extension isolated')
  const pending = page.waitForRequest((r) => r.url().startsWith(b + '/learnings'))
  await btn('Learnings').click()
  await pending
  await nav('Control Plane')
  stage = 'A'
  await row('Source A').getByRole('button', { name: 'Switch' }).click()
  await row('Source A').locator('.cp-active').waitFor()
  release()
  await inspect('Unknown', 'Unknown', 'Unknown')
  await data()
  passed.push('B to A: delayed 401 released after switch, current connection readable')
  await nav('Control Plane')
  await edit('C')
  await inspect('Unknown', 'Unknown', 'Unknown')
  await data()
  await inspect('Restricted', 'Unknown', 'Unknown')
  passed.push('Same target: replacement credential gets independent 403')
  await nav('Control Plane')
  await edit('D')
  await inspect('Unknown', 'Unknown', 'Extension off')
  await data()
  await inspect('Available', 'Unknown', 'Extension off')
  passed.push('Changed target: old token and extensions cleared, fresh data visible')
  assert.deepEqual(errors, [])
  console.log('CAP-09 isolated connection checks passed', requests.length, 'GETs')
} finally {
  release()
  await browser.close()
  await mkdir('coverage', { recursive: true })
  await writeFile('coverage/cap-connections.json', JSON.stringify({ passed, errors, requests }, null, 2))
}
