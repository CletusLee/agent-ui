// Run against the production UI and the public native SQLite example.
// Only the second pass injects service errors. Neither pass submits runs.
import { createRequire } from 'node:module'
import { mkdir, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

const { chromium } = createRequire(import.meta.url)('playwright-core')
const browser = await chromium.launch({ channel: 'chrome' })
const ui = 'http://127.0.0.1:3215'
const api = 'http://127.0.0.1:7815'
const counts = {}
await mkdir('coverage', { recursive: true })

async function check(inject) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  page.setDefaultTimeout(12000)
  const errors = []
  const requests = []
  const nav = (name) =>
    page
      .locator('nav[aria-label=Workspace]:visible')
      .getByText(name, { exact: true })
  const region = page.locator('#capabilities')
  const feature = (name) =>
    region
      .locator('li')
      .filter({ has: page.getByRole('heading', { name, exact: true }) })
  let recovering = false
  page.on('pageerror', (error) => errors.push(error.name))
  page.on('request', (r) => {
    const { origin, pathname } = new URL(r.url())
    if (origin !== api) return
    if (
      r.method() !== 'GET' ||
      r.headers().authorization ||
      pathname.startsWith('/factory/')
    )
      errors.push('Unexpected request')
    requests.push(pathname)
  })
  page.on('response', (r) => {
    const { origin, pathname } = new URL(r.url())
    if (origin !== api) return
    const path = pathname
      .replace(/\/(agents|teams|workflows|sessions)\/[^/]+/g, '/$1/{id}')
      .replace(/\/runs\/[^/]+/g, '/runs/{id}')
    const key = [
      inject ? 'injected' : 'native',
      r.request().method(),
      path,
      r.status()
    ].join(' ')
    counts[key] = (counts[key] ?? 0) + 1
  })
  if (inject) {
    await page.route(api + '/workflows', (route) =>
      recovering
        ? route.continue()
        : route.fulfill({
            status: 501,
            json: { code: 'unsupported_operation', detail: 'do-not-show-this' }
          })
    )
    await page.route(api + '/approvals**', (route) =>
      route.fulfill({ status: 403, json: { detail: 'do-not-show-this' } })
    )
    await page.route(api + '/schedules**', (route) =>
      route.fulfill({ status: 503, json: { detail: 'do-not-show-this' } })
    )
  }
  try {
    await page.goto(ui + '/?view=control')
    const dialog = page.locator('dialog[open]')
    await page.locator('.cp-title').getByText('Add AgentOS').click()
    await dialog
      .getByLabel('Connection name')
      .fill(inject ? 'Fault simulation' : 'Native SQLite')
    await dialog.getByLabel('AgentOS URL').fill(api)
    await dialog.getByLabel(/Connect without/).check()
    await dialog.getByRole('button', { name: 'Save & switch' }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.deepEqual([...requests].sort(), ['/config', '/health', '/info'])
    await nav('Workflows').click()
    if (inject) {
      await page.getByText('Workflows unavailable').waitFor()
      await nav('Workflows').waitFor({ state: 'hidden' })
      await page.goBack()
      await nav('System').waitFor()
      await page.goForward()
      await page.getByText('Workflows unavailable').waitFor()
      assert.equal(requests.filter((p) => p === '/workflows').length, 1)
    } else {
      await page.getByRole('button', { name: 'Run workflow' }).first().waitFor()
    }
    await nav('System').click()
    await page.getByRole('heading', { name: 'System & integrations' }).waitFor()
    // An SPA route change can inherit the previous page's networkidle state.
    // Wait for this System panel to render its own result before unmounting it.
    await page.locator('#queue').getByText(/Enable a durable queue/).first().waitFor()
    if (inject) {
      await page.locator('#approvals').getByText(/permission/).first().waitFor()
      await page.locator('#schedules').getByText(/Temporarily unavailable/).first().waitFor()
    }
    const link = page.getByRole('link', { name: 'Capabilities', exact: true })
    await link.focus()
    await page.keyboard.press('Enter')
    await region.waitFor()
    await region.getByText(/· Agno 3\.2\.1/).waitFor()
    await page.waitForFunction(
      () => document.activeElement?.id === 'capabilities-heading'
    )
    await feature('Workflows')
      .getByText(inject ? 'Unsupported' : 'Available', { exact: true })
      .waitFor()
    await feature('Durable Queue statistics')
      .getByText('Not configured', { exact: true })
      .waitFor()
    await feature('Skills')
      .getByText('Extension off', { exact: true })
      .waitFor()
    if (inject) {
      await feature('Approvals')
        .getByText('Restricted', { exact: true })
        .waitFor()
      await feature('Schedules').getByText('Error', { exact: true }).waitFor()
      await region.getByText('Settings', { exact: true }).click()
      const mode = region.getByLabel('Feature Visibility')
      await mode.selectOption('all')
      await nav('Workflows').waitFor()
      assert(await nav('Workflows').isDisabled())
      await mode.selectOption('developer')
      await feature('Workflows').getByText('GET /workflows').waitFor()
      await mode.selectOption('automatic')
      await nav('Workflows').waitFor({ state: 'hidden' })
      await region.getByText('Settings', { exact: true }).click()
      assert.equal(requests.filter((p) => p === '/workflows').length, 1)
      assert(!(await region.innerText()).includes('do-not-show-this'))
      await region.getByRole('button', { name: /^Unsupported / }).click()
    }
    for (const width of [1440, 375]) {
      await page.setViewportSize({ width, height: width === 375 ? 844 : 960 })
      await page.locator('main').evaluate((el) => el.scrollTo(0, 0))
      await page.waitForTimeout(300)
      assert(
        await page.evaluate(() =>
          [
            document.documentElement,
            document.querySelector('main'),
            document.querySelector('#capabilities')
          ].every((el) => el.scrollWidth <= el.clientWidth + 1)
        )
      )
      await page.screenshot({
        path:
          'coverage/cap-' +
          (inject ? 'injected' : 'native') +
          '-' +
          width +
          '.png'
      })
    }
    const before = requests.length
    recovering = true
    const button = region.getByRole('button', { name: 'Re-check' })
    await button.focus()
    await page.keyboard.press('Enter')
    await region.getByText(/Connection checked/).waitFor()
    assert.deepEqual(requests.slice(before).sort(), [
      '/config',
      '/health',
      '/info'
    ])
    await page.setViewportSize({ width: 1440, height: 960 })
    await nav('Workflows').click()
    await page.getByRole('button', { name: 'Run workflow' }).first().waitFor()
    assert.equal(requests.filter((p) => p === '/workflows').length, 2)
    assert.deepEqual(errors, [])
    console.log(
      inject ? 'PASS injected' : 'PASS native',
      requests.length,
      'reads, 0 writes, 0 optional requests'
    )
  } catch (error) {
    console.log(counts)
    throw error
  } finally {
    await page.close()
  }
}
try {
  await check(false)
  await check(true)
  await writeFile(
    'coverage/cap-requests.json',
    JSON.stringify(counts, null, 2) + '\n'
  )
} finally {
  await browser.close()
}
