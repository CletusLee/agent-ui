// Run against a local Managed UI. Browser routes isolate the test from real sessions and runtimes.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const origin = process.env.UI_ORIGIN || 'http://127.0.0.1:3000'
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' })
try {
  for (const count of [2, 1]) {
    const page = await browser.newPage({ viewport: { width: count === 1 ? 375 : 1440, height: 960 } })
    const errors = []
    const tenants = [{ id: 'pay', name: '支付開發課' }, { id: 'ins', name: '保險系統部' }].slice(0, count)
    const requests = []
    let logouts = 0
    page.on('pageerror', (error) => errors.push(error.message))
    await page.route('**/api/control-plane/v1/**', async (route) => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      if (path.endsWith('/auth/me')) {
        return route.fulfill({ json: {
          user: { id: 'sample', username: 'sample', displayName: 'Sample', teamIds: [] },
          multiTenantEnabled: true, tenants, configMode: 'versioned',
          allowedNav: [], managedTeamIds: [], isPlatformAdmin: false, localAuthManaged: true
        } })
      }
      if (path.endsWith('/auth/logout')) {
        assert.equal(request.method(), 'POST')
        logouts++
        return route.fulfill({ status: 204 })
      }
      if (path.endsWith('/runtimes')) requests.push(request.headers()['x-tenant-id'])
      return route.fulfill({ json: { items: [], summary: { visible: 0, available: 0, needsCheck: 0, disabled: 0 }, totals: {} } })
    })
    try {
      await page.goto(origin + '/?view=control', { timeout: 90000 })
      const env = page.getByLabel('Filter by environment', { exact: true })
      const tenant = page.getByLabel('Switch tenant', { exact: true })
      await env.waitFor({ timeout: 12000 })
      assert.equal(await tenant.count(), count === 1 ? 0 : 1)
      if (count === 2) {
        assert.equal(await page.locator('select[aria-label="Switch tenant"] + select[aria-label="Filter by environment"]').count(), 1)
        const refreshed = page.waitForRequest(r => r.url().includes('/fleet/summary') && r.headers()['x-tenant-id'] === 'ins', { timeout: 5000 })
        await tenant.selectOption('ins')
        await refreshed
        assert(requests.includes('ins'))
      } else {
        await page.getByText('支付開發課', { exact: true }).first().waitFor()
      }
      const logout = page.getByRole('button', { name: /Sample.*Sign out/ })
      await logout.click()
      await page.getByRole('button', { name: 'Cancel', exact: true }).click()
      await logout.click()
      await page.keyboard.press('Escape')
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      assert.equal(logouts, 0)
      await logout.click()
      await page.getByRole('button', { name: 'Confirm sign-out' }).click()
      await logout.waitFor({ state: 'hidden' })
      assert.equal(logouts, 1)
      assert.deepEqual(errors, [])
      console.log('PASS: tenant count', count, 'and logout confirmation')
    } catch (error) {
      console.error(errors, (await page.locator('body').innerText()).slice(0, 300))
      throw error
    } finally {
      await page.close()
    }
  }
} finally {
  await browser.close()
}
