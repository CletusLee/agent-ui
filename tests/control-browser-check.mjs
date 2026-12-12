// Optional end-to-end checks against already running loopback servers.
// Use an isolated Chrome context. No real AgentOS service or keys are needed.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { parseArgs } from 'node:util'

const { values } = parseArgs({
  options: {
    manual: { type: 'boolean' },
    port: { type: 'string', default: '3000' }
  }
})
assert.match(values.port, /^\d+$/)
const direct = 'http://127.0.0.1:' + values.port
const sample = 'http://127.0.0.1:3198'
const { chromium } = createRequire(import.meta.url)('playwright-core')
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const external = []
const errors = []
const output = 'coverage/control-check/'
mkdirSync(output, { recursive: true })
const btn = (root, name) => root.getByRole('button', { name, exact: true })
const rows = (page) => page.locator('.cp-row[data-selected]')
const capture = async (p, name) => {
  const width = p.viewportSize().width
  assert.ok(
    await p.evaluate(() =>
      [
        document.documentElement,
        ...document.querySelectorAll('.agent-ui-topbar, .cp-page')
      ].every((el) => el.scrollWidth <= el.clientWidth + 1)
    ),
    'horizontal overflow on ' + name
  )
  await p.screenshot({
    path: output + name + '-' + width + '.jpg',
    quality: 90
  })
}

async function pageFor(context, origin, width) {
  const page = await context.newPage()
  page.setDefaultTimeout(16000)
  await page.setViewportSize({ width, height: width === 375 ? 844 : 960 })
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) => {
    const url = route.request().url()
    if (url.startsWith(origin + '/')) return route.continue()
    external.push(new URL(url).origin)
    return route.abort()
  })
  return page
}

async function go(p, url) {
  const response = await p.goto(url, { timeout: 95000 })
  assert.equal(response.status(), 200)
  return response
}

async function verifyDirect(context, width) {
  const p = await pageFor(context, direct, width)
  const bookmark = direct + '/?view=control&mock=1&suite=preview#mock/chat'
  await go(p, bookmark)
  await p.getByText('Add your first AgentOS').waitFor()
  assert.equal(await rows(p).count(), 0)
  assert.match(await p.locator('.agent-ui-connection').innerText(), /Direct/)
  assert.equal(
    await p.evaluate(() => !!window.fixture || !!window.installControlData),
    false
  )
  assert.equal(
    await p.locator('script[src*="control-"],.sample-notice').count(),
    0
  )
  await capture(p, 'direct-empty')
  await btn(p.locator('.cp-title'), 'Add AgentOS').click()
  const dialog = p.locator('dialog[open]')
  await dialog.getByLabel('Connection name').fill('Factory Local')
  await dialog.getByLabel('AgentOS URL').fill(direct)
  await btn(dialog, 'Test connection').click()
  await dialog
    .getByText(/404 Not found/)
    .nth(1)
    .waitFor()
  await dialog.getByText(/Skipped/).waitFor()
  await capture(p, 'direct-404')
  await btn(dialog, 'Cancel').click()
  await p.reload()
  await p.getByText('Add your first AgentOS').waitFor()
  // A stale bookmark or a persisted field must never restore verification.
  await p.evaluate(() => {
    localStorage.setItem('mock', 'true')
    localStorage.setItem(
      'endpoint-storage',
      JSON.stringify({
        version: 1,
        activeId: 'A',
        mode: 'mock',
        connections: ['Factory Local', 'Factory Development'].map(
          (name, i) => ({
            id: i ? 'B' : 'A',
            name,
            environment: i ? 'DEV' : 'LOCAL',
            baseUrl: location.origin + (i ? '/qa/b' : '/qa/a'),
            token: 'discard-me',
            checks: { config: { ok: true } },
            mock: true
          })
        )
      })
    )
  })
  await p.reload()
  await rows(p).nth(1).waitFor()
  assert.equal(await p.locator('[data-connected=true]').count(), 0)
  assert.equal(
    await p.evaluate(() =>
      localStorage.getItem('endpoint-storage').includes('discard-me')
    ),
    false
  )
  await p.locator('.agent-ui-connection').click()
  await dialog.getByText('Unknown').waitFor()
  await dialog.getByText(direct + '/qa/a', { exact: true }).waitFor()
  await btn(dialog, 'Close').click()
  await p.goto(direct + '/?view=chat&suite=stream')
  await p.locator('main').waitFor()
  assert.equal(await p.locator('textarea:not(:disabled)').count(), 0)
  assert.equal(await p.locator('.sample-notice').count(), 0)
  await capture(p, 'direct-chat-locked')
  console.log('PASS direct', width, 'empty, 404, stale storage, locked Chat')
  await verifyDirectTargets(p, width)
  return p
}

