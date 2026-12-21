import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const browser = await chromium.launch({ channel: 'chrome', headless: true })
const page = await browser.newPage()
page.setDefaultTimeout(10000)
const api = 'http://127.0.0.1:7899'
const ui = process.env.NET_UI_URL || 'http://127.0.0.1:3216'
const calls = []
const enabled = new Set()
await page.route(api + '/**', async (route) => {
  const url = new URL(route.request().url())
  const path = url.pathname
  const db = url.searchParams.get('db_id') || ''
  calls.push([path, db])
  let status = 200
  let json = { data: [], meta: { page: 1, total_count: 0, total_pages: 0 } }
  if (path === '/health') json = { status: 'ok' }
  if (path === '/info') json = { agno_version: '3.2.1', os_id: 'scope-fixture' }
  if (path === '/config') json = { agents: [], teams: [], workflows: [], session: { dbs: [{ db_id: 'db-a' }, { db_id: 'db-b' }] } }
  if (path === '/queue/stats') json = { counts: {}, oldest_queued_age_seconds: null }
  if (path === '/knowledge/config') json = { name: 'Knowledge ' + (db || 'default') }
  if (path === '/metrics') json = { metrics: [] }
  if (['/knowledge/config', '/metrics', '/traces'].includes(path) && db === 'db-a' && !enabled.has(path)) {
    status = 503
    json = { detail: { code: 'not_configured' } }
  }
  await route.fulfill({ status, json, headers: { 'access-control-allow-origin': '*' } })
})
const nav = (name) => page.locator('nav[aria-label=Workspace]:visible').getByText(name, { exact: true })
const count = (path, db) => calls.filter(([p, d]) => p === path && d === db).length
try {
  await page.goto(ui + '/?view=control')
  const dialog = page.locator('dialog[open]')
  await page.locator('.cp-title').getByText('Add AgentOS').click()
  await dialog.getByLabel('Connection name').fill('DB scope fixture')
  await dialog.getByLabel('AgentOS URL').fill(api)
  await dialog.getByLabel(/Connect without/).check()
  await dialog.getByRole('button', { name: 'Save & switch' }).click()
  await dialog.waitFor({ state: 'hidden' })
  await nav('Data').click()
  await page.getByRole('navigation', { name: 'Data type' }).getByRole('button', { name: 'Knowledge' }).click()
  await page.getByLabel(/^Database/).selectOption('db-a')
  await page.getByText('The service reports missing configuration.', { exact: false }).first().waitFor()
  if (process.env.NET_SCREENSHOTS) await page.screenshot({ path: 'docs/screenshots/net/knowledge-database-unavailable.png' })
  const first = count('/knowledge/config', 'db-a')
  await page.getByRole('button', { name: 'Refresh', exact: true }).first().click()
  await page.waitForTimeout(300)
  assert.equal(count('/knowledge/config', 'db-a'), first)
  await page.getByLabel(/^Database/).selectOption('db-b')
  await page.getByText('Knowledge db-b', { exact: false }).first().waitFor()
  await page.getByLabel(/^Database/).selectOption('db-a')
  await page.getByText('The service reports missing configuration.', { exact: false }).first().waitFor()
  assert.equal(count('/knowledge/config', 'db-a'), first)
  enabled.add('/knowledge/config')
  await page.getByRole('button', { name: 'Recheck' }).click()
  await page.getByText('Knowledge db-a', { exact: false }).first().waitFor()

  for (const [label, path] of [['Metrics', '/metrics'], ['Traces', '/traces']]) {
    await nav('Observe').click()
    await page.getByRole('tab', { name: label }).click()
    const dbSelector = page.getByLabel('AgentOS Database')
    await dbSelector.selectOption('db-a')
    await page.getByText('The service reports missing configuration.', { exact: false }).first().waitFor()
    if (process.env.NET_SCREENSHOTS && label === 'Metrics') await page.screenshot({ path: 'docs/screenshots/net/metrics-database-unavailable.png' })
    const initial = count(path, 'db-a')
    const otherDB = page.waitForResponse((r) => new URL(r.url()).pathname === path && new URL(r.url()).searchParams.get('db_id') === 'db-b' && r.status() === 200)
    await dbSelector.selectOption('db-b')
    await otherDB
    await dbSelector.selectOption('db-a')
    await page.getByText('The service reports missing configuration.', { exact: false }).first().waitFor()
    assert.equal(count(path, 'db-a'), initial)
    enabled.add(path)
    await page.getByRole('button', { name: 'Recheck' }).click()
    await page.waitForFunction(() => !document.body.innerText.includes('The service reports missing configuration.'))
    assert.equal(count(path, 'db-a'), initial + 1)
  }
  console.log('PASS per-database negative evidence, revisit suppression and local re-check')
} finally {
  await browser.close()
}
