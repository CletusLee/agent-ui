// Run against the local production image. All remote requests are blocked.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const browser = await chromium.launch({ channel: 'chrome', headless: true })
const out = '../pocs/agno/docs/agent-ui-net'
await mkdir(out, { recursive: true })
const origin = 'http://127.0.0.1:3215'
const api = 'http://127.0.0.1:7899'
const requested = []

async function openPage(blockFonts, width) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.origin === api) {
      let json = { data: [], meta: { page: 1, total_count: 0, total_pages: 0 } }
      if (url.pathname === '/health') json = { status: 'ok' }
      if (url.pathname === '/info') json = { agno_version: '3.2.1', os_id: 'font-fixture' }
      if (url.pathname === '/config') json = { agents: [], teams: [], workflows: [], session: { dbs: [] } }
      if (url.pathname === '/queue/stats') json = { counts: {}, oldest_queued_age_seconds: null }
      return route.fulfill({ status: 200, json, headers: { 'access-control-allow-origin': '*' } })
    }
    if (url.origin !== origin) { requested.push(url.origin); return route.abort() }
    if (blockFonts && /\.(woff2?|ttf)(\?|$)/.test(url.pathname)) return route.abort()
    return route.continue()
  })
  await page.goto(origin + '/?view=control')
  const dialog = page.locator('dialog[open]')
  await page.locator('.cp-title').getByText('Add AgentOS').click()
  await dialog.getByLabel('Connection name').fill('Font fixture')
  await dialog.getByLabel('AgentOS URL').fill(api)
  await dialog.getByLabel(/Connect without/).check()
  await dialog.getByRole('button', { name: 'Save & switch' }).click()
  await dialog.waitFor({ state: 'hidden' })
  const nav = (name) => page.locator('nav[aria-label=Workspace]:visible').getByText(name, { exact: true })
  await nav('Overview').click()
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
  await page.setViewportSize({ width, height: width === 375 ? 844 : 960 })
  await page.screenshot({ path: `${out}/overview-${blockFonts ? 'blocked' : 'local'}-${width}.png` })
  await page.setViewportSize({ width: 1440, height: 960 })
  await nav('Chat').click()
  await page.setViewportSize({ width, height: width === 375 ? 844 : 960 })
  await page.evaluate(() => {
    const fixture = document.createElement('div')
    fixture.id = 'font-fallback-fixture'
    fixture.style.cssText = 'position:fixed;bottom:0;right:0;z-index:9999;background:white;color:black;padding:8px;max-width:90vw'
    fixture.innerHTML = '<div style="font-family:var(--font-geist-sans)">字型測試 繁體中文 English 123</div><code style="font-family:var(--font-dm-mono)">const 數字 = 123</code>'
    document.body.append(fixture)
  })
  await page.evaluate(async () => { try { await document.fonts.ready } catch {} })
  const stacks = await page.locator('#font-fallback-fixture').evaluate((root) =>
    [...root.children].map((node) => getComputedStyle(node).fontFamily))
  assert(stacks[0].includes('Microsoft JhengHei UI') && stacks[0].includes('sans-serif'))
  assert(stacks[1].includes('Microsoft JhengHei UI') && stacks[1].includes('monospace'))
  assert(await page.locator('#font-fallback-fixture').evaluate((node) => node.scrollWidth <= node.clientWidth + 1))
  await page.screenshot({ path: `${out}/chat-font-${blockFonts ? 'blocked' : 'local'}-${width}.png` })
  await page.close()
}
try {
  for (const width of [1440, 375]) {
    await openPage(false, width)
    await openPage(true, width)
  }
  assert.deepEqual(requested, [])
  console.log('PASS same-origin fonts, blocked-font fallback and 1440/375px screenshots')
} finally {
  await browser.close()
}
