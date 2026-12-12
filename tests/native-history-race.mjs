// From tests/, start python -m uvicorn native_fixture:sqlite --factory --port 7841.
// Run this file from the repository root against the production UI on 3215.
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)('playwright-core')
const api = 'http://127.0.0.1:7841'
const origin = 'http://127.0.0.1:3215'
const version = (await (await fetch(api + '/info')).json()).agno_version
assert.equal(version, '3.2.1')
const agents = await (await fetch(api + '/agents')).json()
assert(
  agents.some(
    (a) =>
      a.id === 'writer' &&
      a.model?.provider === 'Offline' &&
      a.model?.model === 'local-reply'
  )
)
await mkdir('coverage', { recursive: true })
const browser = await chromium.launch({ channel: 'chrome' })
const report = { version, browser: browser.version(), cases: [] }
const isWriterList = (url) =>
  url.origin === api &&
  url.pathname === '/sessions' &&
  url.searchParams.get('component_id') === 'writer' &&
  url.searchParams.get('type') === 'agent'
const navAgents = (page) =>
  page
    .locator('nav[aria-label="Workspace"]:visible')
    .getByText('Agents', { exact: true })
    .first()
    .click()
const openChat = (page) =>
  page.getByText('Open Chat', { exact: true }).first().click()
const historyButtons = (page) =>
  page.locator('button[title]:has(+ button[aria-label^="Delete session"])')

async function connect(page) {
  await page.goto(origin + '/?view=control')
  await page.locator('.cp-title').getByText('Add AgentOS').click()
  const dialog = page.locator('dialog[open]')
  await dialog.getByLabel('Connection name').fill('History timing')
  await dialog.getByLabel('AgentOS URL').fill(api)
  await dialog.getByLabel(/Connect without/).check()
  await dialog.getByRole('button', { name: 'Save & switch' }).click()
  await dialog.waitFor({ state: 'hidden' })
  await navAgents(page)
}

function waitForCapture(page, captured) {
  return Promise.race([
    captured.promise,
    page.waitForTimeout(10000).then(() => {
      throw Error('Did not capture the initial agent session list')
    })
  ])
}

async function checkHistory(delayed) {
  const mode = delayed ? 'delayed' : 'control'
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  page.setDefaultTimeout(10000)
  const result = { mode, posts: 0, timeline: [] }
  report.cases.push(result)
  const start = Date.now()
  const record = (event) =>
    result.timeline.push({ ms: Date.now() - start, event })
  const captured = Promise.withResolvers()
  const release = Promise.withResolvers()
  const label = 'Session ' + Date.now()
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().startsWith(api + '/')) {
      result.posts++
      record('POST /agents/{id}/runs')
    }
  })
  const click = (name) =>
    page.getByRole('button', { name, exact: true }).first().click()
  try {
    await connect(page)
    // Capture a real pre-run SQLite response. Only its delivery time changes.
    await page.route(
      isWriterList,
      async (route) => {
        const response = await route.fetch()
        const { data } = await response.json()
        result.initialRows = data.length
        record('Captured GET /sessions before the run')
        captured.resolve(route.request().url())
        if (delayed) await release.promise
        record('Released original GET /sessions')
        await route.fulfill({ response })
      },
      { times: 1 }
    )
    const delivered = page.waitForEvent('requestfinished', (r) =>
      isWriterList(new URL(r.url()))
    )
    await openChat(page)
    const input = page.getByPlaceholder(/Write a message/)
    await input.fill(label)
    const listURL = await waitForCapture(page, captured)
    if (!delayed) await delivered
    else {
      const empty = page.getByText('No Session found', { exact: true })
      assert.equal(await empty.count(), 0)
      record('Pending history has no empty-list message')
    }
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url() === api + '/agents/writer/runs'),
      input.press('Enter')
    ])
    assert.equal(response.status(), 200)
    const stream = await response.text()
    assert(stream.includes('RunCompleted'))
    const id = stream.match(/"session_id"\s*:\s*"([^"]+)"/)?.[1]
    assert(id)
    await page
      .getByText('Hello from the local model.', { exact: true })
      .first()
      .waitFor()
    await page.waitForURL((url) => url.searchParams.get('session') === id)
    record('RunCompleted and live reply visible')
    const stored = await (await fetch(listURL)).json()
    result.persisted = stored.data.some(
      (s) => s.session_id === id && s.session_name === label
    )
    assert(result.persisted)
    record('Independent GET /sessions confirms saved session')
    const item = historyButtons(page).filter({ hasText: label })
    if (delayed) {
      result.visibleBeforeRelease = await item.isVisible()
      record(
        result.visibleBeforeRelease ? 'Live row visible' : 'Live row hidden'
      )
    }
    release.resolve()
    await delivered
    await click('New Chat')
    await page.waitForURL((url) => !url.searchParams.has('session'))
    record('New Chat opened')
    result.listed = await item.waitFor({ timeout: 3500 }).then(
      () => true,
      () => false
    )
    record(
      result.listed ? 'New session listed' : 'New session missing from sidebar'
    )
    await page.screenshot({
      path: 'coverage/history-' + mode + '.png',
      mask: [historyButtons(page)],
      maskColor: '#53698a'
    })
    if (result.listed) {
      await item.click()
      await page.waitForURL((url) => url.searchParams.get('session') === id)
      await page
        .getByText('Hello from the local model.', { exact: true })
        .first()
        .waitFor()
      record('Same session reopened')
    }
    assert.equal(result.posts, 1)
  } finally {
    release.resolve()
    await page.close()
  }
}

