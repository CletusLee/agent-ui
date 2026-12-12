import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import * as zustand from 'zustand'

test('CP-MOCK.04 rejects misplaced fixtures in inputs, public files and shipped assets', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'agent-ui-isolation-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const guard = fileURLToPath(
    new URL('../scripts/check-direct-build.mjs', import.meta.url)
  )
  function put(path, data) {
    const file = join(cwd, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, data)
  }
  function run(...args) {
    return spawnSync(process.execPath, [guard, ...args], {
      cwd,
      encoding: 'utf8'
    })
  }
  put('src/page.tsx', '')
  put(
    'coverage/control-browser/public/control-fixture.js',
    'window.fixture = {}'
  )
  put('.next/BUILD_ID', 'direct')
  put('.next/server/app/index.html', 'direct')
  put('.next/static/chunks/main.js', '')
  put('.next/routes-manifest.json', '{}')
  const clean = run()
  assert.equal(clean.status, 0, clean.stderr)
  for (const [file, content] of [
    ['next.config.ts', "import './tests/fake'"],
    ['src/page.tsx', 'window.fetch = () => {}'],
    ['public/control-fixture.js', ''],
    ['.next/server/app/index.html', '<script src="/control-data.js"></script>'],
    ['.next/static/chunks/main.js', 'MOCK DEVELOPMENT MODE'],
    ['.next/routes-manifest.json', '"/control-tests.js"']
  ]) {
    put(file, content)
    const bad = file.startsWith('.next') ? run() : run('--source')
    assert.notEqual(bad.status, 0, file)
    assert.match(bad.stderr, /Direct UI isolation failed/)
    rmSync(join(cwd, file))
    if (file.startsWith('.next')) put(file, '')
  }
})

// Load the real store, checks, transport and stream hook without Next aliases,
// a React render or any access to the network or the user's browser storage.
const location = new URL(
  'http://127.0.0.1:3000/?view=control&mock=1&suite=preview#mock/chat'
)
const history = {
  replaceState(state, _, path) {
    this.state = state
    location.href = new URL(path, location).href
  }
}
const storage = new Map()
const calls = []
let respond
const context = {
  location,
  history,
  localStorage: {
    getItem: (k) => storage.get(k),
    setItem: (k, v) => storage.set(k, v)
  },
  sessionStorage: {},
  fetch: async (url, init) => {
    calls.push({ url: String(url), ...init })
    return respond()
  }
}
const imports = { zustand, react: { useCallback: (cb) => cb }, sonner: {} }
function load(path) {
  const source = readFileSync(
    new URL('../src/' + path, import.meta.url),
    'utf8'
  )
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022
    }
  }).outputText
  const api = {}
  Function(
    'require',
    'exports',
    ...Object.keys(context),
    js
  )(
    (key) => {
      if (!(key in imports)) throw Error('Unexpected dependency ' + key)
      return imports[key]
    },
    api,
    ...Object.values(context)
  )
  return api
}
imports['./views/conditions'] = load('views/conditions.ts')
imports['./routes'] = load('api/routes.ts')
const connections = load('control/connections.ts')
imports['./control/connections'] = imports['./connections'] = connections
const files = load('control/connectionFile.ts')
const store = (imports['@/store'] = load('store.ts'))
imports['./transport'] = imports['@/control/transport'] = load(
  'control/transport.ts'
)
imports['@/api/os'] = load('api/os.ts')
const { CheckRunner, testSaved } = load('control/checks.ts')
const { streamResponse } = load('hooks/useAIResponseStream.tsx').default()
const profile = {
  id: 'sample-local-1',
  name: 'Factory Reviewer',
  environment: 'DEV',
  baseUrl: 'http://localhost:7777'
}
const token = 'test-only'

test('CP-MOCK.04 ignores stale modes, credentials and successes, rejects v1 file extensions without requests', async () => {
  const row = {
    ...profile,
    token,
    mode: 'mock',
    checks: { config: { ok: true, status: 200 } }
  }
  const persisted = { version: 1, activeId: row.id, connections: [profile] }
  storage.set(
    'endpoint-storage',
    JSON.stringify({
      ...persisted,
      mock: true,
      connections: [row]
    })
  )
  store.hydrateConnections()
  const restored = store.useStore.getState()
  assert.equal(restored.isEndpointActive, false)
  assert.equal(restored.authToken, '')
  assert.deepEqual(restored.connections, [
    { ...profile, token: '', revision: 0, checks: {} }
  ])
  assert.deepEqual(JSON.parse(storage.get('endpoint-storage')), persisted)
  storage.set(
    'endpoint-storage',
    JSON.stringify({
      version: 0,
      state: { selectedEndpoint: profile.baseUrl, authToken: token, mock: true }
    })
  )
  const legacy = connections.restoreConnections()
  assert.equal(legacy.activeId, null)
  assert.equal(legacy.connections[0].token, '')
  assert.deepEqual(legacy.connections[0].checks, {})
  const file = {
    format: 'agent-ui.connections',
    version: 1,
    connections: [profile]
  }
  const read = (data) =>
    files.readConnectionFile(
      new File([JSON.stringify(data)], 'connections.json')
    )
  assert.deepEqual((await read(file)).entries, [{ ...profile, token: '' }])
  for (const extra of [{ mock: true }, { mode: 'mock' }]) {
    await assert.rejects(read({ ...file, ...extra }), files.FileError)
    await assert.rejects(
      read({ ...file, connections: [{ ...profile, ...extra }] }),
      files.FileError
    )
  }
  assert.equal(calls.length, 0)
})

