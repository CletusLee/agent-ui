// From the repository root with playwright-core on NODE_PATH, start the
// four isolated 3.2.1 fixtures in docs/native-agentos.md and production UI
// on 3215. The first three commands submit runs to the offline model only.
// node tests/native-browser.mjs --production --fixture --runs --data --workspaces --regression
// node tests/native-browser.mjs --production --bearer --runs --data --workspaces --regression
// node tests/native-browser.mjs --production --postgres --runs --data --workspaces --regression
// node tests/native-workspaces.mjs
// The last command is a read-only comparison of SQLite Bearer on 7817 and
// public PostgreSQL on 7818. All reports go to coverage/ui-native-05/production.
// Replace --production with --isolated for native-browser.mjs on dev port
// 3216. Dev selects Bearer by default, and --postgres selects public access.
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)('playwright-core')
const origin = 'http://127.0.0.1:3215'
const output = 'coverage/ui-native-05/production/'
const profiles = [
  { name: 'SQLite', port: 7817, model: 'local-reply', secured: true },
  { name: 'PostgreSQL', port: 7818, model: 'local-reply-pg', secured: false }
]
const token = 'native-example-local' // Fixed test-only credential in native_fixture.py.
const urlFor = (profile) => 'http://127.0.0.1:' + profile.port
await mkdir(output, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome' })
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
page.setDefaultTimeout(12000)
const errors = []
const reads = {}
page.on('pageerror', (e) => errors.push(e.name))
page.on('request', (r) => {
  const url = new URL(r.url())
  const profile = profiles.find((p) => url.origin === urlFor(p))
  const auth = r.headers().authorization
  if (auth && !profile?.secured) errors.push('Credential left secured scope')
  if (!profile) return
  if (r.method() !== 'GET' || url.pathname.startsWith('/factory/'))
    errors.push('Unexpected API request')
  if (
    profile.secured &&
    !['/health', '/info'].includes(url.pathname) &&
    auth !== 'Bearer ' + token
  )
    errors.push('Unexpected credential')
})
page.on('response', (response) => {
  const url = new URL(response.url())
  const profile = profiles.find((p) => url.origin === urlFor(p))
  if (!profile) return
  const path = url.pathname
    .replace(/\/sessions\/.+/, '/sessions/{history}')
    .replace(/\/(agents|teams|workflows)\/[^/]+/, '/$1/{id}')
  const key = [
    profile.name,
    response.request().method(),
    path,
    response.status()
  ].join(' ')
  reads[key] = (reads[key] ?? 0) + 1
  // This fixture intentionally has no queue worker.
  const unconfiguredQueue =
    /^\/queue\/(stats|jobs)$/.test(path) && response.status() === 503
  if (!response.ok() && !unconfiguredQueue) errors.push(key)
})
const report = { browser: browser.version(), workspaces: [], reads }
const button = (name) => page.getByRole('button', { name, exact: true }).first()
const enter = async (locator) => {
  await locator.focus()
  await page.keyboard.press('Enter')
}
const nav = (name) =>
  enter(
    page
      .locator('nav[aria-label="Workspace"]:visible')
      .getByText(name, { exact: true })
  )
const dialog = page.locator('dialog[open]')

async function checkProfile(profile) {
  await page.locator('.cp-title').getByText('Add AgentOS').click()
  await dialog.getByLabel('Connection name').fill(profile.name)
  await dialog.getByLabel('AgentOS URL').fill(urlFor(profile))
  if (profile.secured) await dialog.locator('input[type=password]').fill(token)
  else await dialog.getByLabel(/Connect without/).check()
  await enter(button('Save & switch'))
  await dialog.waitFor({ state: 'hidden' })

  await nav('Overview')
  const deployment = page.locator('[aria-labelledby="overview-deployment"]')
  await deployment.getByText('OK', { exact: true }).waitFor()
  await deployment.getByText(/3\.2\.1/).waitFor()
  await deployment.getByText(urlFor(profile), { exact: true }).waitFor()
  const cards = page.locator('[aria-labelledby="overview-components"] a')
  for (const label of ['Agents', 'Teams', 'Workflows']) {
    await cards
      .filter({ hasText: label })
      .getByText('1', { exact: true })
      .waitFor()
  }
  await nav('Tools')
  await page.getByText('2/2 runtime components checked').waitFor()
  assert.equal(
    await page
      .locator('[aria-label="Catalog type"]')
      .getByText('Skills')
      .count(),
    0
  )
  await enter(button('Models'))
  await page.getByText(profile.model, { exact: true }).first().waitFor()
  await page
    .getByText('Offline', { exact: true })
    .filter({ visible: true })
    .first()
    .waitFor()
  await nav('System')
  await page.getByText('AgentOS deployment', { exact: true }).first().waitFor()
  await page.getByText('3.2.1', { exact: true }).first().waitFor()
  for (const [label, name] of [
    ['Agents', 'Writer'],
    ['Teams', 'Editors'],
    ['Workflows', 'Draft']
  ]) {
    const component = page
      .locator('details')
      .filter({ hasText: label + ' · 1' })
    await enter(component.locator('summary').first())
    await component.getByText(name, { exact: true }).first().waitFor()
  }
  await nav('Control Plane')
  await enter(button('Operations'))
  const control = page
    .locator('.cp-panel')
    .filter({ hasText: 'Active deployment' })
  await control.getByText(profile.name, { exact: true }).waitFor()
  await control.getByText('3.2.1', { exact: true }).waitFor()
  await enter(button('Configuration Diff'))
  report.workspaces.push({
    profile: profile.name,
    auth: profile.secured ? 'Bearer' : 'Public',
    overview: {
      version: '3.2.1',
      health: 'OK',
      agents: 1,
      teams: 1,
      workflows: 1
    },
    tools: {
      runtimeComponents: 2,
      model: profile.model,
      provider: 'Offline',
      skillsHidden: true
    },
    system: ['Writer', 'Editors', 'Draft'],
    operations: '3.2.1'
  })
  console.log(profile.name, 'Overview, Tools, System and Operations verified')
}

try {
  await page.goto(origin + '/?view=control')
  await checkProfile(profiles[0])
  await enter(button('Capture & keep A'))
  await button('Clear A').waitFor()
  await enter(
    page.locator('nav[aria-label="Control Plane"]').getByText(/Connections/)
  )
  await checkProfile(profiles[1])
  await page
    .locator('.cp-pair h3')
    .getByText('A · SQLite', { exact: true })
    .waitFor()
  await enter(button('Capture B'))
  await button('Clear B').waitFor()
  await page
    .locator('.cp-pair h3')
    .getByText('B · PostgreSQL', { exact: true })
    .waitFor()
  const diff = page.getByLabel('Configuration differences')
  await diff.getByText('3 of 3 components', { exact: true }).waitFor()
  await page.getByLabel('Difference filter').selectOption('Different')
  await page.getByLabel('Find component or tool').fill('writer')
  await diff.getByText('1 of 3 components', { exact: true }).waitFor()
  const writer = diff
    .locator('details')
    .filter({ hasText: 'agent/writer' })
    .first()
  await enter(writer.locator('summary').first())
  const row = writer.getByRole('row').filter({ hasText: 'Model ID' })
  await row.waitFor()
  assert.deepEqual(await row.locator('td').allTextContents(), [
    profiles[0].model,
    profiles[1].model,
    'Different'
  ])
  const tools = writer.getByRole('row').filter({ hasText: 'Tools' })
  assert.deepEqual(await tools.locator('td').allTextContents(), [
    'Unknown',
    'Unknown',
    'Unknown'
  ])
  for (const [width, height] of [
    [1440, 960],
    [375, 812]
  ]) {
    await page.setViewportSize({ width, height })
    await row.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth
      )
    )
    assert(!(await page.locator('body').innerText()).includes(token))
    await page.screenshot({
      path: output + 'configuration-diff-' + width + '.png'
    })
  }
  const stored = await page.evaluate(() =>
    JSON.stringify([localStorage, sessionStorage])
  )
  assert(!stored.includes(token))
  assert(!stored.includes('local-reply-pg'))
  await enter(
    page.locator('nav[aria-label="Control Plane"]').getByText(/Connections/)
  )
  await enter(
    page.locator('.cp-row').filter({ hasText: 'SQLite' })
      .getByRole('button', { name: 'Switch', exact: true })
  )
  await enter(button('Configuration Diff'))
  await page
    .locator('.cp-pair h3')
    .getByText('A · SQLite', { exact: true })
    .waitFor()
  await button('Capture B').waitFor()
  assert.equal(await diff.count(), 0)
  await page.reload()
  await page
    .locator('.cp-panel')
    .getByText('Add token', { exact: true })
    .first()
    .waitFor()
  await enter(button('Configuration Diff'))
  await button('Capture & keep A').waitFor()
  assert(await button('Capture B').isDisabled())
  assert.equal(await diff.count(), 0)
  assert.deepEqual(errors, [])
  report.diff = {
    components: 3,
    filter: 'Different',
    search: 'writer',
    result: 'Model ID differs',
    tools: 'Unknown',
    preservedAcrossSwitch: 'A',
    clearedOnSwitchBack: 'B',
    clearedAfterReload: true,
    widths: [1440, 375],
    keyboard: 'Enter',
    credentialLeak: false,
    factoryRequests: 0
  }
  await writeFile(
    output + 'configuration-diff.json',
    JSON.stringify(report, null, 2) + '\n'
  )
  console.log('SQLite to PostgreSQL Configuration Diff passed')
} finally {
  await browser.close()
}
