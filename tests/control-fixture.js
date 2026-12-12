/* Isolated synthetic deployments. Never forward a request containing credentials. */
;(() => {
  if (
    location.protocol !== 'http:' ||
    location.hostname !== '127.0.0.1' ||
    location.port !== '3198'
  )
    throw Error('Use a dedicated test origin')
  // The launcher changes this literal only in the isolated manual copy.
  const manual = false
  const mode = manual ? null : new URLSearchParams(location.search).get('suite')
  const viewSuite = [
    'search-demo',
    'search',
    'search-timeout',
    'search-scope',
    'search-conflict',
    'search-target',
    'search-back',
    'views',
    'view-binding',
    'view-share',
    'view-guards',
    'view-dates',
    'view-storage',
    'view-disabled',
    'view-version',
    'view-broken',
    'view-restore'
  ].includes(mode)
  const frontend =
    viewSuite ||
    [
      'demo',
      'timeout',
      'journey',
      'events',
      'compare',
      'snapshot-auth',
      'snapshots'
    ].includes(mode)
  // Reproduce the extension mutation between HTML parsing and React hydration.
  if (mode === 'feedly' || mode === 'hydration-control') {
    const attribute = mode === 'feedly' ? 'data-feedly-mini' : 'data-unexpected'
    const apply = () => {
      if (!document.body) return
      document.body.setAttribute(attribute, 'yes')
      observer.disconnect()
    }
    const observer = new MutationObserver(apply)
    observer.observe(document.documentElement, { childList: true })
    apply()
    const reportError = console.error
    console.error = (...args) => {
      if (args.some((v) => typeof v === 'string' && v.includes(attribute)))
        window.fixture.hydrationMismatch = true
      reportError(...args)
    }
  }
  const realFetch = window.fetch.bind(window)
  const state = (window.fixture = {
    manual,
    calls: [],
    violations: [],
    streams: [],
    overrides: new Map(),
    viewSuite,
    traces: 0,
    profiles: [
      ['Factory Local', 'LOCAL', 'http://localhost:7777', 'A'],
      ['Factory Development', 'DEV', 'https://dev.example.org/os/b', 'B'],
      ['Factory Staging', 'UAT', 'https://uat.example.org/agentos', 'D'],
      ['Factory Production', 'PROD', 'https://prod.example.org', ''],
      ['Research Lab', 'DEV', 'https://lab.example.org/agentos', 'E'],
      ['Factory Reviewer', 'DEV', 'http://localhost:7777', 'C']
    ]
  })
  if (manual) {
    state.profiles = [
      ['Factory Local', 'LOCAL', 'http://localhost:7777', 'A'],
      ['Factory Development', 'DEV', 'https://dev.example.org/os/b', 'B'],
      ['Factory Staging', 'UAT', 'https://uat.example.org/agentos', 'C'],
      ['Factory Production', 'PROD', 'https://prod.example.org', 'D'],
      ['Research Lab', 'DEV', 'https://offline.example.org/lab', 'E']
    ]
    state.defaults = Object.freeze({
      A: 'normal',
      B: 'normal',
      C: '403',
      D: 'missing',
      E: 'offline'
    })
    state.scenarios = { ...state.defaults }
    state.scenario = (id) =>
      state.scenarios[id] ?? state.defaults[id] ?? 'normal'
    state.sampleId = (id) => {
      const row = state.profiles.find((profile) => profile[3] === id)
      const number = 'ABCDE'.indexOf(id) + 1 || id
      return row ? 'sample-' + row[1].toLowerCase() + '-' + number : undefined
    }
  }
  if (frontend) {
    if (mode !== 'view-restore') localStorage.removeItem('endpoint-storage')
    if (viewSuite && mode !== 'view-restore') {
      const key = 'agent-ui:saved-views'
      localStorage.removeItem(key)
      if (mode === 'view-broken') localStorage.setItem(key, '{')
      if (mode === 'view-version')
        localStorage.setItem(key, JSON.stringify({ version: 999, views: [] }))
      if (mode === 'view-disabled' || mode === 'view-storage') {
        for (const method of ['getItem', 'setItem']) {
          const fn = Storage.prototype[method]
          Storage.prototype[method] = function (k, ...args) {
            if (k === key) {
              if (mode === 'view-disabled')
                throw new DOMException('Disabled', 'SecurityError')
              if (method === 'setItem')
                throw new DOMException('Full', 'QuotaExceededError')
            }
            return fn.call(this, k, ...args)
          }
        }
      }
    }
    state.profiles = [
      ['Factory Production', 'PROD', 'https://prod.example.org', 'P'],
      ['Factory Staging', 'UAT', 'https://uat.example.org/agentos', 'U'],
      ['Restricted Reviewer', 'DEV', 'https://uat.example.org/agentos', 'R']
    ]
  }
  state.credential = (id) => (id ? 'synthetic-' + id + '-only' : '')
  state.page = (data) => ({
    data,
    meta: { page: 1, total_pages: 1, total_count: data.length, limit: 20 }
  })
  if (
    mode &&
    [
      'main',
      'files',
      'migration',
      'broken',
      'disabled',
      'stream',
      'search-stream',
      'ops',
      'preview',
      'guards',
      'matrix',
      'errors'
    ].includes(mode)
  ) {
    const key = 'endpoint-storage'
    if (mode === 'migration')
      localStorage.setItem(
        key,
        JSON.stringify({
          state: { selectedEndpoint: 'http://localhost:7777/' },
          version: 0
        })
      )
    else if (mode === 'broken') localStorage.setItem(key, '{')
    else if (mode === 'disabled')
      Object.defineProperty(window, 'localStorage', {
        get() {
          throw new Error('disabled')
        }
      })
    else localStorage.removeItem(key)
  }
  const violation = (detail) => {
    state.violations.push(detail)
    throw new Error('Unexpected fixture request')
  }
  const json = (state.json = (data, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json' }
    }))
  // Chat re-reads the session after a stream closes. Keep text only in this
  // page's memory, outside the request log, scoped by example and component.
  const chats = new Map()
  state.resetChats = (id) => {
    for (const [key, chat] of chats)
      if (!id || chat.id === id) chats.delete(key)
  }
  function chatHistory({ id, path, params }) {
    const type = params.get('type')
    const component = params.get('component_id')
    const main = !params.has('db_id') || params.get('db_id') === 'main'
    if (path === '/sessions' && component && ['agent', 'team'].includes(type)) {
      const rows = Array.from(chats.values())
        .filter(
          (c) =>
            main && c.id === id && c.type === type && c.component === component
        )
        .map((c) => c.session)
      return json(state.page(rows))
    }
    const match = path.match(
      /^\/sessions\/(sample-chat-[\w-]+)\/runs(?:\/([\w-]+))?$/
    )
    if (!match) return
    const chat = chats.get(match[1])
    if (!main || !chat || chat.id !== id || chat.type !== type)
      return json({}, 404)
    if (!match[2]) return json(chat.runs)
    const run = chat.runs.find((run) => run.run_id === match[2])
    return run ? json(run) : json({}, 404)
  }
  state.reply = (id, kind, target, body) => {
    const sessionId = body?.get?.('session_id')
    const previous = chats.get(sessionId)
    if (
      sessionId &&
      (!previous ||
        previous.id !== id ||
        previous.type !== kind ||
        previous.component !== target.id)
    )
      return json({ detail: 'Unknown sample session' }, 404)
    const reply =
      '**SIMULATED** · 我是 ' +
      target.name +
      '，這是本機的模擬回覆。你可以測試對話與切換身分。\n\nNo request reached AgentOS or an AI model.'
    const identity = {
      run_id: crypto.randomUUID(),
      session_id: sessionId || 'sample-chat-' + crypto.randomUUID(),
      [kind + '_id']: target.id,
      created_at: Math.floor(Date.now() / 1000)
    }
    const message = body?.get?.('message')
    const chat = previous ?? {
      id,
      type: kind,
      component: target.id,
      runs: [],
      session: {
        session_id: identity.session_id,
        session_name: target.name + ' · SIMULATED',
        session_type: kind,
        [kind + '_id']: target.id,
        db_id: 'main',
        created_at: identity.created_at
      }
    }
    chat.runs.push({
      ...identity,
      status: 'COMPLETED',
      content: reply,
      run_input: typeof message === 'string' ? message : ''
    })
    chats.set(identity.session_id, chat)
    const events = ['RunStarted', 'RunContent', 'RunCompleted'].map(
      (event, index) =>
        'data: ' +
        JSON.stringify({
          ...identity,
          event: kind === 'team' ? 'Team' + event : event,
          event_index: index + 1,
          status: index === 2 ? 'COMPLETED' : 'RUNNING',
          content: index === 0 ? '' : reply
        }) +
        '\n\n'
    )
    return new Response(events.join(''), {
      headers: { 'Content-Type': 'text/event-stream' }
    })
  }
  if (manual) window.installControlData(state, mode, true)
  const intercept = async (input, init = {}) => {
    const request = input instanceof Request ? input : null
    const url = new URL(request ? request.url : input, location.href)
    const headers = new Headers(init.headers ?? request?.headers)
    const method = (init.method ?? request?.method ?? 'GET').toUpperCase()
    const auth = headers.get('Authorization')
    if (url.origin === location.origin) {
      // Only Next's own chunks and page navigation may use the network.
      const asset = url.pathname.startsWith('/_next/static/')
      const navigation = url.pathname === '/' && headers.get('RSC') === '1'
      if (
        !(asset || navigation) ||
        !['GET', 'HEAD'].includes(method) ||
        url.username ||
        url.password ||
        ['Authorization', 'Proxy-Authorization', 'Cookie', 'X-API-Key'].some(
          (name) => headers.has(name)
        )
      )
        return violation('unexpected local request')
      return realFetch(url, {
        ...init,
        method,
        headers,
        credentials: 'omit',
        redirect: 'error'
      })
    }
    const matches = state.profiles.filter((p) =>
      url.href.startsWith(p[2] + '/')
    )
    if (!matches.length) return violation('unconfirmed destination')
    const path = url.pathname.slice(
      new URL(matches[0][2]).pathname.replace(/\/$/, '').length
    )
    const publicRead = ['/info', '/health'].includes(path)
    const found = matches.find(
      (p) => p[3] && auth === 'Bearer ' + state.credential(p[3])
    )
    if (publicRead ? auth : !found) return violation('incorrect identity')
    if (init.redirect !== 'error' || init.credentials !== 'omit')
      return violation('unsafe request options')
    const id = publicRead ? matches[0][3] : found[3]
    const call = {
      id,
      path,
      method,
      params: url.searchParams,
      signal: init.signal
    }
    state.calls.push(call)
    if (manual) {
      const scenario = state.scenario(id)
      if (scenario === 'offline') throw new TypeError('Sample offline')
      if (!publicRead) {
        if (scenario === '401' || scenario === 'missing') return json({}, 401)
        if (scenario === '403') return json({}, 403)
        if (scenario !== 'normal') return violation('unknown sample scenario')
      }
      if (method !== 'GET' && method !== 'POST')
        return violation('unexpected write')
      if (method === 'GET') {
        const history = chatHistory(call)
        if (history) return history
      }
      return state.frontendResponse(call, init.body)
    }
    if (
      method !== 'GET' &&
      !(
        method === 'POST' &&
        ['/agents/agent/runs', '/workflows/release/runs'].includes(path)
      )
    )
      return violation('unexpected write')
    const override = state.overrides.get(id + path)
    if (frontend && method !== 'GET') return violation('frontend write')
    if (override) return override(call)
    if (frontend) return state.frontendResponse(call)
    if (id === 'E') throw new TypeError('Network unreachable')
    if (method === 'GET' && path.startsWith('/sessions/sample-chat-'))
      return chatHistory(call) ?? json({}, 404)
    const agent = { name: 'Reviewer ' + id, id: 'agent', db_id: 'main' }
    const workflow = {
      name: 'Release ' + id,
      id: 'release',
      db_id: 'main',
      steps: [{ name: 'Review', type: 'agent', agent_id: 'agent' }]
    }
    const session = {
      session_id: 'shared-session',
      session_type: 'workflow',
      workflow_id: 'release',
      session_name: 'Review ' + id,
      created_at: 1781100000
    }
    const run = {
      ...session,
      run_id: 'shared-run',
      status: 'COMPLETED',
      content: 'Result for ' + id
    }
    const data = {
      '/health': { status: 'ok' },
      '/info': { name: 'Deployment ' + id, agno_version: '3.2.1' },
      '/config': {
        agents: [agent],
        teams: [],
        workflows: [workflow],
        session: { dbs: [{ db_id: 'main' }, { db_id: 'audit' }] }
      },
      '/agents': [agent],
      '/teams': [],
      '/agents/agent': agent,
      '/workflows': [workflow],
      '/workflows/release': workflow,
      '/factory/revision': {
        revision: 'revision-' + id,
        agents: 1,
        workflows: 1
      },
      '/factory/work-items': { work_items: [] },
      '/sessions': state.page(
        url.searchParams.get('type') === 'workflow' ? [session] : []
      ),
      '/sessions/shared-session/runs': [run],
      '/sessions/shared-session/runs/shared-run': run,
      '/sessions/shared-session/run-previews': [run],
      '/approvals': state.page([
        {
          id: 'review',
          source_name: 'Software Delivery · ' + id,
          approval_type: 'Release checklist',
          status: 'pending',
          workflow_id: 'release',
          session_id: 'shared-session',
          run_id: 'shared-run'
        }
      ]),
      '/queue/stats': { counts: { queued: id === 'B' ? 0 : 2 } },
      '/queue/jobs': state.page([
        {
          id: 'job-' + id,
          job_type: 'Candidate verification',
          status: 'queued',
          attempt: 1,
          max_attempts: 3,
          payload: 'hidden-field',
          error: 'hidden-field'
        }
      ]),
      '/schedules': state.page([
        {
          id: 'daily',
          name: 'Daily verification review',
          target_type: 'workflow',
          target_id: 'release',
          enabled: true,
          cron_expr: '0 9 * * 1-5',
          timezone: 'Asia/Taipei'
        }
      ]),
      '/schedules/daily/runs': state.page([
        {
          id: 'last',
          schedule_id: 'daily',
          run_id: 'shared-run',
          session_id: 'shared-session',
          db_id: 'main',
          triggered_at: 1781100000,
          status: 'completed'
        }
      ]),
      '/traces': state.page(
        Array.from({ length: state.traces }, (_, n) => ({
          trace_id: 'trace-' + n,
          run_id: 'shared-run',
          session_id: 'shared-session',
          name: 'Review ' + n,
          status: 'OK',
          total_spans: 1,
          duration: '1s',
          start_time: '2026-12-10T00:00:00Z',
          end_time: '2026-12-10T00:00:01Z',
          error_count: 0
        }))
      ),
      '/metrics': { metrics: [] },
      '/models': [],
      '/memories': state.page([]),
      '/learnings': state.page([])
    }
    if (method === 'POST') {
      // Only the automated transition tests need an indefinitely open stream.
      if (mode !== 'stream' && mode !== 'search-stream') {
        if (path.startsWith('/agents/'))
          return state.reply(id, 'agent', agent, init.body)
        return json({ detail: 'Unsupported sample request' }, 404)
      }
      const stream = new ReadableStream({
        start(controller) {
          const emit = (content) =>
            controller.enqueue(
              new TextEncoder().encode(
                'data: ' +
                  JSON.stringify({
                    ...run,
                    status: 'RUNNING',
                    event_index: 1,
                    event: path.startsWith('/agents')
                      ? 'RunContent'
                      : 'WorkflowStarted',
                    content
                  }) +
                  '\n\n'
              )
            )
          state.streams.push({ emit, signal: init.signal })
          emit('Receiving ' + id)
        }
      })
      return new Response(stream, {
        headers: { 'Content-Type': 'text/event-stream' }
      })
    }
    return Object.hasOwn(data, path) ? json(data[path]) : json({}, 404)
  }
  if (manual)
    Object.defineProperty(window, 'fetch', {
      value: intercept,
      configurable: false,
      writable: false
    })
  else window.fetch = intercept
  if (window.fetch !== intercept) throw Error('Cannot isolate sample requests')
  state.fetch = intercept
  state.ready = true
})()
