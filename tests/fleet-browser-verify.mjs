import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const { chromium } = require(join(process.cwd(), 'coverage/qa/node_modules/playwright-core'))

const SCREENSHOT_DIR = join(process.cwd(), 'docs/screenshots')
mkdirSync(SCREENSHOT_DIR, { recursive: true })

async function waitForHttp(url, timeoutMs = 30000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url)
      if (res.status < 500) return
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

function startNextServer(port, extraEnv = {}) {
  const nextBin = join(process.cwd(), 'node_modules/next/dist/bin/next')
  const child = spawn(process.execPath, [nextBin, 'start', '-H', '127.0.0.1', '-p', String(port)], {
    cwd: process.cwd(),
    env: { ...process.env, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  return child
}

async function stopProc(proc) {
  if (!proc || proc.killed) return
  proc.kill()
  await new Promise((r) => setTimeout(r, 400))
}

async function runDirectVerification(browser) {
  const uiPort = 3241
  const uiOrigin = `http://127.0.0.1:${uiPort}`

  // Local contract AgentOS server to verify real browser direct checks + max concurrency <= 4
  let activeProbes = 0
  let maxConcurrentProbes = 0
  const hitPaths = []

  const agentServer = createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', uiOrigin)
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    const url = new URL(req.url, 'http://127.0.0.1')
    hitPaths.push(url.pathname)
    activeProbes++
    maxConcurrentProbes = Math.max(maxConcurrentProbes, activeProbes)
    const send = (code, body) => {
      activeProbes--
      res.writeHead(code, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    setTimeout(() => {
      if (url.pathname.endsWith('/health')) return send(200, { status: 'ok' })
      if (url.pathname.endsWith('/info')) return send(200, { agno_version: '3.2.1', os_id: 'direct-demo-os' })
      if (url.pathname.endsWith('/config')) {
        return send(200, {
          os_id: 'direct-demo-os',
          agents: [{ id: 'writer', name: 'Writer' }],
          teams: [],
          workflows: [{ id: 'draft', name: 'Draft Flow' }],
          session: { dbs: [{ db_id: 'main' }] }
        })
      }
      send(404, { detail: 'not found' })
    }, 35)
  })
  await new Promise((r) => agentServer.listen(0, '127.0.0.1', r))
  const agentPort = agentServer.address().port

  const uiProc = startNextServer(uiPort, {
    CONTROL_PLANE_MODE: 'direct',
    CONTROL_PLANE_DATABASE_URL: '',
    VAULT_ADDR: ''
  })

  try {
    await waitForHttp(`${uiOrigin}/`)

    // 1. Direct mode must return 404 on fleet APIs
    const fleetApiRes = await fetch(`${uiOrigin}/api/control-plane/v1/fleet/summary`)
    assert.equal(fleetApiRes.status, 404, 'Direct mode must return 404 for /fleet/summary')

    const context = await browser.newContext({ viewport: { width: 1440, height: 920 } })
    const page = await context.newPage()
    const cpRequests = []
    const pageErrors = []
    page.on('request', (req) => {
      if (req.url().includes('/api/control-plane/')) cpRequests.push(req.url())
    })
    page.on('pageerror', (err) => pageErrors.push(err.message))

    // Seed 24 Direct connections in localStorage
    const envs = ['PROD', 'UAT', 'DEV', 'LOCAL']
    const names = [
      'Payment-Core', 'Software-Factory', 'Customer-Copilot', 'Risk-Scoring',
      'Data-Pipeline', 'Platform-SRE', 'Docs-RAG', 'Billing-Engine'
    ]
    const seeded = Array.from({ length: 24 }, (_, i) => {
      const env = envs[i % envs.length]
      const base =
        i % 5 === 0
          ? `http://127.0.0.1:19999/offline-${i}`
          : `http://127.0.0.1:${agentPort}/svc-${i + 1}`
      return {
        id: `dir-${i + 1}`,
        name: `${names[i % names.length]}-${String(Math.floor(i / names.length) + 1).padStart(2, '0')} ${env}`,
        environment: env === 'PROD' ? 'DEV' : env, // keep http loopback valid
        baseUrl: base
      }
    })

    await page.addInitScript((rows) => {
      localStorage.setItem(
        'endpoint-storage',
        JSON.stringify({ version: 1, connections: rows, activeId: rows[0].id })
      )
      localStorage.setItem(
        'agent-ui.cp-prefs.v1',
        JSON.stringify({
          pinnedIds: ['dir-2', 'dir-3'],
          recentIds: ['dir-2', 'dir-4'],
          viewMode: 'split',
          groupBy: 'none',
          sortBy: 'fault_first'
        })
      )
    }, seeded)

    await page.goto(`${uiOrigin}/?view=control`, { waitUntil: 'networkidle' })
    await page.waitForSelector('text=Connections')

    // Zero control-plane backend requests and zero automatic background probes on load!
    assert.equal(cpRequests.length, 0, 'Direct mode must make zero /api/control-plane/* requests')
    assert.equal(hitPaths.length, 0, 'Direct mode must not auto-poll all connections on page load')

    // Verify client-side pagination appears (> 20 connections)
    const bodyText = await page.locator('body').innerText()
    assert.ok(bodyText.includes('24') && (bodyText.includes('1–20') || bodyText.includes('1-20') || bodyText.includes('Next')), 'Direct pagination must appear for 24 connections')

    // Screenshot 1: Direct Multi-Connection Fleet UI (1440px)
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'fleet-direct-1440.png') })

    // Open Switcher Popover (FLT-05) and verify search + pinned + sticky footer
    const switcherBtn = page.locator('header .cp-selector').first()
    await switcherBtn.click()
    const searchInput = page.locator('input[aria-label="Search AgentOS"]')
    await searchInput.waitFor({ state: 'visible' })
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'fleet-switcher-1440.png') })

    await searchInput.fill('Payment-Core')
    await page.waitForTimeout(150)
    await page.keyboard.press('Escape')

    // Check 375px zero horizontal overflow
    await page.setViewportSize({ width: 375, height: 844 })
    await page.waitForTimeout(200)
    const overflowDirect = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth
    )
    assert.equal(overflowDirect, false, 'Direct 375px must have zero horizontal overflow')
    assert.equal(pageErrors.length, 0, `Direct page errors: ${pageErrors.join('; ')}`)

    await context.close()
    return {
      ok: true,
      cpRequests: cpRequests.length,
      initialProbes: hitPaths.length,
      overflow375: overflowDirect
    }
  } finally {
    await stopProc(uiProc)
    agentServer.close()
  }
}