function activate() {
  const row = { ...profile, revision: 1, checks: {}, token }
  store.commitConnections([row], row.id, row.id)
  calls.length = 0
  return row
}
function oneRequest(method, path, auth = true) {
  assert.equal(calls.length, 1)
  const [request] = calls
  assert.equal(request.url, profile.baseUrl + path)
  assert.equal(request.method, method)
  assert.equal(request.credentials, 'omit')
  assert.equal(request.redirect, 'error')
  assert.equal(
    new Headers(request.headers).get('authorization'),
    auth ? 'Bearer ' + token : null
  )
}
const failures = [
  () => {
    throw new TypeError('offline')
  },
  () => {
    throw new DOMException('timeout', 'TimeoutError')
  },
  ...[401, 403, 404, 500, 503].map(
    (status) => () =>
      new Response('{"event":"RunCompleted","content":"untrusted"}', { status })
  )
]

test('CP-MOCK.02 projects only public service IDs from /info', async () => {
  for (const os_id of [
    'os-123',
    undefined,
    '',
    7,
    'unsafe\nvalue',
    'echo-' + token
  ]) {
    const row = activate()
    respond = () => Response.json({ os_id, agno_version: '3.2.1' })
    const { info } = await new CheckRunner().run(row, () => {}, 'info')
    oneRequest('GET', '/info', false)
    assert.equal(info.osId, os_id === 'os-123' ? os_id : undefined)
    assert.equal(store.useStore.getState().isEndpointActive, false)
  }
})

async function checkConfig(response, expected) {
  respond = response
  await testSaved(store.useStore.getState().connections[0], 'config')
  oneRequest('GET', '/config')
  const state = store.useStore.getState()
  assert.equal(state.isEndpointActive, expected)
  assert.equal(
    connections.connectionStatus(state.connections[0], true) === 'Connected',
    expected
  )
  calls.length = 0
}
const valid = () => Response.json({ agents: [], teams: [], workflows: [] })

test('CP-MOCK.04 a failed or invalid recheck withdraws a verified connection', async () => {
  for (const response of [
    ...failures,
    () => new Response('not JSON'),
    () => Response.json({ status: 'ok' }),
    () => Response.json({ agents: [null] })
  ]) {
    activate()
    await checkConfig(valid, true)
    await checkConfig(response, false)
  }
})

const chatPath = '/agents/agent/runs'
async function sendChat(target, credential) {
  const events = []
  await streamResponse({
    apiUrl: target + chatPath,
    headers: { Authorization: 'Bearer ' + credential },
    requestBody: new FormData(),
    onChunk: (chunk) => events.push(chunk),
    onError: () => events.push('error'),
    onComplete: () => events.push('eof')
  })
  return events
}

test('CP-MOCK.04 stale targets or credentials cannot dispatch a Chat POST', async () => {
  activate()
  await checkConfig(valid, true)
  for (const origin of ['http://127.0.0.1:3198', 'http://127.0.0.1:3199']) {
    assert.deepEqual(await sendChat(origin, token), ['error'])
  }
  assert.deepEqual(await sendChat(profile.baseUrl, 'old-token'), ['error'])
  assert.equal(calls.length, 0)
})

async function chat(response) {
  activate()
  await checkConfig(valid, true)
  respond = response
  const events = await sendChat(profile.baseUrl, token)
  oneRequest('POST', chatPath)
  return events
}

test('CP-MOCK.04 Agent Chat failures make one direct POST with no fallback or fabricated events', async () => {
  for (const response of [...failures, () => new Response(null)]) {
    assert.deepEqual(await chat(response), ['error'])
  }
  // A clean end of transport is not a RunCompleted event.
  const invalid = await chat(() => new Response('{"event":'))
  assert.deepEqual(
    invalid.filter((event) => typeof event === 'object'),
    []
  )
  const partial = { event: 'RunContent', content: 'partial' }
  let first = true
  const interrupted = await chat(
    () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            if (!first) return controller.error(new Error('connection lost'))
            first = false
            controller.enqueue(
              new TextEncoder().encode(JSON.stringify(partial))
            )
          }
        })
      )
  )
  assert.deepEqual(interrupted, [partial, 'error'])
})

test('CP-MOCK.02 Chat 401 invalidates credentials without inventing /config evidence', async () => {
  await chat(() => new Response(null, { status: 401 }))
  const state = store.useStore.getState()
  assert.equal(state.isEndpointActive, false)
  assert.equal(state.authToken, '')
  assert.equal(state.connections[0].token, '')
  assert.equal(state.connections[0].checks.config?.status, undefined)
  assert.equal(state.connections[0].checks.config?.time, undefined)
})
