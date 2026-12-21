import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const browser = await chromium.launch({ channel: 'chrome', headless: true })
const page = await browser.newPage()
const api = 'http://127.0.0.1:7899'
const ui = process.env.NET_UI_URL || 'http://127.0.0.1:3216'
const mode = { knowledge: 'missing', traces: 'error', metrics: 'missing' }
const calls = []
await page.route(api + '/**', async (route) => {
  const path = new URL(route.request().url()).pathname
  calls.push(path)
  let status = 200
  let json = { data: [], meta: { page: 1, total_count: 0, total_pages: 0 } }
  if (path === '/health') json = { status: 'ok' }
  if (path === '/info') json = { agno_version: '3.2.1', os_id: 'fixture' }
  if (path === '/config') json = { agents: [], teams: [], workflows: [], session: { dbs: [] } }
  if (path === '/queue/stats') json = { counts: {}, oldest_queued_age_seconds: null }
  if (path === '/knowledge/config') {
    if (mode.knowledge === 'missing') { status = 503; json = { detail: 'No knowledge base is available on this AgentOS.' } }
    else json = { name: 'Fixture Knowledge', vector_dbs: [] }
  }
  if (path === '/traces' && mode.traces === 'error') { status = 503; json = { detail: 'temporary' } }
  if (path === '/metrics') {
    if (mode.metrics === 'missing') { status = 503; json = { detail: { code: 'not_configured' } } }
    else json = { metrics: [] }
  }
  await route.fulfill({ status, json, headers: { 'access-control-allow-origin': '*' } })
})
try {
  await page.goto(ui + '/?view=control')
  const dialog = page.locator('dialog[open]')
  await page.locator('.cp-title').getByText('Add AgentOS').click()
  await dialog.getByLabel('Connection name').fill('Optional data fixture')
  await dialog.getByLabel('AgentOS URL').fill(api)
  await dialog.getByLabel(/Connect without/).check()
  await dialog.getByRole('button', { name: 'Save & switch' }).click()
  await dialog.waitFor({ state: 'hidden' })
  const nav = (name) => page.locator('nav[aria-label=Workspace]:visible').getByText(name, { exact: true })
  await nav('Data').click()
  await page.getByRole('navigation', { name: 'Data type' }).getByRole('button', { name: 'Knowledge' }).click()
  await page.getByText('Configure Knowledge with a contents database.', { exact: false }).first().waitFor()
  mode.knowledge = 'ready'
  await page.getByRole('button', { name: 'Recheck' }).click()
  await page.getByText('Fixture Knowledge', { exact: false }).first().waitFor()
  await nav('Observe').click()
  await page.getByText(/AgentOS returned 503/).first().waitFor()
  mode.traces = 'ready'
  const tracesReady = page.waitForResponse((r) => new URL(r.url()).pathname === '/traces' && r.status() === 200)
  await page.locator('section[aria-label="Native traces"]').getByRole('button', { name: 'Retry', exact: true }).click()
  await tracesReady
  await page.getByRole('tab', { name: 'Metrics' }).click()
  await page.getByText('The service reports missing configuration.', { exact: false }).first().waitFor()
  mode.metrics = 'ready'
  const metricsReady = page.waitForResponse((r) => new URL(r.url()).pathname === '/metrics' && r.status() === 200)
  await page.getByRole('button', { name: 'Recheck' }).click()
  await metricsReady
  assert(calls.filter((x) => x === '/knowledge/config').length >= 2)
  assert(calls.filter((x) => x === '/traces').length >= 2)
  assert(calls.filter((x) => x === '/metrics').length >= 2)
  console.log('PASS Knowledge, Traces and Metrics classification and recovery')
} finally {
  await browser.close()
}