// Browser-only responses on two dedicated local paths. Exercise real direct
// selection and a failed POST without sending a message to an AgentOS.
async function verifyDirectTargets(p, width) {
  const log = []
  const dialog = p.locator('dialog[open]')
  await p.route(direct + '/qa/**', (route) => {
    const request = route.request()
    const [, , id, ...parts] = new URL(request.url()).pathname.split('/')
    const key = parts.join('/')
    log.push([request.method(), id, key])
    const agent = { id: 'reviewer', name: 'Test target ' + id, db_id: 'main' }
    const data = {
      health: { status: 'ok' },
      info: { agno_version: '3.2.1', os_id: 'target-' + id },
      config: { agents: [agent], teams: [], workflows: [] },
      agents: [agent],
      teams: [],
      sessions: []
    }
    if (request.method() === 'POST') return route.fulfill({ status: 503 })
    return Object.hasOwn(data, key)
      ? route.fulfill({ json: data[key] })
      : route.fulfill({ status: 404 })
  })
  await go(p, direct + '/?view=control')
  for (const [index, id] of ['a', 'b'].entries()) {
    await btn(rows(p).nth(index), 'Add token').click()
    await dialog.locator('input[type=password]').fill('browser-test-only-' + id)
    await btn(dialog, index ? 'Save & switch' : 'Save changes').click()
    await dialog.waitFor({ state: 'detached' })
    const source = p.locator('.agent-ui-connection[data-connected=true]')
    await source.waitFor()
    const count = log.length
    await source.click()
    await dialog.getByText('target-' + id, { exact: true }).waitFor()
    await dialog.getByText(direct + '/qa/' + id, { exact: true }).waitFor()
    await dialog.getByText(/200 Readable/).waitFor()
    assert.equal(log.length, count, 'opening details must not poll the server')
    await btn(dialog, 'Close').click()
  }
  await btn(p.locator('aside'), 'Chat').click()
  const input = p.locator('textarea:not(:disabled)')
  await input.fill('Unavailable service test')
  await Promise.all([
    p.waitForResponse((response) => response.status() === 503),
    btn(p, 'Send').click()
  ])
  await btn(p, 'Send').waitFor()
  assert.deepEqual(
    log.filter(([method]) => method === 'POST'),
    [['POST', 'b', 'agents/reviewer/runs']]
  )
  assert.doesNotMatch(
    await p.locator('main').innerText(),
    /SIMULATED|COMPLETED/
  )
  assert.equal(await p.evaluate(() => !!window.fixture), false)
  console.log(
    'PASS direct',
    width,
    'two verified targets, cached details, one 503 POST, no synthetic reply'
  )
}

async function blocked(context) {
  const p = await pageFor(context, sample, 1440)
  await p.route('**/control-fixture.js', (r) => r.abort())
  const response = await go(p, sample + '/?view=chat')
  assert.match(
    response.headers()['content-security-policy'],
    /connect-src 'self' ws:\/\/127\.0\.0\.1:3198;/
  )
  await p.getByText(/Simulation stopped/).waitFor()
  assert.equal(await p.locator('main,textarea,.agent-ui-shell').count(), 0)
  assert.equal(await p.evaluate(() => !!window.fixture), false)
  await capture(p, 'blocked')
  await p.close()
  console.log('PASS blocked interceptor, CSP, no workspace')
}

