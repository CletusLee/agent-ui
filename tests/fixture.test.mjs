import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createContext, runInContext } from 'node:vm'

function source(name) {
  return readFileSync(new URL(name, import.meta.url), 'utf8')
}

function load({
  manual = true,
  suite = 'stream',
  port = 3198,
  data = true
} = {}) {
  const network = []
  const window = {
    fetch: async (url, init) => {
      network.push({ url, init })
      return new Response('Next')
    }
  }
  const context = createContext({
    window,
    location: new URL('http://127.0.0.1:' + port + '/?suite=' + suite),
    URL,
    URLSearchParams,
    Headers,
    Request,
    Response,
    crypto,
    ReadableStream,
    TextEncoder,
    // No Web Storage available to the manual workspace.
    localStorage: manual ? undefined : { removeItem() {} }
  })
  if (data) runInContext(source('control-data.js'), context)
  const script = source('control-fixture.js')
  runInContext(
    manual
      ? script.replace('const manual = false', 'const manual = true')
      : script,
    context
  )
  const f = window.fixture
  const request = (id, path, options = {}) => {
    const profile = f.profiles.find((p) => p[3] === id)
    return window.fetch(profile[2] + path, {
      redirect: 'error',
      credentials: 'omit',
      headers: ['/health', '/info'].includes(path)
        ? {}
        : { Authorization: 'Bearer ' + f.credential(id) },
      ...options
    })
  }
  return { network, window, f, request, context }
}

test('CP-MOCK.01 missing data or an incorrect origin stops manual setup', () => {
  assert.throws(() => load({ port: 3000 }), /dedicated test origin/)
  assert.throws(() => load({ data: false }), /installControlData/)
  const { window, f } = load()
  assert.equal(f.manual, true)
  assert.equal(f.fetch, window.fetch)
  assert.equal(
    Reflect.set(window, 'fetch', () => {}),
    false
  )
  assert.equal(Reflect.deleteProperty(window, 'fetch'), false)
})

test('CP-MOCK.03 five identities and per-example failures stay in memory', async () => {
  const { f, request, network } = load({ suite: 'migration' })
  assert.equal(f.ready, true)
  assert.equal(f.profiles.length, 5)
  assert.equal(
    (await (await request('A', '/config')).json()).os_id,
    'sample-local-1'
  )
  assert.equal(
    (await (await request('B', '/info')).json()).os_id,
    'sample-dev-2'
  )
  assert.equal((await request('C', '/health')).status, 200)
  assert.equal((await request('C', '/config')).status, 403)
  assert.equal(f.scenario('D'), 'missing')
  assert.equal((await request('D', '/config')).status, 401)
  await assert.rejects(request('E', '/health'), /offline/)
  f.profiles.push(['Extra', 'DEV', 'https://sample-6.example.org', '6'])
  assert.equal(
    (await (await request('6', '/info')).json()).os_id,
    'sample-dev-6'
  )
  f.scenarios.A = '401'
  assert.equal((await request('A', '/config')).status, 401)
  assert.equal((await request('B', '/config')).status, 200)
  f.scenarios = { ...f.defaults }
  assert.equal((await request('A', '/config')).status, 200)
  assert.equal(network.length, 0)
})

test('CP-MOCK.03 no real destination, ambiguous identity or unknown route is forwarded', async () => {
  const { window, request, network } = load()
  const asset = '/_next/static/test.js'
  await assert.rejects(window.fetch('https://other.example.org/config'))
  await assert.rejects(window.fetch('/api/agentos/config'))
  await assert.rejects(window.fetch('/health'))
  await assert.rejects(window.fetch(asset, { method: 'POST' }))
  await assert.rejects(
    window.fetch(asset, { headers: { Authorization: 'Bearer test' } })
  )
  await assert.rejects(
    request('B', '/config', {
      headers: { Authorization: 'Bearer synthetic-A-only' }
    })
  )
  await assert.rejects(request('B', '/config', { redirect: 'follow' }))
  assert.equal((await request('A', '/undefined')).status, 404)
  assert.equal(
    (await request('A', '/sessions/session-999/runs/052')).status,
    404
  )
  assert.equal(
    (await request('A', '/agents/not-listed/runs', { method: 'POST' })).status,
    404
  )
  assert.equal(network.length, 0)
  await window.fetch(asset)
  await window.fetch('/?view=control', { headers: { RSC: '1' } })
  assert.equal(network.length, 2)
  for (const { url, init } of network) {
    assert.equal(url.origin, 'http://127.0.0.1:3198')
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
  }
})

