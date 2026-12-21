import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const browser = await chromium.launch({ channel: 'chrome', headless: true })
const page = await browser.newPage()
const ui = process.env.NET_UI_URL || 'http://127.0.0.1:3216'
let releaseOld
const oldResponse = new Promise((resolve) => { releaseOld = resolve })
let oldQueueRequests = 0
let newQueueRequests = 0
await page.route('http://127.0.0.1:*/**', async (route) => {
  const url = new URL(route.request().url())
  if (!['7899', '7900'].includes(url.port)) return route.continue()
  const path = url.pathname
  let status = 200
  let json = { data: [], meta: { page: 1, total_count: 0, total_pages: 0 } }
  if (path === '/health') json = { status: 'ok' }
  if (path === '/info') json = { agno_version: '3.2.1', os_id: 'fixture-' + url.port }
  if (path === '/config') json = { agents: [], teams: [], workflows: [], session: { dbs: [] } }
  if (path === '/queue/stats' && url.port === '7899') {
    oldQueueRequests++
    await oldResponse
    status = 503
    json = { detail: 'Queue not available: pass a `queue=QueueConfig(durable=True)` to AgentOS' }
  } else if (path === '/queue/stats') {
    newQueueRequests++
    json = { counts: { queued: 7 }, oldest_queued_age_seconds: null }
  }
  await route.fulfill({ status, json, headers: { 'access-control-allow-origin': '*' } }).catch(() => {})
})
const nav = (name) => page.locator('nav[aria-label=Workspace]:visible').getByText(name, { exact: true })
async function add(name, port) {
  const dialog = page.locator('dialog[open]')
  await page.locator('.cp-title').getByText('Add AgentOS').click()
  await dialog.getByLabel('Connection name').fill(name)
  await dialog.getByLabel('AgentOS URL').fill('http://127.0.0.1:' + port)
  await dialog.getByLabel(/Connect without/).check()
  await dialog.getByRole('button', { name: 'Save & switch' }).click()
  await dialog.waitFor({ state: 'hidden' })
}
try {
  await page.goto(ui + '/?view=control')
  await add('Slow A', 7899)
  const oldRequest = page.waitForRequest((r) => r.url() === 'http://127.0.0.1:7899/queue/stats')
  await nav('Overview').click()
  await oldRequest
  await nav('Control Plane').click()
  await add('Active B', 7900)
  releaseOld()
  await nav('Overview').click()
  await page.getByText('Queued jobs', { exact: true }).waitFor()
  await page.getByText('7', { exact: true }).first().waitFor()
  await nav('Control Plane').click()
  await page.getByText('Operations', { exact: true }).first().click()
  await page.getByText('7 queued', { exact: false }).first().waitFor()
  assert.equal(await page.getByText('Durable Queue is disabled for this connection').count(), 0)
  assert(oldQueueRequests >= 1)
  assert(newQueueRequests >= 1)
  console.log('PASS late Queue response cannot overwrite the new connection')
} finally {
  releaseOld()
  await browser.close()
}
