import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
const { chromium } = createRequire(import.meta.url)('playwright-core')
const browser = await chromium.launch({ channel: 'chrome' })
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
const prod = process.argv.includes('--production')
const api = prod ? 'http://127.0.0.1:7815' : 'http://127.0.0.1:7814'
const origin = prod ? 'http://127.0.0.1:3215' : 'http://127.0.0.1:3214'
const paths = [],
  errors = [],
  posts = []
page.on('request', (r) => {
  const url = new URL(r.url())
  if (url.origin === api) {
    paths.push(url.pathname)
    if (prod && r.headers().authorization) errors.push('Unexpected auth header')
    if (r.method() === 'POST') posts.push(url.pathname)
  }
})
page.on('pageerror', (e) => errors.push(e.name))
page.setDefaultTimeout(15000)
const click = (name) =>
  page.getByRole('button', { name, exact: true }).first().click()
const nav = (name) =>
  page
    .locator('nav[aria-label="Workspace"]:visible')
    .getByText(name, { exact: true })
    .first()
    .click()
const dialog = page.locator('dialog[open]')
async function connect(name, url, token, extensions = []) {
  await page.locator('.cp-title').getByText('Add AgentOS').click()
  await dialog.getByLabel('Connection name').fill(name)
  await dialog.getByLabel('AgentOS URL').fill(url)
  if (token) await dialog.locator('input[type=password]').fill(token)
  else await dialog.getByLabel(/Connect without/).check()
  if (extensions.length) {
    await dialog.locator('summary').click()
    for (const key of extensions)
      await dialog.getByLabel('/factory/' + key, { exact: true }).check()
  }
  await click('Save & switch')
  await dialog.waitFor({ state: 'hidden' })
}
async function run(path, event, send) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) => r.url() === api + path && r.request().method() === 'POST',
      { timeout: 30000 }
    ),
    send()
  ])
  const body = await response.text()
  const events = [...body.matchAll(/"event"\s*:\s*"([A-Za-z]+)"/g)].map(
    (x) => x[1]
  )
  const id = body.match(/"run_id"\s*:\s*"([a-f0-9-]+)"/)?.[1]
  const session = body.match(/"session_id"\s*:\s*"([a-f0-9-]+)"/)?.[1]
  console.log(path, response.status(), event, events.includes(event), id)
  assert.equal(response.status(), 200)
  assert(events.includes(event))
  assert(id && session)
  return { id, session }
}
try {
  await page.goto(origin + '/?view=control', { timeout: 90000 })
  await connect('Example', api, prod ? null : 'native-example-local')
  await nav('Agents')
  const writer = page.getByText('Writer', { exact: true }).first()
  await writer.waitFor()
  assert(paths.includes('/agents'))
  await nav('Workflows')
  await page.waitForURL(/factory_id=draft/)
  await nav('Agents')
  await writer.waitFor()
  await click('Teams')
  const member = page
    .locator('[aria-label="Selected component"] button')
    .filter({ hasText: 'Writer' })
  await member.click()
  await click('Back to Editors')
  await member.waitFor()
  await page.goBack()
  await writer.waitFor()
  await page.setViewportSize({ width: 375, height: 812 })
  await page.getByLabel('Search agents by name, ID or model').focus()
  await page.keyboard.type('Writer')
  await page.keyboard.press('Tab')
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth
    )
  )
  await page
    .locator('aside button')
    .filter({ hasText: 'Writer' })
    .first()
    .waitFor()
  await page
    .getByText('Loading component details', { exact: true })
    .waitFor({ state: 'hidden' })
  await page.screenshot({ path: 'coverage/native-mobile.png' })
  await page.setViewportSize({ width: 1440, height: 960 })
  for (const name of [
    'Overview',
    'Tools',
    'Data',
    'Observe',
    'System',
    'Control Plane',
    'Runs',
    'Chat',
    'Workflows'
  ]) {
    await nav(name)
    await page.waitForTimeout(450)
  }
  await page.getByText('Compose', { exact: true }).last().waitFor()
  await page.waitForTimeout(650)
  assert.equal(await page.getByText(/This run link needs a session/).count(), 0)
  await page.screenshot({ path: 'coverage/native-workflow.png' })
  await click('Run workflow')
  await page
    .getByPlaceholder(/Describe the work item/)
    .fill('Say hello in five words.')
  if (process.argv.includes('--runs')) {
    await run('/workflows/draft/runs', 'WorkflowCompleted', () =>
      click('Run once')
    )
    await page.keyboard.press('Escape')
    for (const [kind, id] of [
      ['agents', 'writer'],
      ['teams', 'editors']
    ]) {
      await nav('Agents')
      if (kind === 'teams') await click('Teams')
      await page.getByText('Open Chat', { exact: true }).first().click()
      const input = page.getByPlaceholder(/Write a message/)
      await input.fill('Say hello in five words.')
      const result = await run(
        '/' + kind + '/' + id + '/runs',
        kind === 'teams' ? 'TeamRunCompleted' : 'RunCompleted',
        () => input.press('Enter')
      )
      await page.waitForURL(
        (url) => url.searchParams.get('session') === result.session
      )
      await click('New Chat')
      const history = page.waitForResponse(
        (r) =>
          r.url().includes('/sessions/' + result.session + '/runs') && r.ok()
      )
      await page
        .locator('button[title]:has(+ button[aria-label^="Delete session"])')
        .first()
        .click()
      await history
      await nav('Runs')
      const selects = page.locator('[aria-label="Run history filters"] select')
      await selects.nth(0).selectOption(kind.slice(0, -1))
      await selects.nth(1).selectOption(id)
      const [detail] = await Promise.all([
        page.waitForResponse(
          (r) =>
            r
              .url()
              .includes('/sessions/' + result.session + '/runs/' + result.id) &&
            r.ok()
        ),
        (async () => {
          await page
            .locator('button')
            .filter({ hasText: result.session })
            .first()
            .click()
          await page
            .locator('button')
            .filter({ hasText: result.id })
            .first()
            .click()
        })()
      ])
      assert.equal((await detail.json()).run_id, result.id)
    }
    assert.equal(posts.length, 3)
  } else await page.keyboard.press('Escape')
  assert(!paths.includes('/agents/draft'))
  assert(!paths.some((p) => p.startsWith('/factory/')))
  console.log('Native navigation passed', paths.length, 'requests')
  if (process.argv.includes('--workspaces')) {
    await nav('Control Plane')
    await page.keyboard.press('Control+k')
    const search = page.getByPlaceholder('Search by name or ID')
    await search.fill('Writer')
    await page
      .locator('dialog[open]')
      .getByText(/Writer/)
      .first()
      .waitFor()
    await page.keyboard.press('Escape')
    await nav('Control Plane')
    await click('Operations')
    await page.getByText('Active deployment', { exact: true }).first().waitFor()
    await click('Configuration Diff')
    await click('Capture & keep A')
    await click('Capture B')
    await page.getByText('Clear B', { exact: true }).waitFor()
    await nav('Runs')
    await page
      .locator('[aria-label="Run history filters"] select')
      .first()
      .selectOption('agent')
    await page
      .locator('[aria-label="Run history filters"] select')
      .nth(1)
      .selectOption('writer')
    await page
      .locator('[aria-label="Run history filters"] select')
      .nth(2)
      .selectOption({ index: 1 })
    await page.waitForURL(
      (url) =>
        url.searchParams.get('component_id') === 'writer' &&
        !!url.searchParams.get('db_id')
    )
    await page.waitForTimeout(850)
    await click('Save view')
    await page.getByLabel('View name').fill('Writer runs')
    await click('Save')
    await page.getByText('Writer runs', { exact: true }).first().waitFor()
    assert.deepEqual(errors, [])
    console.log('Search, Operations, two snapshots and saved view passed')

    await page.keyboard.press('Escape')
    assert(!paths.some((p) => p.startsWith('/factory/')))
  }
  if (process.argv.includes('--faults')) {
    await nav('Agents')
    await writer.waitFor()
    await page.route(api + '/teams', (route) =>
      route.fulfill({ status: 503, json: {} })
    )
    await click('Teams')
    await page.getByText(/503/).first().waitFor()
    await page.unroute(api + '/teams')
    await page.route(api + '/teams', (route) => route.fulfill({ json: [] }))
    await click('Retry')
    await page.getByText(/no registered teams/).waitFor()
    await page.unroute(api + '/teams')
    await nav('Control Plane')
    const partial = 'http://127.0.0.1:7851'
    const full = 'http://127.0.0.1:7852'
    const extensions = [
      'agents',
      'teams',
      'workflows',
      'catalog',
      'revision',
      'work-items',
      'experiments'
    ]
    const seen = []
    let fault = 403
    for (const target of [partial, full]) {
      await page.route(target + '/**', async (route) => {
        const path = new URL(route.request().url()).pathname
        const json = (data) => route.fulfill({ json: data })
        if (path === '/health') return json({ status: 'ok' })
        if (path === '/info') return json({ agno_version: 'test' })
        const agents = [{ id: 'alpha', name: 'Alpha' }],
          teams = [{ id: 'beta', name: 'Beta' }],
          workflows = [{ id: 'flow', name: 'Flow' }]
        if (path === '/config') return json({ agents, teams, workflows })
        if (path === '/agents') return json(agents)
        if (path === '/teams') return json(teams)
        if (path === '/workflows') return json(workflows)
        if (path === '/agents/alpha') return json(agents[0])
        if (path === '/teams/beta') return json(teams[0])
        if (path === '/workflows/flow')
          return json({
            ...workflows[0],
            steps: [{ type: 'step', name: 'Native step' }]
          })
        if (path.startsWith('/factory/')) {
          seen.push(path)
          if (path === '/factory/catalog')
            return json({
              skills: [{ id: 'sample', description: 'Sample', agents: [] }]
            })
          if (target === partial) errors.push('Unexpected partial extension')
          if (path === '/factory/revision') return json({ revision: 'v1' })
          if (path === '/factory/work-items') return json({ work_items: [] })
          if (path === '/factory/workflows/flow') {
            await new Promise((resolve) => setTimeout(resolve, 2500))
            return json({
              id: 'flow',
              steps: [{ name: 'Extra step', type: 'agent', ref: 'alpha' }]
            })
          }
          if (path === '/factory/agents/alpha') {
            if (fault === 408) {
              await new Promise((resolve) => setTimeout(resolve, 16500))
              return route.abort()
            }
            if (fault === 200) return json({ skills: {} })
            if (fault) return route.fulfill({ status: fault, json: {} })
            return json({ id: 'alpha', skills: [], summary: 'Extra agent' })
          }
          if (path === '/factory/teams/beta')
            return json({ id: 'beta', members: [], instructions: 'Example' })
          if (path === '/factory/experiments/runs')
            return json({ data: [], meta: { dataset_count: 0 } })
        }
        return route.fulfill({ status: 404, json: {} })
      })
    }
    await connect('Partial', partial, 'example-profile-one', ['catalog'])
    await nav('Agents')
    await page.getByText('Alpha', { exact: true }).first().waitFor()
    await nav('Tools')
    await click('Skills')
    await page.getByText('sample', { exact: true }).first().waitFor()
    assert.deepEqual([...new Set(seen)], ['/factory/catalog'])
    await nav('Control Plane')
    await connect('Full', full, 'example-profile-two', extensions)
    await nav('Agents')
    const panel = page.locator('[aria-label="Selected component"]')
    for (const [next, message] of [
      [404, /403/],
      [503, /not found/],
      [200, /503/],
      [408, /Invalid Factory/],
      [0, /timed out/]
    ]) {
      await panel.getByText(message).first().waitFor({ timeout: 20000 })
      fault = next
      await panel.getByText('Retry', { exact: true }).first().click()
    }
    await panel.getByText('Extra agent', { exact: true }).waitFor()
    await click('Teams')
    await panel.getByText('Team instructions').waitFor()
    await nav('Workflows')
    await page
      .getByText('Native step', { exact: true })
      .last()
      .waitFor({ timeout: 2000 })
    await page.getByText('Extra step', { exact: true }).last().waitFor()
    await click('Run workflow')
    await page.locator('#workflow-run-work-item').waitFor()
    await click('Close')
    await nav('Observe')
    await page.getByText('Evaluations', { exact: true }).first().click()
    await page
      .getByText('Langfuse A/B Comparison', { exact: true })
      .first()
      .click()
    await page.waitForTimeout(500)
    for (const key of extensions)
      assert(
        seen.some((p) => p.startsWith('/factory/' + key)),
        key
      )
    await nav('Agents')
    await panel.getByText('Extra agent', { exact: true }).waitFor()
    fault = 401
    await click('Teams')
    await panel.getByText('Team instructions').waitFor()
    await page
      .getByRole('group', { name: 'Component type' })
      .getByText('Agents')
      .click()
    await page
      .locator('.agent-ui-connection')
      .getByText(/Token rejected/)
      .waitFor()
    await nav('Control Plane')
    await page
      .locator('.cp-row')
      .filter({ hasText: 'Example' })
      .getByText('Switch', { exact: true })
      .click()
    await nav('Agents')
    await writer.waitFor()
    assert(!paths.some((p) => p.startsWith('/factory/')))
    console.log('Partial, full, fault and switch checks passed')
  }
  await nav('Agents')
  await writer.waitFor()
  await page
    .locator('aside button')
    .filter({ hasText: 'Writer' })
    .first()
    .click()
  await page.waitForURL(/factory_id=writer/)
  await page.reload()
  await page
    .locator('.cp-panel')
    .getByText('Add token', { exact: true })
    .click()
  if (prod) await dialog.getByLabel(/Connect without/).check()
  else await dialog.locator('input[type=password]').fill('native-example-local')
  await dialog.getByLabel(/Open the bookmarked/).check()
  await click('Save changes')
  await writer.waitFor()
  assert.equal(new URL(page.url()).searchParams.get('factory_id'), 'writer')
  assert.deepEqual(errors, [])
} catch (error) {
  console.log(paths.slice(-8))
  throw error
} finally {
  await browser.close()
}
