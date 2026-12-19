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
    if (path !== undefined && path !== null) location.href = new URL(path, location).href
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
imports['./control/capabilities'] = imports['./capabilities'] = load(
  'control/capabilities.ts'
)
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

test('session read failures retain the HTTP status when status text is empty', async () => {
  activate()
  await checkConfig(valid, true)
  respond = () => new Response(JSON.stringify({ code: 'sensitive_action_denied' }), { status: 403, headers: { 'content-type': 'application/json' } })
  await assert.rejects(imports['@/api/os'].getSessionAPI(profile.baseUrl, 'agent', 'session', undefined, token), /HTTP 403/)
})

test('managed logout clears the previous user chat route', async () => {
  activate()
  location.href = 'http://127.0.0.1:3000/?view=chat&agent=private-agent&db_id=private-db&session=private-session&run_id=private-run'
  const savedReact = imports.react
  const saved = { ...imports }
  let index = 0
  const values = ['authenticated', null, { user: { id: 'user' }, tenants: [] }]
  const jsx = (type, props) => ({ type, props: props ?? {} })
  imports.react = {
    createContext: () => ({ Provider: 'Provider' }),
    useContext: () => ({}), useCallback: fn => fn, useEffect: () => {},
    useRef: initial => ({ current: initial }),
    useState: initial => { const i = index++; return [i in values ? values[i] : initial, () => {}] }
  }
  imports['react/jsx-runtime'] = { jsx, jsxs: jsx }
  imports['lucide-react'] = {}
  imports['@/components/ui/dialog'] = {}
  imports['@/control/checks'] = { CheckRunner: class {}, withChecks: () => {} }
  imports['@/control/fleetPrefs'] = { clearManagedFleetPrefs() {} }
  imports['./api'] = { cpFetch: async () => ({}), broadcastAuthTermination() {}, setActiveTenantId() {} }
  imports['./ManagedLogin'] = { __esModule: true, default: 'Login' }
  try {
    const source = readFileSync(new URL('../src/components/managed/ManagedContext.tsx', import.meta.url), 'utf8')
    const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText
    const exports = {}
    Function('require', 'exports', ...Object.keys(context), js)(key => imports[key] ?? (() => { throw new Error('Unexpected dependency ' + key) })(), exports, ...Object.values(context))
    const tree = exports.ManagedProvider({ mode: 'managed', children: null })
    await tree.props.value.logout()
    assert.equal(location.searchParams.get('agent'), null)
    assert.equal(location.searchParams.get('session'), null)
    assert.equal(location.searchParams.get('run_id'), null)
  } finally {
    for (const key of Object.keys(imports)) if (!(key in saved)) delete imports[key]
    Object.assign(imports, saved)
    imports.react = savedReact
  }
})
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

const get = (path, signal) =>
  imports['./transport'].workspaceFetch(profile.baseUrl + path, {
    method: 'GET',
    headers: { Authorization: 'Bearer ' + token },
    signal
  })
async function connected() {
  activate()
  await checkConfig(valid, true)
}

test('CAP-02/03 shared reads have independent cancellation and no persistent response cache', async () => {
  await connected()
  let finish
  respond = () =>
    new Promise((resolve) => {
      finish = resolve
    })
  const controller = new AbortController()
  const first = get('/teams', controller.signal)
  const second = get('/teams')
  const status = () => store.useStore.getState().evidence.teams?.status
  assert.equal(status(), 'checking')
  oneRequest('GET', '/teams')
  controller.abort()
  await assert.rejects(first, { name: 'AbortError' })
  assert.equal(calls[0].signal.aborted, false)
  finish(Response.json([]))
  assert.deepEqual(await (await second).json(), [])
  assert.equal(status(), 'available')
  const next = new AbortController()
  const third = get('/teams', next.signal)
  assert.equal(status(), 'checking')
  next.abort()
  finish(new Response(null, { status: 401 }))
  await assert.rejects(third, { name: 'AbortError' })
  assert.equal(status(), 'available')
  assert.equal(calls.length, 2)
  assert.equal(store.useStore.getState().authToken, token)
})

test('CAP-06 no extension probe, no request after explicit exclusion, no automatic replay', async () => {
  await connected()
  await assert.rejects(get('/factory/catalog'), /extension is off/)
  assert.equal(calls.length, 0)
  respond = () =>
    Response.json(
      { code: 'unsupported_operation', detail: 'private' },
      { status: 501 }
    )
  const error = await get('/workflows')
  assert.equal(await error.text(), '')
  await assert.rejects(get('/workflows'), /explicitly excludes/)
  oneRequest('GET', '/workflows')
  store.resetEvidence()
  assert.equal(calls.length, 1)
  respond = () => Response.json([])
  await get('/workflows')
  assert.equal(store.useStore.getState().evidence.workflows.status, 'available')
  assert.equal(calls.length, 2)
})

