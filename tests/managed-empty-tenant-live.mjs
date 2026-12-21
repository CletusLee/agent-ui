// Local Managed Compose with multi-tenant enabled and no tenants for the admin.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright-core'

const credentials = readFileSync(
  new URL('../../pocs/agno/.tmp-managed-secrets/admin-login.txt', import.meta.url),
  'utf8'
)
const baseURL = 'http://localhost:3000'
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage({ baseURL })
  const login = await page.request.post('/api/control-plane/v1/auth/login', {
    headers: { Origin: baseURL },
    data: {
      username: credentials.match(/^Username: (.+)$/m)[1],
      password: credentials.match(/^Password: (.+)$/m)[1]
    }
  })
  assert.equal(login.status(), 200)
  const session = await (await page.request.get('/api/control-plane/v1/auth/me')).json()
  assert.equal(session.multiTenantEnabled, true)
  assert.deepEqual(session.tenants, [])
  const unexpected = []
  page.on('response', res => {
    const path = new URL(res.url()).pathname
    if (path.startsWith('/api/control-plane/') &&
        (res.status() >= 400 || /\/(teams|runtimes|fleet\/summary)$/.test(path))) {
      unexpected.push([path, res.status()])
    }
  })
  page.on('pageerror', err => unexpected.push(err.name))
  await page.goto('/?view=control&control_tab=access')
  await page.getByRole('heading', { name: 'Accounts & Permissions' }).waitFor({ timeout: 10000 })
  await page.getByText('· You', { exact: false }).first().waitFor({ timeout: 10000 })
  await page.getByRole('button', { name: /AgentOS Management/ }).first().click()
  await page.getByText(/No tenants available/).waitFor({ timeout: 10000 })
  assert.deepEqual(unexpected, [])
  console.log('PASS: platform account list and empty fleet without tenant requests')
} finally {
  await browser.close()
}