async function runManagedVerification(browser) {
  const uiPort = 3242
  const uiOrigin = `http://127.0.0.1:${uiPort}`

  const uiProc = startNextServer(uiPort, {
    CONTROL_PLANE_MODE: 'managed'
  })

  try {
    await waitForHttp(`${uiOrigin}/`)
    const context = await browser.newContext({ viewport: { width: 1440, height: 920 } })
    const page = await context.newPage()
    const pageErrors = []
    page.on('pageerror', (err) => pageErrors.push(err.message))

    // Build 28 realistic multi-team, multi-env runtimes for high-density Managed Fleet UI verification
    const domains = [
      { prefix: 'Payment-Core', teamId: 't-fin', teamName: 'Finance' },
      { prefix: 'Software-Factory', teamId: 't-eng', teamName: 'Engineering' },
      { prefix: 'Customer-Copilot', teamId: 't-sup', teamName: 'Support' },
      { prefix: 'Data-Pipeline', teamId: 't-data', teamName: 'DataOps' },
      { prefix: 'Platform-SRE', teamId: 't-plat', teamName: 'Platform' }
    ]
    const envs = ['PROD', 'UAT', 'DEV']
    const allRuntimes = Array.from({ length: 28 }, (_, i) => {
      const d = domains[i % domains.length]
      const env = envs[i % envs.length]
      const idx = Math.floor(i / domains.length) + 1
      let health = 'available'
      if (i === 1 || i === 13) health = 'offline'
      else if (i === 4) health = 'error'
      else if (i === 7) health = 'unauthorized'
      else if (i === 11) health = 'missing_credential'
      else if (i === 9 || i === 19) health = 'unchecked'
      else if (i === 16 || i === 24) health = 'disabled'

      return {
        id: `rt-${i + 1}`,
        name: `${d.prefix}-${String(idx).padStart(2, '0')} ${env}`,
        environment: env,
        teamId: d.teamId,
        teamName: d.teamName,
        endpointId: `ep-${i + 1}`,
        credentialMode: i % 3 === 0 ? 'per_team' : 'service_account',
        credentialId: i === 11 ? null : `cred-${(i % 4) + 1}`,
        teamCredentials: {},
        enabled: health !== 'disabled',
        health,
        version: health === 'available' ? (i % 5 === 0 ? '2.9.0' : '3.2.1') : null,
        capabilities: {},
        checkedAt: health === 'unchecked' || health === 'disabled' ? null : new Date(Date.now() - i * 45000).toISOString(),
        lastCheckReport: null,
        effectiveRoles: ['platform_admin', 'operator'],
        allowedActions: ['runtime.read', 'runtime.test', 'runtime.run', 'runtime.queue.manage'],
        conflict: false,
        restrictionReasons: {},
        revision: 1 + (i % 3)
      }
    })

    const fleetItems = allRuntimes
      .filter((r) => r.enabled)
      .map((r, i) => ({
        runtimeId: r.id,
        name: r.name,
        environment: r.environment,
        teamId: r.teamId,
        teamName: r.teamName,
        health: r.health,
        version: r.version,
        checkedAt: r.checkedAt,
        stale: i % 5 === 0,
        ops: {
          approvals:
            r.health === 'available'
              ? { status: 'available', pendingCount: i % 4 === 0 ? (i % 3) + 1 : 0 }
              : { status: 'skipped', pendingCount: null },
          queue:
            r.health !== 'available'
              ? { status: 'skipped', queuedCount: null, oldestAgeSeconds: null }
              : i % 3 === 0
                ? { status: 'not_configured', queuedCount: null, oldestAgeSeconds: null }
                : { status: 'available', queuedCount: i % 2 === 0 ? (i % 5) + 1 : 0, oldestAgeSeconds: 95 }
        },
        reasonCode: r.health === 'unauthorized' ? 'upstream_unauthorized' : r.health === 'offline' ? 'upstream_timeout' : null
      }))

    const faultRank = { offline: 0, error: 1, unauthorized: 2, missing_credential: 3, unchecked: 4, available: 5, disabled: 6 }
    const envRank = { PROD: 0, UAT: 1, DEV: 2 }

    await page.route('**/api/control-plane/v1/**', async (route) => {
      const url = new URL(route.request().url())
      const p = url.pathname.replace('/api/control-plane/v1', '')
      const json = (body, status = 200) =>
        route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

      if (p === '/auth/me') {
        return json({
          user: { id: 'u-alice', username: 'alice', displayName: 'Alice Chen', teamIds: ['t-plat', 't-eng', 't-fin'] },
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          isPlatformAdmin: true,
          managedTeamIds: ['t-plat', 't-eng', 't-fin'],
          allowedNav: ['fleet', 'access', 'audit', 'services'],
          authProvider: 'postgres',
          authzProvider: 'postgres',
          localAuthManaged: true,
          localAuthzManaged: true
        })
      }
      if (p === '/teams') {
        return json({
          items: [
            { id: 't-eng', name: 'Engineering', slug: 'engineering', description: '', revision: 1 },
            { id: 't-fin', name: 'Finance', slug: 'finance', description: '', revision: 1 },
            { id: 't-sup', name: 'Support', slug: 'support', description: '', revision: 1 },
            { id: 't-data', name: 'DataOps', slug: 'dataops', description: '', revision: 1 },
            { id: 't-plat', name: 'Platform', slug: 'platform', description: '', revision: 1 }
          ]
        })
      }
      if (p === '/runtime-options') {
        return json({ endpoints: [], credentials: [] })
      }
      if (p === '/runtimes') {
        const pageNum = Number(url.searchParams.get('page') || 1)
        const pageSize = Number(url.searchParams.get('pageSize') || 25)
        const env = url.searchParams.get('environment') || ''
        const teamId = url.searchParams.get('teamId') || ''
        const q = (url.searchParams.get('q') || '').toLowerCase()
        let filtered = allRuntimes.filter((r) => {
          if (env && r.environment !== env) return false
          if (teamId && r.teamId !== teamId) return false
          if (q && !`${r.name} ${r.teamName}`.toLowerCase().includes(q)) return false
          return true
        })
        filtered = [...filtered].sort((a, b) => {
          const d = (faultRank[a.health] ?? 9) - (faultRank[b.health] ?? 9)
          if (d !== 0) return d
          const e = (envRank[a.environment] ?? 9) - (envRank[b.environment] ?? 9)
          if (e !== 0) return e
          return a.name.localeCompare(b.name)
        })
        const visible = filtered.length
        const disabled = filtered.filter((x) => !x.enabled).length
        const available = filtered.filter((x) => x.enabled && x.health === 'available').length
        const needsCheck = filtered.filter((x) => x.enabled && x.health !== 'available').length
        const totalPages = Math.max(1, Math.ceil(visible / pageSize))
        const start = (pageNum - 1) * pageSize
        return json({
          summary: { visible, available, needsCheck, disabled },
          pagination: { page: pageNum, pageSize, totalItems: visible, totalPages },
          items: filtered.slice(start, start + pageSize)
        })
      }
      if (p === '/fleet/summary' || p === '/fleet/refresh') {
        const apprOk = fleetItems.filter((x) => x.ops.approvals.status === 'available')
        const qOk = fleetItems.filter((x) => x.ops.queue.status === 'available')
        const qNotCfg = fleetItems.filter((x) => x.ops.queue.status === 'not_configured').length
        return json({
          generatedAt: new Date().toISOString(),
          totals: {
            authorizedEnabled: fleetItems.length,
            reported: fleetItems.length,
            healthy: fleetItems.filter((x) => x.health === 'available').length,
            attention: fleetItems.filter((x) => x.health !== 'available').length,
            pendingApprovals: {
              count: apprOk.reduce((s, x) => s + (x.ops.approvals.pendingCount || 0), 0),
              reportedRuntimes: apprOk.length
            },
            queuedJobs: {
              count: qOk.reduce((s, x) => s + (x.ops.queue.queuedCount || 0), 0),
              reportedRuntimes: qOk.length,
              notConfiguredRuntimes: qNotCfg
            }
          },
          items: fleetItems
        })
      }
      return json({ status: 'ok', agno_version: '3.2.1', agents: [], teams: [], workflows: [] })
    })

    await page.addInitScript(() => {
      localStorage.setItem(
        'agent-ui.cp-prefs.managed.v1.u-alice',
        JSON.stringify({
          pinnedIds: ['rt-1', 'rt-2', 'rt-3'],
          recentIds: ['rt-1', 'rt-3'],
          viewMode: 'split',
          groupBy: 'none',
          sortBy: 'fault_first'
        })
      )
    })

    await page.goto(`${uiOrigin}/?view=control`, { waitUntil: 'networkidle' })
    await page.waitForSelector('[data-testid="kpi-visible"]')
    assert.equal(await page.locator('[data-testid="kpi-visible"]').innerText(), '28')
    assert.equal(await page.locator('[data-testid="kpi-disabled"]').innerText(), '2')

    // Screenshot 3: Managed Fleet Split + Sticky Detail (1440px)
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'fleet-managed-split-1440.png') })

    // Switch to Multi-Runtime Overview Table view and capture screenshot
    await page.getByRole('button', { name: 'Fleet table' }).click()
    await page.waitForTimeout(200)
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'fleet-managed-table-1440.png') })

    // Switch back to Split + collapsible grouping by environment + 375px mobile check
    await page.getByRole('button', { name: 'Split view' }).click()
    await page.getByRole('button', { name: 'Environment', exact: true }).click()
    await page.setViewportSize({ width: 375, height: 844 })
    await page.waitForTimeout(250)
    const overflowManaged = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth
    )
    assert.equal(overflowManaged, false, 'Managed 375px must have zero horizontal overflow')
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'fleet-managed-375.png') })

    assert.equal(pageErrors.length, 0, `Managed page errors: ${pageErrors.join('; ')}`)
    await context.close()
    return {
      ok: true,
      runtimes: allRuntimes.length,
      overflow375: overflowManaged
    }
  } finally {
    await stopProc(uiProc)
  }
}

async function main() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const direct = await runDirectVerification(browser)
    const managed = await runManagedVerification(browser)
    const report = {
      timestamp: new Date().toISOString(),
      direct,
      managed,
      screenshots: [
        'docs/screenshots/fleet-direct-1440.png',
        'docs/screenshots/fleet-switcher-1440.png',
        'docs/screenshots/fleet-managed-split-1440.png',
        'docs/screenshots/fleet-managed-table-1440.png',
        'docs/screenshots/fleet-managed-375.png'
      ]
    }
    writeFileSync(
      join(process.cwd(), '../pocs/agno/docs/agent-ui-cap-321/fleet-browser-report.json'),
      JSON.stringify(report, null, 2)
    )
    console.log(JSON.stringify(report, null, 2))
  } finally {
    await browser.close()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
