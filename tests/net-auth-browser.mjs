import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const browser = await chromium.launch({ channel: 'chrome', headless: true })
const page = await browser.newPage()
page.setDefaultTimeout(8000)
const ui = process.env.NET_UI_URL || 'http://127.0.0.1:3216'
const api = 'http://127.0.0.1:7899'
let authRejected = false
await page.route(api + '/**', async (route) => {
  const path = new URL(route.request().url()).pathname
  let status = 200
  let json = { data: [], meta: { page: 1, total_count: 0, total_pages: 0 } }
  if (path === '/health') json = { status: 'ok' }
  if (path === '/info') json = { agno_version: '3.2.1', os_id: 'fixture' }
  if (path === '/config') json = { agents: [], teams: [], workflows: [], session: { dbs: [] } }
  if (path === '/queue/stats') json = { counts: { queued: 4 }, oldest_queued_age_seconds: null }
  if (path === '/approvals') { status = authRejected ? 401 : 403; json = { detail: 'hidden' } }
  if (path === '/schedules') { status = 404; json = { detail: 'hidden' } }
  await route.fulfill({ status, json, headers: { 'access-control-allow-origin': '*' } })
})
try {
  await page.goto(ui + '/?view=control')
  const dialog = page.locator('dialog[open]')
  await page.locator('.cp-title').getByText('Add AgentOS').click()
  await dialog.getByLabel('Connection name').fill('Auth fixture')
  await dialog.getByLabel('AgentOS URL').fill(api)
  await dialog.getByLabel(/Connect without/).check()
  await dialog.getByRole('button', { name: 'Save & switch' }).click()
  await dialog.waitFor({ state: 'hidden' })
  await page.locator('nav[aria-label=Workspace]:visible').getByText('Overview', { exact: true }).click()
  await page.getByText(/does not have permission/i).first().waitFor()
  await page.getByText(/endpoint is unavailable/i).first().waitFor()
  assert(await page.getByText('4', { exact: true }).count())
  assert.equal(await page.getByText('Durable Queue is disabled for this connection').count(), 0)
  authRejected = true
  await page.getByRole('button', { name: 'Retry Pending approvals' }).click()
  await page.getByText(/Token required|Token rejected|Connect to AgentOS/i).first().waitFor()
  console.log('PASS source-specific 403, unknown 404 and connection-level 401')
} finally {
  await browser.close()
}