test('CP-MOCK.03 manual Chat ignores ?suite=stream and finishes on success and errors', async () => {
  const { f, request, network } = load()
  const body = new FormData()
  body.set('message', '你能做什麼？')
  body.set('session_id', '')
  const send = () =>
    request('A', '/agents/agent/runs', { method: 'POST', body })
  const response = await send()
  assert.equal(response.headers.get('Content-Type'), 'text/event-stream')
  const events = (await response.text())
    .trim()
    .split('\n\n')
    .map((s) => JSON.parse(s.slice(6)))
  assert.deepEqual(
    events.map((e) => e.event),
    ['RunStarted', 'RunContent', 'RunCompleted']
  )
  assert.ok(
    events.every(
      (e) =>
        e.run_id === events[0].run_id && e.session_id === events[0].session_id
    )
  )
  assert.match(events[1].content, /SIMULATED.*Reviewer A/)
  body.set('session_id', events[0].session_id)
  await send()
  const path =
    '/sessions/' + events[0].session_id + '/runs?type=agent&db_id=main'
  const history = await (await request('A', path)).json()
  assert.equal(history.length, 2)
  assert.equal(history[0].run_input, '你能做什麼？')
  assert.equal(history[0].content, events[2].content)
  assert.equal((await request('B', path)).status, 404)
  f.resetChats()
  assert.equal((await request('A', path)).status, 404)
  assert.doesNotMatch(JSON.stringify(f.calls), /你能做什麼|synthetic-/)
  for (const status of ['401', '403']) {
    f.scenarios.A = status
    assert.equal((await send()).status, Number(status))
  }
  f.scenarios.A = 'offline'
  await assert.rejects(send(), /offline/)
  assert.equal(f.streams.length, 0)
  assert.equal(network.length, 0)
})

test('CP-MOCK.03 only explicit automated transition suites keep streams open', async () => {
  for (const suite of ['stream', 'search-stream', 'preview', 'unknown']) {
    const { f, request, network } = load({ manual: false, suite })
    const response = await request('A', '/agents/agent/runs', {
      method: 'POST'
    })
    if (suite === 'stream' || suite === 'search-stream') {
      assert.equal(f.streams.length, 1)
      await response.body.cancel()
    } else {
      assert.equal(f.streams.length, 0)
      assert.match(await response.text(), /RunCompleted/)
    }
    assert.equal(network.length, 0)
  }
})

test('CP-MOCK.03 manual and automated examples share the same 052 and 048 comparison data', async () => {
  for (const manual of [true, false]) {
    const { context, request, network } = load({ manual, suite: 'journey' })
    if (!manual) {
      runInContext(
        'class Storage {}\nclass IDBObjectStore {}\nconst history = {}',
        context
      )
      runInContext(source('control-frontend.js'), context)
    }
    for (const [runId, status] of [
      ['052', 'FAILED'],
      ['048', 'COMPLETED']
    ]) {
      const path = '/sessions/session-' + runId + '/runs/' + runId
      const run = await (await request(manual ? 'A' : 'P', path)).json()
      assert.equal(run.run_id, runId)
      assert.equal(run.status, status)
      assert.equal(run.workflow_id, 'release')
    }
    assert.equal(network.length, 0)
  }
})
