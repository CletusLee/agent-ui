// Read-only per-source capability matrix against a local production UI.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const browser = await chromium.launch({ channel: 'chrome', headless: true })
const api = 'http://127.0.0.1:7899'
const ui = process.env.NET_UI_URL || 'http://127.0.0.1:3215'
const sources = [
  { path: '/approvals', title: 'Approvals', view: 'overview' },
  { path: '/schedules', title: 'Schedules', view: 'overview' },
  { path: '/knowledge/config', title: 'Knowledge', view: 'knowledge' },
  { path: '/traces', title: 'Traces', view: 'traces' },
  { path: '/metrics', title: 'Metrics', view: 'metrics' }
]
const cases = [
  { name: 'empty', status: 200, expected: 'Available' },
  { name: 'not configured', status: 503, expected: 'Not configured' },
  { name: 'forbidden', status: 403, expected: 'Restricted' },
  { name: 'not found', status: 404, expected: 'Unknown' },
  { name: 'temporary failure', status: 503, expected: 'Error' },
  { name: 'timeout', status: 0, expected: 'Error' },
  { name: 'unauthorized', status: 401, expected: 'auth' }
]

async function check(source, scenario) {
  const page = await browser.newPage()
  page.setDefaultTimeout(25000)
  let releaseTimeout = () => {}
  const heldResponse = new Promise((resolve) => { releaseTimeout = resolve })
  try {
    await page.route(api + '/**', async (route) => {
      const path = new URL(route.request().url()).pathname
      let status = 200
      let json = { data: [], meta: { page: 1, total_count: 0, total_pages: 0 } }
      if (path === '/health') json = { status: 'ok' }
      if (path === '/info') json = { agno_version: '3.2.1', os_id: 'matrix' }
      if (path === '/config') json = { agents: [], teams: [], workflows: [], session: { dbs: [] } }
      if (path === '/queue/stats') json = { counts: {}, oldest_queued_age_seconds: null }
      if (path === '/knowledge/config') json = { name: 'Fixture Knowledge' }
      if (path === '/metrics') json = { metrics: [] }
      if (path === source.path) {
        if (scenario.name === 'timeout') {
          await heldResponse
          return route.abort('failed').catch(() => {})
        }
        status = scenario.status
        if (scenario.name === 'not configured') json = { detail: { code: 'not_configured' } }
        else if (status !== 200) json = { detail: 'private fixture error' }
      }
      await route.fulfill({ status, json, headers: { 'access-control-allow-origin': '*' } }).catch(() => {})
    })
    await page.goto(ui + '/?view=control')
    const dialog = page.locator('dialog[open]')
    await page.locator('.cp-title').getByText('Add AgentOS').click()
    await dialog.getByLabel('Connection name').fill('Matrix fixture')
    await dialog.getByLabel('AgentOS URL').fill(api)
    await dialog.getByLabel(/Connect without/).check()
    await dialog.getByRole('button', { name: 'Save & switch' }).click()
    await dialog.waitFor({ state: 'hidden' })
    const nav = (name) => page.locator('nav[aria-label=Workspace]:visible').getByText(name, { exact: true })
    const result = scenario.name === 'timeout'
      ? page.waitForEvent('requestfailed', { predicate: (r) => new URL(r.url()).pathname === source.path, timeout: 25000 })
      : page.waitForResponse((r) => new URL(r.url()).pathname === source.path && r.status() === scenario.status)
    if (source.view === 'overview') await nav('Overview').click()
    else if (source.view === 'knowledge') {
      await nav('Data').click()
      await page.getByRole('navigation', { name: 'Data type' }).getByRole('button', { name: 'Knowledge' }).click()
    } else {
      await nav('Observe').click()
      if (source.view === 'metrics') await page.getByRole('tab', { name: 'Metrics' }).click()
    }
    await result
    releaseTimeout()
    if (scenario.expected === 'auth') {
      await page.getByText(/Token required|Token rejected|Connect to AgentOS/i).first().waitFor()
    } else {
      await nav('System').click()
      await page.getByRole('link', { name: 'Capabilities', exact: true }).click()
      const feature = page.locator('#capabilities li').filter({ has: page.getByRole('heading', { name: source.title, exact: true }) })
      await feature.getByText(scenario.expected, { exact: true }).waitFor()
      assert(!(await page.locator('body').innerText()).includes('private fixture error'))
    }
    console.log('PASS', source.title, scenario.name)
  } finally {
    releaseTimeout()
    await page.close()
  }
}
try {
  const selected = process.env.NET_CASE ? cases.filter((item) => item.name === process.env.NET_CASE) : cases
  const tasks = sources.flatMap((source) => selected.map((scenario) => [source, scenario]))
  for (let i = 0; i < tasks.length; i += 3) {
    await Promise.all(tasks.slice(i, i + 3).map(([source, scenario]) => check(source, scenario)))
  }
} finally {
  await browser.close()
}
