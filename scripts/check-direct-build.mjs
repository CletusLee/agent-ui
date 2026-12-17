// Run outside Next. Shipping this guard does not require the tests directory.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

const { values } = parseArgs({
  options: { source: { type: 'boolean' }, url: { type: 'string' } }
})
if (values.source && values.url !== undefined)
  throw Error('Use --url only after building and starting the direct UI.')

const testAssets = [
  'control-fixture.js',
  'control-data.js',
  'control-tests.js',
  'control-frontend.js',
  'search-views.js',
  'mobile.html'
]
const markers = [
  ...testAssets,
  'MOCK DEVELOPMENT MODE',
  'Simulated data only.',
  'Reset examples',
  'Test scenarios',
  'installControlData',
  '**SIMULATED**',
  'sample-chat-',
  'sample-local-1',
  'synthetic-A-only',
  'cp-example-scenario',
  'Factory Reviewer',
  'Factory Local',
  'Unexpected fixture request',
  '原型情境',
  '登入示範帳號',
  '載入範例連線',
  '執行模擬檢查',
  '模擬服務恢復'
]
const interceptor =
  /\bwindow\s*(?:\.\s*fixture\b|(?:\.\s*fetch|\[['"]fetch['"]\])\s*=(?!=))/
// Next itself patches server-side fetch. Restrict the broader import and
// mutation checks to application input, outside compiled framework code.
const testDependency =
  /(?:\.\.?\/|@\/)(?:tests|coverage)\/|\bglobalThis\.fetch\s*=(?!=)|\bNEXT_PUBLIC_\w*MOCK\w*\b|\.(?:get|has|getItem)\(['"](?:mock|suite)['"]\)/
function check(path, content, source = false) {
  const found =
    markers.find(
      (marker) => path.includes(marker) || content.includes(marker)
    ) ??
    content.match(interceptor)?.[0] ??
    (source && content.match(testDependency)?.[0])
  if (found) throw Error(`Direct UI isolation failed in ${path} (${found})`)
}

function scan(path, source, filter = () => true) {
  let count = 0
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (!filter(entry.name)) continue
    const file = join(path, entry.name)
    if (entry.isDirectory()) count += scan(file, source)
    else {
      if (!entry.isFile()) throw Error(`Cannot verify direct UI file ${file}`)
      check(file, readFileSync(file, 'utf8'), source)
      count++
    }
  }
  return count
}

const inputs =
  scan('src', true) +
  scan('.', true, (name) =>
    /^(?:next|postcss|tailwind)\.config\.[cm]?[jt]s$|^tsconfig\.json$/.test(
      name
    )
  ) +
  (existsSync('public') ? scan('public', true) : 0)
console.log(`Direct UI inputs passed (${inputs} files).`)

if (!values.source) {
  const buildId = readFileSync('.next/BUILD_ID', 'utf8').trim()
  const server = scan('.next/server', false)
  const client = scan('.next/static', false)
  const manifests = scan('.next', false, (name) => name.endsWith('.json'))
  if (!buildId || !server || !client || !manifests)
    throw Error('Direct UI production build is incomplete.')
  console.log(
    `Direct UI build ${buildId} passed (${server + client + manifests} files).`
  )

  if (values.url !== undefined) {
    const origin = new URL(values.url)
    if (
      !['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname) ||
      origin.href !== origin.origin + '/' ||
      origin.protocol !== 'http:'
    )
      throw Error('Expected a local HTTP origin such as http://127.0.0.1:3000')
    for (const path of [
      '/',
      '/?view=control&mock=1&suite=preview#mock/chat',
      ...testAssets.map((name) => '/' + name)
    ]) {
      const response = await fetch(new URL(path, origin), {
        redirect: 'error',
        signal: AbortSignal.timeout(15000)
      })
      const expected = testAssets.includes(path.slice(1)) ? 404 : 200
      if (response.status !== expected)
        throw Error(
          `${path} returned ${response.status}, expected ${expected}.`
        )
      const html = await response.text()
      if (expected === 200) {
        check(path, html)
        if (!html.includes(buildId))
          throw Error(`${path} did not serve the checked build ${buildId}.`)
      }
      console.log(`${response.status} ${path}`)
    }
  }
}
