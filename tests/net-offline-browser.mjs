import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const browser = await chromium.launch({ channel: 'chrome', headless: true })
const page = await browser.newPage()
const api = 'http://127.0.0.1:7899'
const ui = process.env.NET_UI_URL || 'http://127.0.0.1:3216'
let mode = 'online'
let probes = 0
let releaseTimeout
const timeoutResponse = new Promise((resolve) => { releaseTimeout = resolve })
await page.route(api + '/**', async (route) => {
  const path = new URL(route.request().url()).pathname
  if (path === '/health') probes++
  if (mode === 'queue-timeout' && path === '/queue/stats') {
    await timeoutResponse
    return route.abort('failed').catch(() => {})
  }
  if (mode === 'offline' || (mode === 'queue-failure' && path === '/queue/stats')) return route.abort('failed')
  let json = { data: [], meta: { page: 1, total_count: 0, total_pages: 0 } }
  if (path === '/health') json = { status: 'ok' }
  if (path === '/info') json = { agno_version: '3.2.1', os_id: 'fixture' }
  if (path === '/config') json = { agents: [], teams: [], workflows: [], session: { dbs: [] } }
  if (path === '/queue/stats') json = { counts: {}, oldest_queued_age_seconds: null }
  await route.fulfill({ status: 200, json, headers: { 'access-control-allow-origin': '*' } })
})
try {
  await page.goto(ui + '/?view=control')
  const dialog = page.locator('dialog[open]')
  await page.locator('.cp-title').getByText('Add AgentOS').click()
  await dialog.getByLabel('Connection name').fill('Connectivity fixture')
  await dialog.getByLabel('AgentOS URL').fill(api)
  await dialog.getByLabel(/Connect without/).check()
  await dialog.getByRole('button', { name: 'Save & switch' }).click()
  await dialog.waitFor({ state: 'hidden' })
  mode = 'queue-failure'
  await page.locator('nav[aria-label=Workspace]:visible').getByText('Overview', { exact: true }).click()
  await page.getByRole('button', { name: 'Retry Queued jobs' }).waitFor()
  await page.waitForTimeout(300)
  assert.equal(await page.getByText('Cannot reach AgentOS.', { exact: false }).count(), 0)
  mode = 'queue-timeout'
  await page.getByRole('button', { name: 'Retry Queued jobs' }).click()
  await page.getByText(/timed out/i).first().waitFor()
  assert.equal(await page.getByText('Cannot reach AgentOS.', { exact: false }).count(), 0)
  releaseTimeout()
  mode = 'offline'
  const before = probes
  await page.getByRole('button', { name: 'Refresh all' }).click()
  await page.getByText('Cannot reach AgentOS.', { exact: false }).waitFor()
  await page.getByRole('button', { name: /Direct · Unreachable/ }).waitFor()
  await page.waitForTimeout(300)
  assert(probes - before <= 2, 'one shared probe plus the normal health refresh')
  assert.equal(await page.getByRole('button', { name: 'Retry Queued jobs' }).count(), 0)
  mode = 'online'
  await page.getByRole('button', { name: 'Check connection again' }).click()
  await page.getByText('Cannot reach AgentOS.', { exact: false }).waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: /Direct · Connected/ }).waitFor()
  await page.getByRole('button', { name: 'Refresh all' }).click()
  await page.getByText('Queued jobs', { exact: true }).waitFor()
  console.log('PASS isolated source failure, shared offline check and connection recovery')
} finally {
  releaseTimeout()
  await browser.close()
}
