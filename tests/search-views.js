// Isolated search and saved view scenarios. Reuse the CP frontend transport,
// but change visible data between activations and reads.
;(() => {
  const f = window.fixture
  if (!f.viewSuite) return
  const { json, page, frontendResponse } = f
  const key = 'agent-ui:saved-views'
  const title = '驗證失敗'
  const trace = {
    trace_id: 'trace-1',
    run_id: '052',
    session_id: 'session-052',
    status: 'ERROR',
    name: '驗證 Trace',
    start_time: '2026-12-10T00:00:00Z',
    end_time: '2026-12-10T00:00:01Z',
    total_spans: 1,
    error_count: 1,
    duration: '1s'
  }
  const previous = Date
  let roll = 0
  if (new URLSearchParams(location.search).get('suite') === 'view-dates') {
    window.Date = class extends previous {
      static now() {
        return previous.now() + roll
      }
      constructor(...args) {
        super(...(args.length ? args : [previous.now() + roll]))
      }
    }
  }
  let latest = false
  f.frontendResponse = async (call) => {
    const { id, path, params } = call
    if (path === '/traces')
      return json(page(params.get('db_id') === 'archive' ? [] : [trace]))
    if (path === '/traces/trace-1')
      return json({ ...trace, tree: [], db_id: 'main' })
    if (path === '/metrics') return json({ metrics: [] })
    if (path.startsWith('/os/metrics/')) return json({})
    if (path === '/factory/catalog')
      return json({
        revision: '0001',
        skills: [
          {
            id: 'review-skill',
            description: 'Test skill',
            instructions: 'private-fixture-field',
            agents: []
          }
        ]
      })
    if (path === '/sessions/session-052/runs/053')
      return json({
        run_id: '053',
        session_id: 'session-052',
        workflow_id: 'release',
        db_id: 'main',
        content: 'Updated result',
        status: 'ERROR'
      })
    const result = await frontendResponse(call)
    if (!result.ok) return result
    const data = await result.json()
    if (path === '/config' || path === '/agents') {
      const agents = path === '/config' ? data.agents : data
      agents[0].name = '驗證助手'
      agents[1].name = '驗證助手'
      agents[2].name = '本機驗證'
      agents.push(
        { id: 'prefix', name: 'validator helper' },
        { id: 'suffix', name: 'test validator' },
        { id: id + '-scope', name: 'scope-' + id }
      )
    }
    if (path === '/config') {
      data.workflows[0].name = '驗證流程'
      data.teams[0].name = '驗證團隊'
      data.available_models = [
        { id: 'review-model', name: 'Review model', provider: 'Local' }
      ]
    }
    if (path === '/workflows') data[0].name = '驗證流程'
    if (path === '/sessions/session-052/runs') {
      data.data[0].status = 'ERROR'
      if (latest) data.data[0].run_id = '053'
    }
    if (path === '/sessions/session-052/runs/052') data.status = 'ERROR'
    return json(data)
  }
  f.searchViewsTest = async ({
    suite,
    q,
    all,
    assert,
    until,
    delay,
    dialog,
    btn,
    click,
    press,
    fill,
    view,
    active,
    select,
    choose,
    add,
    more,
    row,
    checkSecrets,
    report
  }) => {
    const label = (s, root = document) => q('[aria-label="' + s + '"]', root)
    const control = async (s, root = document) =>
      click(await until(() => label(s, root), 'missing ' + s))
    const params = () => new URLSearchParams(location.search)
    const callPath = (path) => f.calls.filter((c) => c.path === path)
    const search = () => q('dialog[aria-label="Global Search"][open]')
    const query = () => label('Search by name or ID')
    const choices = () => all('[role=option]', search())
    const match = (s) => choices().find((b) => b.textContent.includes(s))
    const text = () => dialog()?.textContent || ''
    const hotkey = async (key, extra = {}, target = document.activeElement) => {
      const event = new KeyboardEvent('keydown', {
        key,
        code: key === 'k' ? 'KeyK' : key,
        bubbles: true,
        cancelable: true,
        ...extra
      })
      target.dispatchEvent(event)
      await delay(70)
      return event.defaultPrevented
    }
    const width = () => {
      for (const el of [document.documentElement, q('main'), dialog()].filter(
        Boolean
      )) {
        assert(
          el.scrollWidth <= el.clientWidth + 1,
          'overflow ' +
            el.nodeName +
            ' ' +
            el.scrollWidth +
            '/' +
            el.clientWidth
        )
      }
    }
    const open = async (term = '') => {
      await control('Search')
      await until(query, 'search input')
      assert(query().value === '', 'cleared input')
      if (term) await fill(query(), term)
      width()
    }
    const close = async () => {
      await control('Close', dialog())
      await until(() => !dialog(), 'close dialog')
    }
    const viewRow = (name) =>
      dialog() &&
      all('article', dialog()).find((e) => e.textContent.includes(name))
    const manage = async (name, action) =>
      press(action, await until(() => viewRow(name), 'view ' + name))
    const saved = () => JSON.parse(localStorage.getItem(key))?.views || []
    const selectDB = async (db) => {
      const field = await until(
        () =>
          all('main select').find(
            (el) => q('[value="' + db + '"]', el) && !el.disabled
          ),
        'DB ' + db
      )
      if (field.value !== db) await fill(field, db)
      await until(() => params().get('db_id') === db, 'applied DB ' + db)
      await delay(180)
    }
    const filtered = async () => {
      await view('Runs')
      await selectDB('main')
      await until(
        () =>
          params().get('session_id') === 'session-052' && btn('Apply filters'),
        'selected Session'
      )
      const form = q('[aria-label="Run history filters"] form')
      await fill(q('select', form), 'ERROR')
      const [after, before] = all('[type="datetime-local"]', form)
      await fill(after, '2026-01-01T01:00')
      await fill(before, '2027-01-01T01:00')
      await press('Apply filters')
      await until(
        () =>
          params().get('runs_status') === 'ERROR' &&
          params().get('run_id') === '052' &&
          btn('Compare runs'),
        'filtered run'
      )
      await delay(250)
    }
    const create = async (name, range) => {
      await control('Save view')
      await fill(await until(() => label('View name'), 'name'), name)
      if (range) await fill(label('Date range'), range)
      if (name === title)
        assert(
          /workflow|驗證流程/i.test(text()) &&
            text().includes('main') &&
            text().includes('ERROR') &&
            !text().includes('session-052'),
          'preview filters'
        )
      width()
      await press('Save', dialog())
      await until(() => viewRow(name), 'created ' + name)
      width()
    }
    const safe = () => {
      assert(
        f.calls.every((c) => c.method === 'GET'),
        'write'
      )
      assert(!f.violations.length, 'sink or transport violation')
      if (!['view-disabled', 'view-storage'].includes(suite)) {
        checkSecrets()
        assert(
          !/session-052|synthetic-|private-fixture-field|query-canary-852|https:|trace-1|Verification|run_id|session_id|trace_id|runs_page|cursor/.test(
            localStorage.getItem(key) || ''
          ),
          'unexpected persisted field'
        )
      }
    }
    const journey = async () => {
      await filtered()
      const start = f.calls.length
      await create(title)
      const [entry] = saved()
      const allowed = [
        'view',
        'db_id',
        'session_type',
        'component_id',
        'runs_status',
        'runs_created_after',
        'runs_created_before'
      ]
      assert(
        Object.keys(entry.conditions).sort().join() === allowed.sort().join(),
        'Runs keys'
      )
      assert(
        entry.conditions.view === 'runs' &&
          entry.conditions.component_id === 'release' &&
          entry.conditions.db_id === 'main' &&
          entry.conditions.runs_status === 'ERROR',
        'Runs conditions'
      )
      await manage(title, 'Pin')
      assert(saved()[0].pinned, 'pin')
      await manage(title, 'Share')
      const share = new URL(
        (await until(() => label('Share link'), 'share')).value
      )
      assert(
        share.searchParams.get('runs_status') === 'ERROR' &&
          share.searchParams.get('view') === 'runs' &&
          [...share.searchParams.keys()].every((k) =>
            [
              'view',
              'shared_view',
              'runs_status',
              'runs_created_after',
              'runs_created_before'
            ].includes(k)
          ),
        'share whitelist'
      )
      assert(
        !share.href.includes(entry.id) &&
          !share.href.includes('release') &&
          !share.href.includes('main') &&
          !share.href.includes('052'),
        'private link'
      )
      await close()
      assert(f.calls.length === start, 'management request')
      await view('Control Plane')
      const local = f.calls.length
      await open()
      assert(match(title), 'pinned empty search')
      await fill(query(), '驗證')
      assert(
        match(title) && match('驗證助手') && match('驗證流程'),
        'mixed results'
      )
      assert(f.calls.length === local, 'search request')
      latest = true
      await click(match(title))
      await until(
        () =>
          params().get('view') === 'runs' &&
          q('select[aria-controls="run-history"] [value="session-052"]'),
        'manual session'
      )
      await delay(200)
      assert(
        !params().has('session_id') &&
          !params().has('run_id') &&
          params().get('runs_status') === 'ERROR' &&
          (params().get('runs_page') || '1') === '1',
        'implicit selection'
      )
      assert(
        !f.calls.slice(local).some((c) => c.path.endsWith('/runs')),
        'unselected session request'
      )
      const field = q('select[aria-controls="run-history"]')
      if (field.getClientRects().length) await fill(field, 'session-052')
      else
        await click(
          q(
            'button[aria-controls="run-history"] [title="session-052"]'
          ).closest('button')
        )
      await until(
        () =>
          params().get('run_id') === '053' &&
          q('#selected-run-details')?.textContent.includes('053'),
        'fresh result'
      )
      const request = callPath('/sessions/session-052/runs').at(-1)
      for (const [k, v] of Object.entries({
        type: 'workflow',
        db_id: 'main',
        status: 'ERROR',
        created_after: String(
          Date.parse(entry.conditions.runs_created_after) / 1000
        ),
        created_before: String(
          Date.parse(entry.conditions.runs_created_before) / 1000
        )
      })) {
        assert(request.params.get(k) === v, 'run condition ' + k)
      }
      width()
      history.back()
      await until(
        () => params().get('view') === 'runs' && !params().has('session_id'),
        'return to picker'
      )
      await delay(180)
      assert(!params().has('session_id'), 'return auto-selected')
      history.back()
      await until(
        () => params().get('view') === 'control',
        'return to workspace'
      )
      safe()
    }
    const exact = async (type, id) => {
      await open(id)
      await press('Find ' + type + ' ID', dialog())
      await fill(
        await until(() => label('Search database'), 'lookup db'),
        'main'
      )
      if (type === 'Run') {
        await fill(label('Component type'), 'workflow')
        await fill(label('Component ID'), 'release')
        assert(!btn('Verify & open', dialog()), 'missing Session')
        await fill(label('Session ID'), 'session-052')
      } else await fill(label('Related Run ID'), '052')
      width()
    }
    const escape = async () => {
      await hotkey('Escape')
      // Browser-default dialog cancellation is absent from synthetic key events.
      if (search())
        search().dispatchEvent(new Event('cancel', { cancelable: true }))
      await until(() => !search(), 'close search')
    }
    const searchTest = async () => {
      const count = f.calls.length
      const opener = label('Search')
      opener.focus()
      await hotkey('k', { ctrlKey: true })
      await until(query, 'Ctrl+K')
      assert(document.activeElement === query(), 'focus input')
      const selection = () =>
        query().getAttribute('aria-activedescendant') ||
        choices().find((b) => b.getAttribute('aria-selected') === 'true')
          ?.textContent ||
        document.activeElement.textContent
      const original = selection()
      await hotkey('ArrowDown')
      assert(selection() !== original, 'arrow down')
      await hotkey('ArrowUp')
      assert(selection() === original, 'arrow up')
      await fill(query(), 'query-canary-852')
      assert(/no matches/i.test(text()), 'empty')
      await escape()
      assert(document.activeElement === opener, 'restored focus')
      await hotkey('k', { metaKey: true })
      await until(query, 'Cmd+K')
      assert(!query().value, 'new search')
      await escape()
      await hotkey('k', { ctrlKey: true, isComposing: true }, opener)
      assert(!search(), 'IME')
      const input = label('Search name or URL')
      input.focus()
      await hotkey('k', { ctrlKey: true })
      assert(!search(), 'editable target')
      await press('Add AgentOS', q('main'))
      await hotkey('k', { ctrlKey: true }, dialog())
      assert(!search(), 'nested editor')
      await press('Cancel', dialog())
      await open('驗證')
      assert(
        choices().filter((b) => b.textContent.includes('驗證助手')).length ===
          2 &&
          match('驗證團隊') &&
          match('驗證流程') &&
          match('本機驗證'),
        'catalog matches'
      )
      await fill(query(), 'validator')
      assert(choices()[0]?.textContent.includes('驗證助手'), 'exact ID first')
      assert(
        choices().indexOf(match('validator helper')) <
          choices().indexOf(match('test validator')),
        'prefix before partial'
      )
      await fill(query(), 'private-fixture-field')
      assert(
        !choices().length && /not loaded/i.test(text()),
        'unloaded or private result'
      )
      await fill(query(), 'scope-P')
      assert(match('scope-P') && !match('scope-U'), 'deployment isolation')
      await escape()
      assert(f.calls.length === count, 'typing request')
      await open('Tools')
      await hotkey('Enter')
      await until(
        () => params().get('view') === 'tools' && !search(),
        'enter Tools'
      )
      await until(() => callPath('/agents/validator').length, 'loaded tools')
      await delay(350)
      const loaded = f.calls.length
      await open('verify')
      assert(match('verify'), 'loaded tool')
      await fill(query(), 'review-model')
      assert(match('review-model') || match('Review model'), 'loaded model')
      await fill(query(), 'private-fixture-field')
      assert(!choices().length, 'private parameters')
      await escape()
      assert(f.calls.length === loaded, 'loaded search request')
      await view('Control Plane')
      await choose(1)
      await open('scope-U')
      assert(match('scope-U'), 'UAT')
      await escape()
      await choose(2)
      await open('scope-U')
      assert(!match('scope-U'), 'same host stale')
      await fill(query(), 'scope-R')
      assert(match('scope-R'), 'second identity')
      await escape()
      await select(0)
      await press('Confirm switch', dialog())
      await until(() => active().includes('Production') && !dialog(), 'PROD')
      await delay(150)
      await lookups()
    }
    const lookups = async () => {
      const path = '/sessions/session-052/runs/052'
      const request = 'P' + path
      const count = f.calls.length
      await exact('Run', '052')
      assert(count === f.calls.length, 'incomplete read')
      const submit = () => press('Verify & open', dialog())
      if (suite === 'search-timeout') {
        f.overrides.set(
          request,
          (c) =>
            new Promise((_, reject) =>
              c.signal.addEventListener(
                'abort',
                () => reject(c.signal.reason),
                { once: true }
              )
            )
        )
        await submit()
        await delay(14500)
        await until(() => /timed out|timeout/i.test(text()), '15s timeout')
        assert(f.calls.length === count + 1, 'expanded timeout')
        safe()
        return
      }
      for (const status of [403, 404]) {
        f.overrides.set(request, () => json({}, status))
        await submit()
        await until(() => text().includes(String(status)), String(status))
      }
      for (const wrong of [
        { session_id: 'session-051' },
        { workflow_id: 'other' },
        { db_id: 'archive' }
      ]) {
        f.overrides.set(request, () =>
          json({
            run_id: '052',
            session_id: 'session-052',
            workflow_id: 'release',
            ...wrong
          })
        )
        await submit()
        await until(() => q('[role=alert]', dialog()), 'identity guard')
        assert(params().get('view') === 'control', 'wrong lookup')
      }
      let release, signal
      f.overrides.set(
        request,
        (c) =>
          new Promise((resolve) => {
            signal = c.signal
            release = () =>
              resolve(
                json({
                  run_id: '052',
                  session_id: 'session-052',
                  workflow_id: 'release'
                })
              )
          })
      )
      await submit()
      await until(() => release, 'held lookup')
      await escape()
      release()
      await delay(140)
      assert(
        signal.aborted && params().get('view') === 'control',
        'cancel lookup'
      )
      f.overrides.delete(request)
      await exact('Run', '052')
      await submit()
      const call = f.calls[count]
      assert(
        call.path === path &&
          call.params.get('type') === 'workflow' &&
          call.params.get('db_id') === 'main',
        'identity query'
      )
      await until(
        () => params().get('run_id') === '052' && btn('Compare runs'),
        'run detail'
      )
      await delay(230)
      await open('session-052')
      assert(match('session-052'), 'loaded session')
      await fill(query(), '052')
      assert(match('052'), 'loaded run')
      await escape()
      await selectDB('archive')
      await open('session-052')
      assert(!match('session-052'), 'DB isolation')
      await escape()
      await exact('Trace', 'trace-1')
      f.overrides.set('P/traces/trace-1', () =>
        json({ ...trace, trace_id: 'trace-2', tree: [] })
      )
      await submit()
      await until(() => q('[role=alert]', dialog()), 'trace conflict')
      f.overrides.delete('P/traces/trace-1')
      await submit()
      await until(() => params().get('trace_id') === 'trace-1', 'trace detail')
      const read = callPath('/traces/trace-1')[0]
      assert(
        read.params.get('db_id') === 'main' &&
          read.params.get('run_id') === '052',
        'trace identity'
      )
      await delay(270)
      await open('trace-1')
      assert(match('trace-1'), 'loaded trace')
      await escape()
      safe()
    }
    const dateViews = async () => {
      await view('Observe')
      await selectDB('main')
      await fill(label('Status'), 'ERROR')
      await fill(label('Run ID'), '052')
      await press('篩選')
      await until(
        () =>
          params().get('trace_status') === 'ERROR' &&
          params().get('trace_run_id') === '052',
        'trace filters'
      )
      await create('錯誤追蹤')
      const traces = saved()[0].conditions
      assert(
        traces.trace_status === 'ERROR' &&
          traces.observability_view === 'traces' &&
          !traces.trace_run_id,
        'Trace conditions'
      )
      await close()
      await press('Metrics')
      const dates = await until(
        () => q('main input[type=date]') && all('main input[type=date]'),
        'Metrics dates'
      )
      await fill(dates[0], '2026-10-05')
      await fill(dates[1], '2026-10-09')
      await press('Load metrics')
      await until(
        () => params().get('metrics_start') === '2026-10-05',
        'Metrics applied'
      )
      await create('固定用量', 'fixed')
      await close()
      await create('每週用量', 'last7')
      assert(
        saved()[1].conditions.metrics_end === '2026-10-09' &&
          saved()[2].conditions.metrics_relative === 'last7' &&
          !saved()[2].conditions.metrics_start,
        'date conditions'
      )
      const today = new Date().toISOString().slice(0, 10)
      await manage('每週用量', 'Open')
      await until(
        () => params().get('metrics_end') === today,
        'initial UTC range'
      )
      await delay(200)
      roll += 86400000
      await control('My views')
      await manage('每週用量', 'Open')
      const tomorrow = new Date().toISOString().slice(0, 10)
      const start = new Date(Date.now() - 6 * 86400000)
        .toISOString()
        .slice(0, 10)
      await until(
        () =>
          callPath('/metrics').at(-1)?.params.get('ending_date') === tomorrow,
        'relative day shift'
      )
      assert(
        callPath('/metrics').at(-1).params.get('starting_date') === start &&
          today !== tomorrow,
        'inclusive UTC'
      )
      await control('My views')
      await manage('固定用量', 'Open')
      await until(
        () =>
          callPath('/metrics').at(-1)?.params.get('ending_date') ===
          '2026-10-09',
        'fixed UTC range'
      )
      assert(
        callPath('/metrics').at(-1).params.get('starting_date') ===
          '2026-10-05',
        'fixed start'
      )
      await control('My views')
      await manage('錯誤追蹤', 'Open')
      await until(
        () =>
          params().get('trace_status') === 'ERROR' &&
          !params().has('trace_run_id'),
        'trace reapply'
      )
      await delay(200)
      const traceParams = callPath('/traces').at(-1).params
      assert(
        traceParams.get('status') === 'ERROR' &&
          !traceParams.has('run_id') &&
          traceParams.get('db_id') === 'main',
        'Trace request'
      )
      width()
      safe()
    }
    const management = async () => {
      await filtered()
      const start = f.calls.length
      await create(title)
      const original = saved()[0].id
      await manage(title, 'Pin')
      await manage(title, 'Unpin')
      await manage(title, 'Rename')
      await fill(label('View name'), '驗證錯誤')
      await press('Save', dialog())
      assert(
        saved()[0].name === '驗證錯誤' &&
          !saved()[0].pinned &&
          saved()[0].id === original,
        'stable rename'
      )
      await close()
      await control('Save view')
      await fill(label('View name'), '驗證錯誤')
      await press('Save', dialog())
      assert(
        text().includes('already exists') && saved().length === 1,
        'duplicate'
      )
      await press('Cancel', dialog())
      await create('temporary')
      await manage('temporary', 'Delete')
      await press('Cancel', dialog())
      assert(saved().length === 2, 'cancel delete')
      await manage('temporary', 'Delete')
      await press('Delete view', dialog())
      assert(saved().length === 1, 'delete')
      await close()
      await open('驗證錯誤')
      assert(match('驗證錯誤') && !match(title), 'search synchronized')
      await escape()
      assert(f.calls.length === start, 'management reads')
      await fill(q('[aria-label="Run history filters"] form select'), 'PAUSED')
      await press('Apply filters')
      await until(
        () => params().get('runs_status') === 'PAUSED' && btn('Compare runs'),
        'changed filters'
      )
      await delay(250)
      const update = f.calls.length
      await control('My views')
      await manage('驗證錯誤', 'Update filters')
      assert(
        text().includes('PAUSED') &&
          saved()[0].conditions.runs_status === 'ERROR',
        'explicit update'
      )
      await press('Update', dialog())
      assert(
        saved()[0].conditions.runs_status === 'PAUSED' &&
          saved()[0].id === original &&
          update === f.calls.length,
        'updated filters'
      )
      await close()
      await view('Control Plane')
      const createUrl = URL.createObjectURL
      const clickAnchor = HTMLAnchorElement.prototype.click
      let file
      try {
        URL.createObjectURL = (blob) => {
          file = blob
          return createUrl(blob)
        }
        HTMLAnchorElement.prototype.click = () => {}
        await press('Export')
        await press('Download JSON', dialog())
        await until(() => file, 'connection backup')
        const exported = await file.text()
        assert(
          !exported.includes('驗證錯誤') &&
            !exported.includes(original) &&
            !exported.includes('runs_status'),
          'backup isolation'
        )
      } finally {
        URL.createObjectURL = createUrl
        HTMLAnchorElement.prototype.click = clickAnchor
      }
      for (const [message, override] of [
        [
          'Database',
          () =>
            json({
              session: { dbs: [{ db_id: 'archive' }] },
              workflows: [{ id: 'release' }]
            })
        ],
        [
          'Component',
          () => json({ session: { dbs: [{ db_id: 'main' }] }, workflows: [] })
        ],
        ['403', () => json({}, 403)]
      ]) {
        f.overrides.set('P/config', override)
        const reads = f.calls.length
        await control('My views')
        await manage('驗證錯誤', 'Open')
        await until(
          () => text().includes(message) && q('dialog [role=alert]'),
          'guard ' + message
        )
        assert(
          params().get('view') === 'control' &&
            f.calls.length === reads + 1 &&
            f.calls.at(-1).path === '/config',
          'expanded query'
        )
        await close()
      }
      f.overrides.set('P/config', () => json({}, 401))
      await control('My views')
      await manage('驗證錯誤', 'Open')
      await until(
        () => !q('[data-connected=true]') && !dialog(),
        'invalidated token'
      )
      f.overrides.delete('P/config')
      assert(params().get('view') === 'control', '401 navigation')
      await choose(1)
      await filtered()
      await create(title)
      await close()
      await view('Control Plane')
      await choose(2)
      await control('My views')
      assert(
        !viewRow(title) && !viewRow('驗證錯誤'),
        'same host different connection'
      )
      await close()
      await more(1, 'Edit connection')
      await fill(all('input', dialog())[1], 'https://new.example.org')
      await press('Save', dialog())
      assert(
        saved().length === 1 && saved()[0].id === original,
        'address invalidation'
      )
      await more(0, 'Remove connection')
      await press('Remove connection', dialog())
      assert(saved().length === 0, 'source removal')
      safe()
    }
    const storage = async () => {
      await filtered()
      const count = f.calls.length
      await create(title)
      assert(text().includes('only in this tab'), 'temporary storage')
      await close()
      await open(title)
      assert(match(title) && count === f.calls.length, 'tab-only results')
      await escape()
      if (suite === 'view-broken')
        assert(localStorage.getItem(key) === '{', 'untouched damaged data')
      if (suite === 'view-version')
        assert(
          JSON.parse(localStorage.getItem(key)).version === 999,
          'untouched unsupported data'
        )
      safe()
    }
    const scope = async () => {
      await view('Tools')
      await delay(350)
      await open('review-skill')
      assert(match('review-skill'), 'loaded skill')
      await control('Clear search', search())
      assert(
        !query().value && document.activeElement === query(),
        'clear search'
      )
      await escape()
      await view('Observe')
      await selectDB('main')
      await open('trace-1')
      await click(await until(() => match('trace-1'), 'trace index'))
      await until(
        () => params().get('trace_id') === 'trace-1',
        'verified trace navigation'
      )
      await delay(250)
      await open()
      assert(match('trace-1'), 'recent trace')
      await escape()
      f.overrides.set('P/traces', () => json({}, 403))
      await selectDB('archive')
      await open('trace-1')
      assert(
        !match('trace-1') && /restricted/i.test(text()),
        'restricted trace coverage'
      )
      await escape()
      let release, signal
      f.overrides.set(
        'P/traces',
        (c) =>
          new Promise((resolve) => {
            signal = c.signal
            release = () =>
              resolve(json(page([{ ...trace, trace_id: 'late-trace' }])))
          })
      )
      await selectDB('main')
      await until(() => release, 'delayed trace')
      await choose(1)
      release()
      await delay(180)
      assert(signal.aborted, 'cancel stale trace')
      await open('late-trace')
      assert(!match('late-trace'), 'late trace indexed')
      await escape()
      await open()
      assert(!match('trace-1'), 'recent trace crossed connection')
      await escape()
      await view('Control Plane')
      f.overrides.set('U/sessions/session-052/runs/052', () => json({}, 401))
      await exact('Run', '052')
      await press('Verify & open', dialog())
      await until(() => !search() && !q('[data-connected=true]'), '401 reset')
      await open('驗證')
      assert(!match('驗證助手') && text().includes('Offline'), 'offline search')
      await escape()
      safe()
    }
    const back = async () => {
      const before = params().get('db_id')
      await view('Tools')
      await until(
        () => params().get('view') === 'tools' && q('#catalog-inspector'),
        'tools page'
      )
      assert(params().get('db_id') === before, 'database changed before lookup')
      const path = '/sessions/session-052/runs/052'
      let release, signal
      f.overrides.set(
        'P' + path,
        (call) =>
          new Promise((resolve) => {
            signal = call.signal
            release = () => resolve(f.frontendResponse(call))
          })
      )
      await exact('Run', '052')
      await press('Verify & open', dialog())
      await until(() => release, 'pending exact lookup')
      assert(!signal.aborted, 'lookup aborted before Back')
      history.back()
      await until(
        () => params().get('view') === 'control' && row(0),
        'back to control'
      )
      release()
      await delay(300)
      assert(
        signal.aborted &&
          !search() &&
          params().get('view') === 'control' &&
          params().get('db_id') === before &&
          callPath(path).length === 1,
        'late exact result navigated after Back'
      )
      await open()
      assert(!match('session-052'), 'cancelled lookup remembered')
      await escape()
      safe()
    }
    const targets = async () => {
      await view('Observe')
      await selectDB('main')
      await open('trace-1')
      await click(await until(() => match('trace-1'), 'loaded trace'))
      await until(
        () => params().get('trace_id') === 'trace-1',
        'selected trace'
      )
      await delay(250)
      await open()
      assert(match('trace-1'), 'recent trace in main')
      await escape()
      await view('Data')
      const database = await until(
        () =>
          all('main select').find(
            (el) => el.value === 'main' && q('[value=""]', el) && !el.disabled
          ),
        'inherited Data database'
      )
      await fill(database, '')
      await until(() => !params().has('db_id'), 'Data default database')
      await open()
      assert(!match('trace-1'), 'recent entry after reset to default database')
      await fill(query(), 'trace-1')
      assert(!match('trace-1'), 'old trace indexed under default database')
      await escape()

      const a = {
        id: 'lookup-tool-a',
        name: '同名工具',
        description: 'First tool details'
      }
      const b = {
        id: 'lookup-tool-b',
        name: '同名工具',
        description: 'Second tool details'
      }
      const unnamedId = { name: 'tool-by-name' }
      let reordered = false
      f.overrides.set('P/agents/validator', () =>
        json({
          id: 'validator',
          name: '驗證助手',
          tools: { tools: reordered ? [unnamedId, a, b] : [a, b, unnamedId] }
        })
      )
      await view('Tools')
      await until(
        () => q('#catalog-inspector')?.textContent.includes(a.description),
        'initial tools'
      )
      const count = f.calls.length
      await open(unnamedId.name)
      assert(match(unnamedId.name), 'name-only tool')
      await fill(query(), a.name)
      assert(
        choices().length === 2 && match(a.id) && match(b.id),
        'distinct IDs for tools with identical names'
      )
      await fill(query(), b.id)
      assert(
        choices().length === 1 &&
          match(b.id) &&
          !match(a.id) &&
          f.calls.length === count,
        'tool ID search'
      )
      reordered = true
      await click(match(b.id))
      await until(
        () =>
          params().has('catalog_item') &&
          q('#catalog-inspector')?.textContent.includes(b.description),
        'stable tool selection after reordering'
      )
      assert(
        f.calls.length > count &&
          !q('#catalog-inspector').textContent.includes(a.description),
        'stale tool selected by position'
      )
      width()
      safe()
    }
    const conflicts = async () => {
      // Verification succeeds. Only the destination's independent read changes.
      const verifyThenReturn = (path, response) => {
        let count = 0
        f.overrides.set('P' + path, (call) =>
          ++count === 1 ? f.frontendResponse(call) : json(response)
        )
        return () => count
      }
      const traceError =
        'AgentOS returned a different trace than the selected trace or filters.'
      const wrongTrace = {
        ...trace,
        db_id: 'archive',
        name: 'wrong-trace-marker'
      }
      const reads = verifyThenReturn('/traces/trace-1', {
        ...wrongTrace,
        tree: []
      })
      f.overrides.set('P/traces', () => json(page([wrongTrace])))
      await exact('Trace', 'trace-1')
      await press('Verify & open', dialog())
      await until(
        () =>
          params().get('trace_id') === 'trace-1' &&
          q('main')?.textContent.includes(traceError) &&
          q('main').textContent.includes(
            'AgentOS returned traces outside the selected filters.'
          ),
        'cross-database trace details and list'
      )
      assert(
        reads() >= 2 &&
          [...callPath('/traces'), ...callPath('/traces/trace-1')].every(
            (c) => c.params.get('db_id') === 'main'
          ) &&
          !q('main').textContent.includes(wrongTrace.name),
        'wrong trace rendered'
      )
      await open('trace-1')
      assert(!match('trace-1'), 'wrong trace indexed')
      await escape()
      await view('Control Plane')
      const bare = verifyThenReturn('/traces/trace-1', {
        db_id: 'main',
        run_id: '052',
        name: 'unverified-trace-marker',
        spans: []
      })
      f.overrides.set('P/traces', () => json(page([])))
      await exact('Trace', 'trace-1')
      await press('Verify & open', dialog())
      await until(
        () => bare() >= 2 && q('main')?.textContent.includes(traceError),
        'missing trace ID'
      )
      assert(
        !q('main').textContent.includes('unverified-trace-marker'),
        'bare trace rendered'
      )
      await view('Control Plane')
      f.overrides.set('P/sessions', async (call) => {
        const sessions = await (await f.frontendResponse(call)).json()
        for (const item of sessions.data) {
          item.db_id = 'archive'
          item.session_name = 'wrong-session-marker'
        }
        return json(sessions)
      })
      await exact('Run', '052')
      await press('Verify & open', dialog())
      await until(
        () =>
          params().get('run_id') === '052' &&
          q('main')?.textContent.includes(
            'AgentOS returned sessions outside the selected database.'
          ),
        'cross-database sessions'
      )
      assert(
        callPath('/sessions/session-052/runs/052')[0]?.params.get('db_id') ===
          'main' &&
          callPath('/sessions').at(-1)?.params.get('db_id') === 'main' &&
          !q('main').textContent.includes('wrong-session-marker'),
        'wrong session rendered'
      )
      await open('session-052')
      assert(!match('session-052'), 'wrong session indexed')
      await escape()
      f.overrides.delete('P/sessions')
      for (const [reason, conflict] of [
        ['child run', { parent_run_id: 'different-parent' }],
        ['missing session ID', { session_id: undefined }],
        ['missing workflow ID', { workflow_id: undefined }]
      ]) {
        await view('Control Plane')
        const count = verifyThenReturn('/sessions/session-052/runs/052', {
          db_id: 'main',
          run_id: '052',
          session_id: 'session-052',
          workflow_id: 'release',
          content: 'wrong-run-marker',
          ...conflict
        })
        await exact('Run', '052')
        await press('Verify & open', dialog())
        await until(
          () =>
            count() >= 2 &&
            q('main')?.textContent.includes(
              'The selected parent run could not be verified.'
            ),
          reason
        )
        assert(
          !q('main').textContent.includes('wrong-run-marker'),
          'wrong run rendered'
        )
      }
      width()
      safe()
    }
    const binding = async () => {
      await filtered()
      await create(title)
      const oldId = saved()[0].connectionId
      await close()
      await view('Control Plane')
      const write = Storage.prototype.setItem
      let blocked = false
      Storage.prototype.setItem = function (k, ...args) {
        if (k === key) {
          blocked = true
          throw new DOMException('Disabled', 'SecurityError')
        }
        return write.call(this, k, ...args)
      }
      try {
        await more(0, 'Edit connection')
        await fill(all('input', dialog())[1], f.profiles[1][2])
        await fill(q('[type=password]', dialog()), f.credential('U'))
        await press('Save changes', dialog())
        await press('Confirm switch', dialog())
        await until(
          () => !dialog() && active().includes('Production'),
          'rebind PROD'
        )
        await until(() => blocked, 'simulate stale preferences')
      } finally {
        Storage.prototype.setItem = write
      }
      const profiles = JSON.parse(localStorage.getItem('endpoint-storage'))
      const current = profiles.connections.find(
        (c) => c.id === profiles.activeId
      )
      assert(
        current?.baseUrl === f.profiles[1][2] &&
          current.name === f.profiles[0][0] &&
          !profiles.connections.some((c) => c.id === oldId) &&
          saved()[0]?.connectionId === oldId,
        'stale preferences must reference a retired ID'
      )
      await control('My views')
      assert(!viewRow(title), 'old view in changed connection')
      await close()
      const frame = document.createElement('iframe')
      frame.src = '/?view=control'
      frame.style = 'position:fixed;top:0;left:0;width:375px;height:500px'
      document.body.append(frame)
      try {
        const fresh = await until(
          () =>
            frame.contentDocument?.querySelector('.cp-row[data-selected]') &&
            frame.contentDocument,
          'restore changed connection'
        )
        assert(
          q('.cp-switch button', fresh).textContent.includes('Production'),
          'restored selection'
        )
        await control('My views', fresh)
        const panel = await until(
          () => q('dialog[aria-label="My views"][open]', fresh),
          'restored views'
        )
        assert(
          !panel.textContent.includes(title) &&
            !frame.contentWindow.fixture.calls.length,
          'stale view exposed on reload'
        )
      } finally {
        frame.remove()
      }
      safe()
    }
    const shared = async () => {
      const link = '/?shared_view=1&view=runs&runs_status=ERROR'
      const start = f.calls.length
      history.pushState({}, '', link + '&db_id=main&component_id=release')
      await until(
        () => q('[aria-label="Shared view"] [role=alert]'),
        'unsupported fields'
      )
      assert(!btn('Apply shared filters'), 'invalid import')
      history.pushState({}, '', link)
      await until(() => label('Shared database'), 'shared preview')
      assert(!btn('Apply shared filters'), 'missing DB')
      await fill(label('Shared database'), 'main')
      await fill(label('Shared component type'), 'workflow')
      assert(!btn('Apply shared filters'), 'missing component')
      await fill(label('Shared component'), 'release')
      assert(
        f.calls.length === start && !saved().length,
        'unconfirmed target access'
      )
      width()
      await press('Apply shared filters')
      await until(
        () =>
          params().get('runs_pick') === '1' &&
          params().get('runs_status') === 'ERROR' &&
          q('select[aria-controls=run-history]'),
        'apply shared'
      )
      assert(
        !params().has('session_id') &&
          !saved().length &&
          f.calls[start]?.path === '/config',
        'shared query or import'
      )
      safe()
    }
    if (suite === 'view-restore') {
      assert(row(0) && !f.calls.length, 'restore profile offline')
      await control('My views')
      await until(() => viewRow(title), 'restored saved view')
      assert(
        viewRow(title).textContent.includes('Unpin') && !f.calls.length,
        'restored pinned view'
      )
      safe()
      return
    }
    await add(0, true)
    await add(1)
    await add(2)
    if (suite === 'search-demo') return
    if (suite === 'search-back') return back()
    if (suite === 'search-target') return targets()
    if (suite === 'search-conflict') return conflicts()
    if (suite === 'view-binding') return binding()
    if (suite === 'search-scope') {
      await scope()
      return
    }
    if (suite === 'views') {
      await journey()
      return
    }
    if (suite === 'view-share') {
      await shared()
      return
    }
    if (suite === 'search') {
      await searchTest()
      return
    }
    if (suite === 'search-timeout') {
      await lookups()
      return
    }
    if (suite === 'view-guards') {
      await management()
      return
    }
    if (suite === 'view-dates') {
      await dateViews()
      return
    }
    if (
      ['view-broken', 'view-version', 'view-storage', 'view-disabled'].includes(
        suite
      )
    ) {
      await storage()
      return
    }
    report('RUN ' + suite)
    throw Error('Unknown scenario')
  }
})()
