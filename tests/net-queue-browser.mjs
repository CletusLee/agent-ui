// Run against a local production build; AgentOS responses are intercepted.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const browser = await chromium.launch({ channel: 'chrome', headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
const api = 'http://127.0.0.1:7899'
const ui = process.env.NET_UI_URL || 'http://127.0.0.1:3215'
let queueEnabled = false
let queueFault = false
let jobsForbidden = false
let jobsMissing = false
const requests = []
const external = []
page.on('request', (request) => {
  const url = new URL(request.url())
  if (url.origin === api) requests.push(url.pathname)
  else if (url.origin !== ui) external.push(url.origin)
})
await page.route(api + '/**', async (route) => {
  const path = new URL(route.request().url()).pathname
  let status = 200
  let json = { data: [], meta: { page: 1, total_count: 0, total_pages: 0 } }
  if (path === '/health') json = { status: 'ok' }
  if (path === '/info') json = { agno_version: '3.2.1', os_id: 'fixture' }
  if (path === '/config') json = { agents: [], teams: [], workflows: [], session: { dbs: [] } }
  if (path === '/queue/stats') {
    if (queueFault) { status = 503; json = { detail: 'temporary failure' } }
    else if (queueEnabled) json = { counts: {}, oldest_queued_age_seconds: null }
    else {
      status = 503
      json = { detail: 'Queue not available: pass a `queue=QueueConfig(durable=True)` to AgentOS' }
    }
  }
  if (path === '/queue/jobs') {
    if (jobsMissing) { status = 503; json = { detail: 'Queue not available: pass a `queue=QueueConfig(durable=True)` to AgentOS' } }
    else if (jobsForbidden) { status = 403; json = { detail: 'forbidden' } }
    else json = { data: [{ id: 'fixture-job', job_type: 'fixture', status: 'queued' }], meta: { page: 1, total_count: 1, total_pages: 1 } }
  }
  await route.fulfill({ status, json, headers: { 'access-control-allow-origin': '*' } })
})

try {
  await page.goto(ui + '/?view=control')
  const dialog = page.locator('dialog[open]')
  await page.locator('.cp-title').getByText('Add AgentOS').click()
  await dialog.getByLabel('Connection name').fill('Queue fixture')
  await dialog.getByLabel('AgentOS URL').fill(api)
  await dialog.getByLabel(/Connect without/).check()
  await dialog.getByRole('button', { name: 'Save & switch' }).click()
  await dialog.waitFor({ state: 'hidden' })
  const nav = (name) => page.locator('nav[aria-label=Workspace]:visible').getByText(name, { exact: true })
  await nav('Overview').click()
  await page.waitForFunction(() => !document.body.innerText.includes('Queued jobs'))
  await page.waitForTimeout(400)
  assert.equal(requests.filter((p) => p === '/queue/stats').length, 1)
  assert.equal(requests.filter((p) => p === '/queue/jobs').length, 0)
  await page.getByRole('button', { name: 'Refresh all' }).click()
  await page.waitForTimeout(300)
  assert.equal(requests.filter((p) => p === '/queue/stats').length, 1)
  assert.equal(requests.filter((p) => p === '/queue/jobs').length, 0)
  await nav('Control Plane').click()
  await page.getByText('Operations', { exact: true }).first().click()
  await page.getByText('Durable Queue is disabled for this connection').first().waitFor()
  assert.equal(requests.filter((p) => p === '/queue/stats').length, 1)
  queueEnabled = true
  await page.getByRole('button', { name: 'Recheck' }).first().click()
  await page.getByText('0 queued', { exact: false }).first().waitFor()
  assert.equal(requests.filter((p) => p === '/queue/stats').length, 2)
  assert.equal(requests.filter((p) => p === '/queue/jobs').length, 0)
  await page.getByRole('button', { name: 'View jobs' }).click()
  await page.getByText(/fixture-job/).first().waitFor()
  assert.equal(requests.filter((p) => p === '/queue/jobs').length, 1)
  await page.getByRole('button', { name: 'Hide jobs' }).click()
  jobsForbidden = true
  await page.getByRole('button', { name: 'View jobs' }).click()
  await page.getByText(/permission/i).first().waitFor()
  assert(await page.getByText('0 queued', { exact: false }).count())
  queueFault = true
  await page.getByRole('button', { name: 'Refresh queue', exact: true }).click()
  await page.getByText(/HTTP 503/).first().waitFor()
  queueFault = false
  await page.getByRole('button', { name: 'Retry queue', exact: true }).click()
  await page.getByText('0 queued', { exact: false }).first().waitFor()
  await page.getByRole('button', { name: 'Hide jobs' }).click()
  jobsForbidden = false
  jobsMissing = true
  await page.getByRole('button', { name: 'View jobs' }).click()
  await page.getByText('Durable Queue is disabled for this connection').first().waitFor()
  jobsMissing = false
  await page.getByRole('button', { name: 'Recheck' }).first().click()
  await page.getByText('0 queued', { exact: false }).first().waitFor()
  assert.deepEqual(external, [])
  console.log('PASS Queue degradation, re-check, sparse counts, lazy jobs, 403 and transient 503 recovery')
} finally {
  await browser.close()
}
