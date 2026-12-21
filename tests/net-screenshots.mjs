// Capture documentation images with synthetic read-only AgentOS responses.
import { mkdir } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const out = 'docs/screenshots/net'
await mkdir(out, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1 })
const api = 'http://127.0.0.1:7899'
let offline = false
const paths = []
await page.route(api + '/**', async (route) => {
  if (offline) return route.abort('failed')
  const path = new URL(route.request().url()).pathname
  paths.push(path)
  let status = 200
  let json = { data: [], meta: { page: 1, total_count: 0, total_pages: 0 } }
  if (path === '/health') json = { status: 'ok' }
  if (path === '/info') json = { agno_version: '3.2.1', os_id: 'documentation-fixture' }
  if (path === '/config') json = { agents: [], teams: [], workflows: [], session: { dbs: [] } }
  if (path === '/queue/stats') {
    status = 503
    json = { detail: 'Queue not available: pass a `queue=QueueConfig(durable=True)` to AgentOS' }
  }
  await route.fulfill({ status, json, headers: { 'access-control-allow-origin': '*' } })
})
try {
  await page.goto('http://127.0.0.1:3215/?view=control')
  const dialog = page.locator('dialog[open]')
  await page.locator('.cp-title').getByText('Add AgentOS').click()
  await dialog.getByLabel('Connection name').fill('Documentation fixture')
  await dialog.getByLabel('AgentOS URL').fill(api)
  await dialog.getByLabel(/Connect without/).check()
  await dialog.getByRole('button', { name: 'Save & switch' }).click()
  await dialog.waitFor({ state: 'hidden' })
  const nav = (name) => page.locator('nav[aria-label=Workspace]:visible').getByText(name, { exact: true })
  const stats = page.waitForResponse((r) => r.url().endsWith('/queue/stats') && r.status() === 503)
  await nav('Overview').click()
  await stats
  await page.getByRole('heading', { name: 'Registered components' }).waitFor()
  await page.screenshot({ path: `${out}/overview-without-queue.png` })
  await nav('Control Plane').click()
  await page.getByText('Operations', { exact: true }).first().click()
  const queue = page.getByText('Durable Queue is disabled for this connection').first()
  await queue.waitFor()
  await queue.locator('..').evaluate((node) => node.scrollIntoView({ block: 'center' }))
  await page.screenshot({ path: `${out}/queue-unavailable.png` })
  await page.setViewportSize({ width: 375, height: 844 })
  await queue.locator('..').evaluate((node) => node.scrollIntoView({ block: 'center' }))
  await page.screenshot({ path: `${out}/queue-unavailable-375.png` })
  await page.setViewportSize({ width: 1440, height: 960 })
  await nav('System').click()
  await page.evaluate(() => {
    const url = new URL(location.href)
    url.searchParams.set('system_section', 'queue')
    history.pushState(history.state, '', url)
    dispatchEvent(new PopStateEvent('popstate', { state: history.state }))
  })
  const systemQueue = page.locator('#queue').getByText('Durable Queue is disabled for this connection')
  await systemQueue.waitFor()
  assert.equal(paths.filter((path) => path === '/queue/stats').length, 1)
  assert.equal(paths.filter((path) => path === '/queue/jobs').length, 0)
  await systemQueue.locator('..').evaluate((node) => node.scrollIntoView({ block: 'center' }))
  await page.screenshot({ path: `${out}/system-queue-unavailable.png` })
  await nav('Overview').click()
  offline = true
  await page.getByRole('button', { name: 'Refresh all' }).click()
  await page.getByText('Cannot reach AgentOS.', { exact: false }).waitFor()
  await page.screenshot({ path: `${out}/connection-offline.png` })
  offline = false
  await page.reload()
  await page.getByText(/Token required|Connect to AgentOS/i).first().waitFor()
  assert.equal(paths.filter((path) => path === '/queue/stats').length, 1)
  assert.equal(paths.filter((path) => path === '/queue/jobs').length, 0)
  console.log('PASS documentation screenshots created from synthetic responses')
} finally {
  await browser.close()
}