test('CAP-09 delayed reads, including 401, cannot cross a revision, address, profile or re-check', async () => {
  for (const change of [
    { revision: 2, token: 'new' },
    { baseUrl: 'https://example.invalid' },
    { id: 'another' },
    null
  ]) {
    for (const http of [200, 401]) {
      await connected()
      let finish
      respond = () =>
        new Promise((resolve) => {
          finish = resolve
        })
      const late = get('/agents')
      const current = { ...store.useStore.getState().connections[0], ...change }
      if (change) store.commitConnections([current], current.id, current.id)
      else store.resetEvidence()
      assert(calls[0].signal.aborted)
      finish(Response.json([{ id: 'previous' }], { status: http }))
      await assert.rejects(late, { name: 'AbortError' })
      assert.equal(store.useStore.getState().authToken, current.token)
      assert.notEqual(
        store.useStore.getState().evidence.agents?.status,
        'available'
      )
    }
  }
})

test('CAP-09 same URL upgrade invalidates old results, but a resource 404 and access denial stay local', async () => {
  await connected()
  respond = () => Response.json({ agno_version: '3.2.1' })
  await get('/info')
  respond = () => Response.json([])
  await get('/agents')
  respond = () => new Response(null, { status: 404 })
  await get('/agents/missing')
  respond = () => new Response(null, { status: 403 })
  await get('/teams')
  const evidence = () => store.useStore.getState().evidence
  assert.equal(evidence().agentDetail.status, 'unknown')
  assert.equal(evidence().agents.status, 'available')
  assert.equal(evidence().teams.status, 'restricted')
  respond = () => Response.json({ agno_version: 'new-test-version' })
  await get('/info')
  assert.equal(evidence().teams, undefined)
  assert.equal(evidence().info.status, 'available')
})

test('CAP-08 refreshed DB configuration replaces stale no-storage hints in any response order', async () => {
  const row = activate()
  await checkConfig(
    () => Response.json({ agents: [], session: { dbs: [] } }),
    true
  )
  const evidence = () => store.useStore.getState().evidence
  assert.equal(evidence().sessions.status, 'notConfigured')
  store.resetEvidence()
  let release
  respond = () => {
    const path = new URL(calls.at(-1).url).pathname
    if (path === '/health') return Response.json({ status: 'ok' })
    if (path === '/info') return Response.json({ agno_version: '3.2.1' })
    return new Promise((resolve) => {
      release = resolve
    })
  }
  const pending = testSaved(store.useStore.getState().connections[0])
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(evidence().config.status, 'checking')
  release(
    Response.json({ agents: [], session: { dbs: [{ db_id: 'new-db' }] } })
  )
  await pending
  assert.equal(store.useStore.getState().activeId, row.id)
  assert.equal(evidence().sessions, undefined)
  assert.equal(evidence().history, undefined)
  assert.equal(evidence().compare, undefined)
  assert.equal(calls.length, 3)
})

test('CAP-03 a denied submission affects only the requested component and clears on re-check', async () => {
  await connected()
  const send = (id) =>
    imports['./transport'].workspaceFetch(
      profile.baseUrl + '/agents/' + id + '/runs',
      {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token }
      }
    )
  respond = () => new Response(null, { status: 403 })
  await send('first')
  await assert.rejects(send('first'), /Access denied/)
  respond = () => Response.json({})
  await send('second')
  assert.equal(calls.length, 2)
  store.resetEvidence()
  await send('first')
  assert.equal(calls.length, 3)
})

test('CAP-03 knowledge search records only validated results for the current connection', async () => {
  await connected()
  const { recordKnowledgeSearchResult } = imports['./transport']
  const old = store.useStore.getState().evidenceScope.signal
  recordKnowledgeSearchResult(old, true)
  assert.equal(store.useStore.getState().evidence.knowledgeSearch.status, 'available')
  recordKnowledgeSearchResult(old, false)
  assert.equal(store.useStore.getState().evidence.knowledgeSearch.status, 'error')
  store.resetEvidence()
  recordKnowledgeSearchResult(old, true)
  assert.equal(store.useStore.getState().evidence.knowledgeSearch, undefined)
})

test('model summary tracks the latest valid configuration and resets across connections', async () => {
  await connected()
  respond = () => Response.json({ agents: [], available_models: [] })
  await get('/config')
  assert.equal(store.useStore.getState().configuredModels, true)
  respond = () => Response.json({ agents: [] })
  await get('/config')
  assert.equal(store.useStore.getState().configuredModels, false)
  respond = () => Response.json({ agents: [], available_models: [{id:'sample'}] })
  await get('/config')
  assert.equal(store.useStore.getState().configuredModels, true)
  store.resetEvidence()
  assert.equal(store.useStore.getState().configuredModels, false)
})
