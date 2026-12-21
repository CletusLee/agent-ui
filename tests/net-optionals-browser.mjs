// Production UI with isolated, read-only AgentOS responses.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const browser = await chromium.launch({ channel: 'chrome', headless: true })
const page = await browser.newPage()
const api = 'http://127.0.0.1:7899'
const ui = process.env.NET_UI_URL || 'http://127.0.0.1:3215'
const paths = []
let approvalsEnabled = false
await page.route(api + '/**', async (route) => {
  const request = route.request()
  const path = new URL(request.url()).pathname
  paths.push(path)
  assert.equal(request.method(), 'GET')
  let status = 200
  let json = { data: [], meta: { page: 1, total_count: 0, total_pages: 0 } }
  if (path === '/health') json = { status: 'ok' }
  if (path === '/info') json = { agno_version: '3.2.1', os_id: 'fixture' }
  if (path === '/config') json = { agents: [], teams: [], workflows: [], session: { dbs: [] } }
  if (path === '/queue/stats') json = { counts: {}, oldest_queued_age_seconds: null }
  if ((path === '/approvals' && !approvalsEnabled) || path === '/schedules') {
    status = 503
    json = { detail: { code: 'not_configured' } }
  }
  await route.fulfill({ status, json, headers: { 'access-control-allow-origin': '*' } })
})
try {
  await page.goto(ui + '/?view=control')
  const dialog = page.locator('dialog[open]')
  await page.locator('.cp-title').getByText('Add AgentOS').click()
  await dialog.getByLabel('Connection name').fill('Optional fixture')
  await dialog.getByLabel('AgentOS URL').fill(api)
  await dialog.getByLabel(/Connect without/).check()
  await dialog.getByRole('button', { name: 'Save & switch' }).click()
  await dialog.waitFor({ state: 'hidden' })
  const nav = (name) => page.locator('nav[aria-label=Workspace]:visible').getByText(name, { exact: true })
  const replies = Promise.all(['approvals', 'schedules'].map((path) =>
    page.waitForResponse((r) => r.url().includes('/' + path) && r.status() === 503)))
  await nav('Overview').click()
  await replies
  await nav('Control Plane').click()
  await page.getByText('Operations', { exact: true }).first().click()
  const approvals = page.locator('section[role=status]').filter({ hasText: 'Approvals' })
  const schedules = page.locator('section[role=status]').filter({ hasText: 'Schedules' })
  await approvals.waitFor()
  await schedules.waitFor()
  assert.equal(paths.filter((x) => x === '/approvals').length, 1)
  assert.equal(paths.filter((x) => x === '/schedules').length, 1)
  approvalsEnabled = true
  await approvals.getByRole('button', { name: 'Recheck' }).click()
  await page.getByText('No visible pending approvals.').waitFor()
  assert.equal(paths.filter((x) => x === '/approvals').length, 2)
  assert.equal(paths.filter((x) => x === '/schedules').length, 1)
  console.log('PASS optional source isolation and operation-specific recovery')
} finally {
  await browser.close()
}
