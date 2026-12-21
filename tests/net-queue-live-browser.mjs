// Read-only against the temporary native AgentOS example and local production UI.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const browser = await chromium.launch({ channel: 'chrome', headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
const requests = []
page.on('request', (request) => {
  if (new URL(request.url()).origin === 'http://127.0.0.1:7815') {
    requests.push({ path: new URL(request.url()).pathname, method: request.method() })
  }
})
try {
  await page.goto('http://127.0.0.1:3215/?view=control')
  const dialog = page.locator('dialog[open]')
  await page.locator('.cp-title').getByText('Add AgentOS').click()
  await dialog.getByLabel('Connection name').fill('Native read-only fixture')
  await dialog.getByLabel('AgentOS URL').fill('http://127.0.0.1:7815')
  await dialog.getByLabel(/Connect without/).check()
  await dialog.getByRole('button', { name: 'Save & switch' }).click()
  await dialog.waitFor({ state: 'hidden' })
  const nav = (name) => page.locator('nav[aria-label=Workspace]:visible').getByText(name, { exact: true })
  await nav('Overview').click()
  await page.waitForResponse((response) => response.url().endsWith('/queue/stats') && response.status() === 503)
  await page.getByText('Queued jobs', { exact: true }).waitFor({ state: 'hidden' })
  await nav('Control Plane').click()
  await page.getByText('Operations', { exact: true }).first().click()
  await page.getByText('Durable Queue is disabled for this connection').first().waitFor()
  assert.equal(requests.filter((r) => r.path === '/queue/stats').length, 1)
  assert.equal(requests.filter((r) => r.path === '/queue/jobs').length, 0)
  assert(requests.every((r) => r.method === 'GET'))
  assert.equal(await page.getByText('AgentOS returned HTTP 503.', { exact: false }).count(), 0)
  await page.setViewportSize({ width: 375, height: 844 })
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1))
  console.log('PASS native Agno 3.2.1: 503 classified, cross-page requests suppressed, 375px, GET-only')
} finally {
  await browser.close()
}