async function verifyManual(context, width) {
  const p = await pageFor(context, sample, width)
  await go(p, sample + '/?view=control&suite=stream')
  await rows(p).nth(4).waitFor()
  const dialog = p.locator('dialog[open]')
  const banner = p.getByText('MOCK DEVELOPMENT MODE')
  const source = btn(p, 'Simulated')
  await banner.waitFor()
  await source.waitFor()
  assert.equal(await rows(p).count(), 5)
  assert.equal(
    await p
      .locator(
        'input[type=password],script[src*="control-tests"],script[src*="control-frontend"],script[src*="search-views"]'
      )
      .count(),
    0
  )
  assert.equal(await p.getByText(/^(Export|Import|Auth token)$/i).count(), 0)
  await capture(p, 'mock')
  await source.click()
  await dialog.getByText('sample-local-1').waitFor()
  await capture(p, 'mock-source')
  await btn(dialog, 'Close').click()
  for (const [index, label] of [
    'Healthy',
    'Healthy',
    '403',
    'Missing credentials',
    'Offline'
  ].entries()) {
    await rows(p).nth(index).locator('.cp-name').click()
    await p
      .locator('.sample-checks .cp-footnote')
      .getByText(new RegExp(label))
      .waitFor()
  }
  for (const [value, label] of [
    ['missing', 'Skipped'],
    ['401', '401'],
    ['403', '403'],
    ['offline', 'Unreachable'],
    ['normal', '200 Readable']
  ]) {
    await btn(p, 'Test scenarios').click()
    await dialog.getByRole('button', { name: /Factory Local/ }).click()
    await dialog.getByLabel('Test scenario').selectOption(value)
    assert.equal(await dialog.locator('[type=password]').count(), 0)
    if (value === '401') await capture(p, 'mock-scenario')
    await btn(dialog, 'Apply scenario').click()
    await p
      .locator('.sample-checks .cp-tag')
      .last()
      .filter({ hasText: label })
      .waitFor()
    assert.equal(
      await p.locator('[data-connected=true]').count(),
      value === 'normal' ? 1 : 0
    )
  }
  await btn(p, 'Add example').click()
  await btn(dialog, 'Add example').click()
  await rows(p).nth(5).waitFor()
  await btn(p, 'Reset examples').click()
  await btn(dialog, 'Reset examples').click()
  await rows(p).nth(5).waitFor({ state: 'detached' })
  await rows(p).nth(4).waitFor()
  await btn(rows(p).nth(1), 'Switch').click()
  await p.locator('.cp-switch').getByText('Factory Development').waitFor()
  await btn(p, 'Operations').click()
  await p
    .locator('[aria-label="Needs attention"] .cp-head select')
    .selectOption('main')
  const failed = p
    .locator('.cp-event')
    .filter({ hasText: 'Run failed' })
    .first()
  await failed.locator('summary').click()
  await failed
    .getByText(/session-052/)
    .first()
    .waitFor()
  await banner.waitFor()
  await source.waitFor()
  await capture(p, 'mock-operations')
  await btn(p.locator('aside'), 'Chat').click()
  const message = p.locator('textarea:not(:disabled)')
  await message.fill('你能做什麼？')
  await btn(p, 'Send').click()
  await p
    .locator('main')
    .getByText('SIMULATED', { exact: true })
    .first()
    .waitFor()
  await btn(p, 'Send').waitFor()
  await banner.waitFor()
  await source.waitFor()
  assert.match(await p.locator('main').innerText(), /Reviewer B/)
  await capture(p, 'mock-chat')
  await p.locator('.cp-switch button').click()
  await dialog.getByRole('button', { name: /Factory Local/ }).click()
  await p.locator('.cp-switch').getByText('Factory Local').waitFor()
  await message.waitFor()
  await banner.waitFor()
  await source.waitFor()
  assert.doesNotMatch(await p.locator('main').innerText(), /Reviewer B/)
  // Force an in-flight error after activation. The real composer must recover.
  await p.evaluate(() => {
    window.fixture.scenarios.A = 'offline'
  })
  await message.fill('Expected offline test')
  await btn(p, 'Send').click()
  await p.waitForFunction(
    () => window.fixture.calls.filter((c) => c.method === 'POST').length === 2
  )
  await btn(p, 'Send').waitFor()
  assert.equal(await btn(p, 'Stop').count(), 0)
  assert.doesNotMatch(await p.locator('main').innerText(), /SIMULATED/)
  assert.deepEqual(await p.evaluate(() => window.fixture.violations), [])
  assert.equal(await p.evaluate(() => window.fixture.streams.length), 0)
  await p.reload()
  await p.locator('.cp-switch').getByText('Factory Local').waitFor()
  assert.equal(await p.evaluate(() => window.fixture.scenario('A')), 'normal')
  console.log(
    'PASS manual',
    width,
    '5 profiles, scenarios, reset, switch, Chat success and failure'
  )
  await p.close()
}

try {
  for (const width of [1440, 375]) {
    const context = await browser.newContext()
    const p = await verifyDirect(context, width)
    if (values.manual) {
      if (width === 1440) await blocked(context)
      const before = await p.evaluate(() =>
        localStorage.getItem('endpoint-storage')
      )
      await verifyManual(context, width)
      assert.equal(
        await p.evaluate(() => localStorage.getItem('endpoint-storage')),
        before
      )
    }
    await context.close()
  }
  assert.deepEqual(external, [])
  assert.deepEqual(errors, [])
  console.log('PASS no off-origin requests or browser errors')
} finally {
  await browser.close()
}