async function checkScopeSwitch() {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  page.setDefaultTimeout(10000)
  const captured = Promise.withResolvers()
  const release = Promise.withResolvers()
  const result = { mode: 'switch', posts: 0 }
  report.cases.push(result)
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().startsWith(api + '/')) result.posts++
  })
  try {
    await connect(page)
    await page.route(
      isWriterList,
      async (route) => {
        const response = await route.fetch()
        captured.resolve((await response.json()).data.length)
        await release.promise
        await route.fulfill({ response })
      },
      { times: 1 }
    )
    await openChat(page)
    result.agentRows = await waitForCapture(page, captured)
    assert(result.agentRows > 0)
    await navAgents(page)
    await page
      .getByRole('button', { name: 'Teams', exact: true })
      .first()
      .click()
    await page.getByText('Editors', { exact: true }).first().waitFor()
    const [team] = await Promise.all([
      page.waitForResponse((r) => {
        const url = new URL(r.url())
        return (
          url.origin === api &&
          url.pathname === '/sessions' &&
          url.searchParams.get('component_id') === 'editors' &&
          url.searchParams.get('type') === 'team'
        )
      }),
      openChat(page)
    ])
    result.teamRows = (await team.json()).data.length
    assert.equal(result.teamRows, 0, 'Use a separate SQLite fixture on 7841')
    const empty = page.getByText('No Session found', { exact: true })
    await empty.waitFor()
    const late = page.waitForEvent('requestfinished', (r) =>
      isWriterList(new URL(r.url()))
    )
    release.resolve()
    await late
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done))
        )
    )
    result.rowsAfterRelease = await historyButtons(page).count()
    assert.equal(result.rowsAfterRelease, 0)
    assert(await empty.isVisible())
    assert.equal(result.posts, 0)
  } finally {
    release.resolve()
    await page.close()
  }
}

try {
  await checkHistory(false)
  await checkHistory(true)
  await checkScopeSwitch()
  assert(
    report.cases.filter((c) => c.mode !== 'switch').every((c) => c.listed),
    'A saved conversation disappeared from Chat history'
  )
  assert(report.cases.find((c) => c.mode === 'delayed').visibleBeforeRelease)
} finally {
  await browser.close()
  await writeFile(
    'coverage/native-history-race.json',
    JSON.stringify(report, null, 2) + '\n'
  )
  console.log(JSON.stringify(report))
}
