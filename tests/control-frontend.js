// Read-only scenarios. Every deployment below is handled by the test origin.
;(() => {
  const f = window.fixture
  if (f.profiles[0][3] !== 'P') return
  const { json, page } = f
  // Test-only sinks. Record a violation without keeping the arguments.
  const marker =
    /private-fixture-field|Model A|Model B|release-check|Verification timed out|synthetic-[PUR]-only|query-canary-852/
  function audit(args) {
    for (const value of args) {
      let text
      try {
        text = JSON.stringify(value)
      } catch {
        continue
      }
      if (text && marker.test(text))
        f.violations.push('private data in diagnostic or persistence sink')
    }
  }
  for (const [object, methods] of [
    [console, ['debug', 'log', 'info', 'warn', 'error']],
    [IDBObjectStore.prototype, ['add', 'put']],
    [Storage.prototype, ['setItem']],
    [history, ['pushState', 'replaceState']]
  ]) {
    for (const key of methods) {
      const original = object[key]
      object[key] = function (...args) {
        audit(args)
        return original.apply(this, args)
      }
    }
  }
  // Keep time intervals advancing while fixing the sample at local 10:20.
  const actualNow = Date.now
  const base = actualNow()
  const origin = new Date(base).setHours(10, 20, 0, 0)
  const scenario = new URLSearchParams(location.search).get('suite')
  if (scenario === 'events') Date.now = () => origin + (actualNow() - base)
  const { now, argument, workflow, makeRun } = window.installControlData(
    f,
    scenario
  )
  f.frontendTest = async ({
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
    checkSecrets
  }) => {
    const width = () => {
      for (const el of [document.documentElement, q('main')]) {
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
    const safe = () => {
      checkSecrets()
      assert(
        f.calls.every((c) => c.method === 'GET'),
        'non-read request'
      )
      assert(!document.body.textContent.includes(argument), 'private field')
      for (const data of [
        localStorage,
        sessionStorage,
        location.href,
        history.state
      ]) {
        assert(
          !/private-fixture-field|Model A|Model B|release-check|Verification timed out/.test(
            JSON.stringify(data)
          ),
          'retained data'
        )
      }
    }
    const diff = () => q('[aria-label="Configuration differences"]')
    const switchProd = async () => {
      await select(0)
      await press('Confirm switch', dialog())
      await until(
        () => active().includes('Production') && !dialog(),
        'PROD switch'
      )
      await delay(180)
    }
    const operations = async () => {
      await press('Operations')
      await until(() => q('#attention-heading'), 'attention')
      await fill(q('[aria-label="Needs attention"] .cp-head select'), 'main')
      await until(() => event('Run failed'), 'failed run')
      width()
    }
    const event = (text) =>
      all('.cp-event').find((el) => q('summary', el).textContent.includes(text))
    const goToRun = async () => {
      const failed = event('Run failed')
      await click(q('summary', failed))
      await press('View run', failed)
      await until(() => btn('Compare runs'), '052 detail')
    }
    const baseline = async () => {
      await press('Compare runs')
      const session = await until(
        () => q('[aria-label="Baseline session"]'),
        'session selector'
      )
      await until(
        () => session.querySelector('[value="session-048"]'),
        'agent session'
      )
      await fill(session, 'session-048')
      await until(
        () => q('[aria-label="Baseline run"] [value="048"]'),
        '048 option'
      )
      await fill(q('[aria-label="Baseline run"]'), '048')
      await until(() => q('main').textContent.includes('+22 s'), 'duration')
      const text = q('main').textContent
      for (const part of [
        '+21 s',
        '8,240',
        'check-results',
        'Unavailable',
        'A only',
        'Unpaired'
      ])
        assert(text.includes(part), 'comparison ' + part)
      width()
      safe()
    }
    const snapshots = async () => {
      await press('Configuration Diff')
      await choose(1)
      await press('Capture & keep A')
      await until(() => btn('Clear A'), 'snapshot A')
      await select(0)
      await press('Cancel', dialog())
      assert(btn('Clear A') && active().includes('Staging'), 'cancel switch')
      await switchProd()
      const start = f.calls.length
      await press('Capture B')
      await until(diff, 'snapshot B')
      assert(
        f.calls.slice(start).every((c) => c.id === 'P'),
        'inactive reads'
      )
      const count = f.calls.length
      const component = (key) =>
        all('details', diff()).find((d) =>
          q('summary', d).textContent.includes(key)
        )
      const validator = component('agent/validator')
      await click(q('summary', validator))
      const field = (root, label) =>
        all('tr', root).find((r) => q('th', r).textContent.startsWith(label))
      const result = (root, label) =>
        field(root, label)?.lastElementChild.textContent
      assert(
        result(validator, 'Model ID') === 'Different' &&
          validator.textContent.includes('Model A') &&
          validator.textContent.includes('Model B'),
        'models'
      )
      assert(result(validator, 'Tools') === 'Same', 'tool match')
      assert(
        result(validator, 'Tool version · verify') === 'Unknown',
        'missing version'
      )
      assert(
        result(component('team/review'), 'Members') === 'Same',
        'member order'
      )
      assert(
        result(component('workflow/release'), 'Steps') === 'Different',
        'workflow order'
      )
      assert(component('agent/uat').textContent.includes('A only'), 'one side')
      assert(
        component('agent/review').textContent.includes('Unknown'),
        '403 gap'
      )
      const tool = component('Tool impact · verify')
      await click(q('summary', tool))
      for (const p of [
        'agent/validator',
        'team/review',
        'workflow/release',
        'Fallback'
      ])
        assert(tool.textContent.includes(p), 'impact ' + p)
      assert(!tool.textContent.includes('agent/other'), 'tool collision')
      await fill(q('[aria-label="Difference filter"]'), 'Different')
      await fill(q('[aria-label="Difference filter"]'), '')
      assert(f.calls.length === count, 'local-only diff')
      width()
      safe()
    }
    const snapshotLifecycle = async () => {
      const connections = () => click(q('.cp-tabs button'))
      const open = () => press('Configuration Diff')
      const keep = async () => {
        await press('Capture & keep A')
        await until(() => btn('Clear A'), 'kept snapshot')
      }
      await connections()
      const create = URL.createObjectURL
      const clickAnchor = HTMLAnchorElement.prototype.click
      let backup
      try {
        URL.createObjectURL = (blob) => {
          backup = blob
          return create(blob)
        }
        HTMLAnchorElement.prototype.click = () => {}
        await press('Export')
        await press('Download JSON', dialog())
        await until(() => backup, 'backup')
        assert(
          !/Model A|Model B|private-fixture-field|release-check|validator|revision|snapshots/.test(
            await backup.text()
          ),
          'snapshot in export'
        )
      } finally {
        URL.createObjectURL = create
        HTMLAnchorElement.prototype.click = clickAnchor
      }
      await open()
      assert(diff(), 'results after tab change')
      await press('Clear A')
      assert(!diff() && btn('Clear B'), 'individual clear A')
      await press('Clear B')
      assert(!btn('Clear B'), 'individual clear B')
      let release, signal
      const key = 'P/agents/validator'
      f.overrides.set(
        key,
        (c) =>
          new Promise((resolve) => {
            signal = c.signal
            release = () =>
              resolve(json({ id: 'validator', model: { id: 'old-model' } }))
          })
      )
      await press('Capture & keep A')
      await until(() => release, 'pending capture')
      await press('Cancel capture')
      release()
      assert(signal.aborted && !btn('Clear A'), 'cancel capture')
      release = undefined
      await press('Capture & keep A')
      await until(() => release, 'second capture')
      await choose(1)
      release()
      await delay(120)
      assert(signal.aborted && !btn('Clear A'), 'late result after activation')
      f.overrides.delete(key)
      await keep()
      const start = f.calls.length
      await choose(2)
      await press('Capture B')
      await until(diff, 'same origin identities')
      assert(
        f.calls
          .slice(start)
          .filter((c) => !['/info', '/health'].includes(c.path))
          .every((c) => c.id === 'R'),
        'same URL credential'
      )
      await connections()
      await more(1, 'Replace token')
      await fill(q('[type=password]', dialog()), f.credential('R'))
      await press('Save', dialog())
      await open()
      assert(
        !btn('Clear A') && btn('Clear B'),
        'invalidate A only on credential change'
      )
      await press('Clear B')
      await keep()
      await switchProd()
      await connections()
      await more(2, 'Edit connection')
      await fill(all('input', dialog())[1], 'https://moved.example.org')
      await press('Save', dialog())
      await open()
      assert(!btn('Clear A'), 'invalidate A on URL change')
      await keep()
      await choose(1)
      await connections()
      await more(0, 'Remove connection')
      await press('Remove connection', dialog())
      await open()
      assert(!btn('Clear A'), 'invalidate A on removal')
      await keep()
      f.overrides.set('R/agents/validator', () => json({}, 401))
      await press('Capture B')
      await until(
        () => !btn('Clear A') && !btn('Clear B') && !btn('Capture & keep A'),
        '401 invalidation'
      )
      safe()
    }
    const compare = async () => {
      const session = () => q('[aria-label="Baseline session"]')
      const run = () => q('[aria-label="Baseline run"]')
      const summary = () => q('.cp-compare table')?.textContent || ''
      const change = async (id) => fill(run(), id)
      const pick = async (n) => {
        await fill(session(), 'session-' + n)
        await until(() => run() && !run().disabled, 'candidate ' + n)
      }
      assert(
        q('main').textContent.includes('Verification timeout') &&
          q('main').textContent.includes('PAY-482') &&
          q('main').textContent.includes('agent storage'),
        'public evidence'
      )
      const calls = all('.cp-compare .cp-pair dl')
      assert(
        calls.length === 2 &&
          calls.every((el) => el.textContent.includes('verify')),
        'parent tool calls'
      )
      const evidence = all('.cp-step')
      assert(evidence.length === 2, 'step evidence')
      await click(q('summary', evidence[1]))
      assert(
        evidence[1].innerText.includes('check-results') &&
          evidence[1].innerText.includes('Check timeout'),
        'step output'
      )
      width()
      const l = q('.cp-compare a[href*="run_id=048"]')
      assert(
        l &&
          l.href.includes('session_id=session-048') &&
          l.href.includes('db_id=main'),
        'original run link'
      )
      await press('Next', q('.cp-compare'))
      await until(
        () => q('[aria-label="Baseline session"] [value="session-047"]'),
        'second session page'
      )
      assert(
        !session().value && !run().value,
        'no implicit baseline on page change'
      )
      await press('Previous', q('.cp-compare'))
      await pick('052')
      assert(
        !Array.from(run().options).some((o) => o.value),
        'invalid candidates'
      )
      await pick('048')
      await press('Older runs')
      await until(
        () => q('[aria-label="Baseline run"] [value="earlier"]'),
        'cursor'
      )
      await press('Newer runs')
      await until(
        () => q('[aria-label="Baseline run"] [value="slow"]'),
        'newer runs'
      )
      const key = 'P/sessions/session-048/runs/'
      const respond = (name, details) =>
        f.overrides.set(key + name, () =>
          json(makeRun('048', { run_id: name, ...details }))
        )
      let release, signal
      f.overrides.set(
        key + 'slow',
        (call) =>
          new Promise((resolve) => {
            signal = call.signal
            release = () =>
              resolve(
                json(
                  makeRun('048', { run_id: 'slow', content: 'stale evidence' })
                )
              )
          })
      )
      await change('slow')
      await until(() => release, 'late read')
      respond('zero', { metrics: { duration_ms: 0, total_tokens: 0 } })
      await change('zero')
      await until(() => summary().includes('+38 s'), 'zero duration')
      release()
      await delay(120)
      assert(
        signal.aborted &&
          !q('main').textContent.includes('stale evidence') &&
          summary().includes('+38 s'),
        'stale baseline'
      )
      assert(
        all('tr', q('.cp-compare table')).at(-1).querySelector('td')
          .textContent === '0',
        'zero tokens'
      )
      respond('negative', { metrics: { duration_seconds: 45 } })
      await change('negative')
      await until(() => summary().includes('-7 s'), 'negative duration')
      respond('unknown', { metrics: { duration: 31 } })
      await change('unknown')
      await until(
        () => summary().includes('unit unknown'),
        'ambiguous duration'
      )
      assert(!summary().includes('-7 s'), 'stale delta')
      respond('version', { workflow_version: 'earlier' })
      await change('version')
      await until(
        () =>
          q('main').textContent.includes('+22 s') &&
          !q('main').textContent.includes('+21 s'),
        'incompatible revision'
      )
      respond('denied', { status: { private: argument } })
      await change('denied')
      await until(
        () => q('main').textContent.includes('Unexpected run record.'),
        'malformed status'
      )
      assert(
        summary().includes('38 s') && !summary().includes('+22 s'),
        'invalid A affected B'
      )
      await change('version')
      await until(() => summary().includes('+22 s'), 'recover A')
      f.overrides.set(key + 'denied', () => json({}, 403))
      await change('denied')
      await until(() => q('main').textContent.includes('403'), '403')
      assert(
        summary().includes('38 s') &&
          !summary().includes('+22 s') &&
          !btn('Traces A'),
        'retained B'
      )
      for (const [id, raw] of [
        ['db', { db_id: 'archive' }],
        ['component', { workflow_id: 'different' }],
        ['session', { session_id: 'session-052' }]
      ]) {
        respond(id, raw)
        await change(id)
        await until(
          () => q('main').textContent.includes('could not be verified'),
          'blocked ' + id
        )
      }
      await change('048')
      await until(() => btn('Traces A'), 'ready A')
      assert(
        f.calls
          .filter((c) => c.path.startsWith('/sessions/session-048/runs'))
          .every(
            (c) =>
              c.params.get('db_id') === 'main' &&
              c.params.get('type') === 'workflow'
          ),
        'workflow scope'
      )
      for (const [side, n] of [
        ['A', '048'],
        ['B', '052']
      ]) {
        const before = f.calls.length
        await press('Traces ' + side)
        await until(
          () =>
            q('main').innerText.includes(
              side === 'A' ? 'HTTP 200' : 'Verify trace 2'
            ),
          'trace result ' + side
        )
        const requests = f.calls
          .slice(before)
          .filter((c) => c.path === '/traces')
        assert(
          requests.length &&
            requests.every(
              (c) =>
                c.params.get('db_id') === 'main' &&
                c.params.get('run_id') === n &&
                c.params.get('session_id') === 'session-' + n
            ),
          'trace identity ' + side
        )
        assert(
          !f.calls
            .slice(before)
            .some((c) => c.path.startsWith('/traces/trace-')),
          'trace auto-pick'
        )
        if (side === 'B')
          await until(
            () => q('main').innerText.includes('Verify trace 2'),
            'trace choices'
          )
        else
          assert(!q('main').innerText.includes('Verify trace'), 'empty trace')
        const back = all('a').find((a) =>
          a.textContent.includes('Back to Run Compare')
        )
        assert(back, 'comparison return link')
        if (side === 'A') history.back()
        else await click(back)
        await until(
          () => q('.cp-compare') && summary().includes('+22 s'),
          'return from trace ' + side
        )
      }
      await choose(1)
      await until(() => !q('.cp-compare'), 'cross-connection guard')
      safe()
    }
    const events = async () => {
      const db = () => q('[aria-label="Needs attention"] .cp-head select')
      const order = () => q('[aria-label="Event order"]')
      const filter = () => q('[aria-label="Event type"]')
      const list = () => all('.cp-event > summary').map((s) => s.textContent)
      const sample = f.calls.find((c) => c.path === '/sessions')
      assert(
        sample &&
          Object.entries({
            page: '1',
            limit: '5',
            db_id: 'main',
            sort_by: 'updated_at',
            sort_order: 'desc'
          }).every(([key, v]) => sample.params.get(key) === v),
        'sample request'
      )
      const previews = f.calls.filter(
        (c) => c.path.endsWith('/run-previews') && !c.signal.aborted
      )
      assert(
        previews.length === 5 &&
          previews.every(
            (c) =>
              c.params.get('type') === 'workflow' &&
              c.params.get('db_id') === 'main' &&
              !c.path.includes('047')
          ),
        'sample coverage ' + previews.length
      )
      assert(
        list()[0].includes('Run failed') &&
          event('Run paused') &&
          list().filter((v) => v.includes('Pending approval')).length === 3,
        'event priorities'
      )
      assert(
        !list().some((v) => /child|old-parent|047/.test(v)),
        'parent scope'
      )
      assert(
        !f.calls.some(
          (c) => c.path.endsWith('/runs') || c.path.endsWith('/jobs')
        ),
        'on demand'
      )
      await fill(order(), 'wait')
      assert(
        list()[0].includes('12 min') && list()[1].includes('8 min'),
        'wait order'
      )
      assert(
        list().filter((v) => v.includes('Unknown wait')).length === 2,
        'unknown and future timestamps'
      )
      await fill(filter(), 'Run paused')
      assert(list().length === 1 && list()[0].includes('051'), 'paused filter')
      await fill(filter(), '')
      const start = f.calls.length
      await fill(db(), 'archive')
      await until(() => !event('Run failed') && !event('Run paused'), 'archive')
      await fill(db(), 'main')
      await until(() => event('Run failed'), 'return to main')
      assert(
        f.calls.slice(start).every((c) => c.path.startsWith('/sessions')),
        'management refresh on DB change'
      )
      const previewKey = 'P/sessions/session-052/run-previews'
      f.overrides.set(previewKey, () =>
        json([
          makeRun('052'),
          { workflow_id: 'release', created_at: now + 1, status: 'COMPLETED' }
        ])
      )
      await click(q('[aria-label="Recheck Recent runs"]'))
      await until(() => event('Source unavailable'), 'invalid preview')
      assert(
        !event('Run failed') && event('Run paused') && event('session-052'),
        'invalid preview promoted an old failure'
      )
      f.overrides.delete(previewKey)
      await click(q('[aria-label="Recheck Recent runs"]'))
      await until(() => event('Run failed'), 'recovered preview')
      await press('View jobs')
      assert(q('main').innerText.includes('Verification'), 'queue jobs')
      f.overrides.set('P/queue/jobs', () => new Response(argument))
      await click(q('[aria-label="Recheck Queue jobs"]'))
      await until(() => btn('Retry jobs'), 'invalid JSON')
      await click(q('summary', event('Source unavailable')))
      assert(!document.body.textContent.includes(argument), 'error leaked body')
      f.overrides.set('P/queue/jobs', () =>
        json(page([{ job_type: 'Missing identity' }]))
      )
      await press('Retry jobs')
      assert(
        btn('Retry jobs') && !q('main').innerText.includes('No visible jobs'),
        'malformed queue record shown as empty'
      )
      f.overrides.delete('P/queue/jobs')
      await press('Retry jobs')
      await until(() => !event('Source unavailable'), 'recovered jobs')
      const historyKey = 'P/schedules/daily/runs'
      f.overrides.set(historyKey, () => json({}, 503))
      await press('Run history')
      await until(() => event('Source unavailable'), 'history error')
      assert(!event('Schedule failed'), 'unreadable history')
      f.overrides.delete(historyKey)
      const retry = f.calls.length
      await press('Retry schedule history')
      await until(() => event('Schedule failed'), 'failed history')
      assert(
        f.calls.length === retry + 1 &&
          f.calls[retry].path === '/schedules/daily/runs',
        'isolated retry'
      )
      f.overrides.set('P/schedules', () => json({}, 503))
      await click(q('[aria-label="Refresh schedules"]'))
      await until(() => btn('Retry schedules'), 'failed schedules')
      f.overrides.delete('P/schedules')
      const recheck = f.calls.length
      await press('Retry schedules')
      await until(() => btn('Run history'), 'recovered schedules')
      assert(
        f.calls.length === recheck + 1 &&
          f.calls[recheck].path === '/schedules' &&
          !event('Schedule failed') &&
          btn('Run history').getAttribute('aria-expanded') === 'false',
        're-read history without confirming its schedule'
      )
      await press('Run history')
      await until(() => event('Schedule failed'), 'reopened history')
      for (const [counts, expected] of [
        [{ queued: 0 }, '0 queued'],
        [{}, '— queued']
      ]) {
        f.overrides.set('P/queue/stats', () => json({ counts }))
        await click(q('[aria-label="Refresh queue"]'))
        assert(
          q('main').innerText.includes(expected) && !event('Queued jobs'),
          'queue zero / unknown'
        )
      }
      f.overrides.delete('P/queue/stats')
      assert(
        f.calls
          .filter((c) => !c.path.startsWith('/sessions'))
          .every((c) => !c.params.has('db_id')),
        'deployment scope'
      )
      await fill(filter(), 'Pending approval')
      const panel = q('[aria-label="Refresh approvals"]').closest('section')
      f.overrides.set('P/approvals', () =>
        json(page([{ id: 'wrong-page', status: 'pending' }]))
      )
      await press('Next', panel)
      await until(() => btn('Retry approvals'), 'wrong approval page')
      assert(!event('wrong-page'), 'trusted wrong approval page')
      f.overrides.delete('P/approvals')
      await press('Retry approvals')
      const item = await until(() => event('Second page'), 'page 2')
      await click(q('summary', item))
      const runDB = q('[aria-label="Run database"]', item)
      assert(runDB && !btn('View run', item), 'choose DB first')
      await fill(runDB, 'archive')
      await press('View run', item)
      assert(q('[role=alert]', item), 'conflicting component')
      await fill(runDB, 'main')
      const key = 'P/sessions/session-052/runs/052'
      f.overrides.set(key, () => json(makeRun('052', { session_id: 'wrong' })))
      await press('View run', item)
      assert(q('[role=alert]', item), 'conflicting session')
      f.overrides.delete(key)
      const top = (q('main').scrollTop = 120)
      await press('View run', item)
      await click(
        await until(
          () =>
            all('button').find((b) =>
              b.textContent.includes('View traces for')
            ),
          'trace link'
        )
      )
      await until(
        () => q('main').innerText.includes('Verify trace 2'),
        'two traces'
      )
      const link = all('a').find((a) =>
        a.textContent.includes('Back to Operations')
      )
      await click(link)
      await until(
        () =>
          event('Second page')?.contains(document.activeElement) &&
          document.activeElement.textContent.includes('View run'),
        'restored focus'
      )
      assert(
        db().value === 'main' &&
          order().value === 'wait' &&
          filter().value === 'Pending approval',
        'restored filters'
      )
      assert(
        Math.abs(q('main').scrollTop - top) < 3,
        'restored scroll ' + q('main').scrollTop
      )
      await choose(1)
      assert(
        !event('Second page') &&
          !filter().value &&
          order().value === 'severity',
        'switch reset'
      )
      // A successful recheck can change databases without changing credentials.
      await click(q('.cp-tabs button'))
      let releaseConfig, releaseSample
      f.overrides.set(
        'U/config',
        () =>
          new Promise((resolve) => {
            releaseConfig = () =>
              resolve(
                json({
                  agents: [],
                  teams: [],
                  workflows: [workflow],
                  session: { dbs: [{ db_id: 'archive' }] }
                })
              )
          })
      )
      await more(1, 'Test connection')
      await until(() => releaseConfig, 'pending config recheck')
      f.overrides.set('U/sessions', (call) =>
        call.params.get('db_id') === 'main'
          ? new Promise((resolve) => {
              releaseSample = () => resolve(f.frontendResponse(call))
            })
          : f.frontendResponse(call)
      )
      await press('Operations')
      await until(() => db(), 'operations while rechecking')
      await fill(db(), 'main')
      await until(() => releaseSample, 'old DB sample pending')
      const pending = f.calls.findLast(
        (c) => c.id === 'U' && c.path === '/sessions'
      )
      const changed = f.calls.length
      releaseConfig()
      await until(
        () =>
          pending.signal.aborted &&
          db()?.value === 'archive' &&
          f.calls
            .slice(changed)
            .some(
              (c) =>
                c.path === '/sessions' && c.params.get('db_id') === 'archive'
            ),
        'changed session databases'
      )
      releaseSample()
      await delay(100)
      assert(
        !event('Run failed') &&
          !f.calls.slice(changed).some((c) => c.params.get('db_id') === 'main'),
        'stale DB sample'
      )
      f.overrides.delete('U/config')
      f.overrides.delete('U/sessions')
      safe()
    }
    await add(0, true)
    await add(1)
    await add(2)
    if (suite === 'snapshot-auth') {
      await snapshots()
      await click(q('.cp-tabs button'))
      f.overrides.set('U/config', () => json({}, 401))
      await more(1, 'Test connection')
      await until(
        () => !row(1).innerText.includes('In memory'),
        'inactive token invalidated'
      )
      await press('Configuration Diff')
      assert(
        !btn('Clear A') && btn('Clear B') && !diff(),
        'inactive snapshot survives rejection'
      )
      assert(active().includes('Production'), 'lost active connection')
      await press('Capture & keep A')
      await until(() => btn('Clear A'), 'new production snapshot')
      await click(q('.cp-tabs button'))
      f.overrides.set('P/config', () => json({}, 401))
      await more(0, 'Edit connection')
      await press('Test connection', dialog())
      await until(() => !q('[data-connected=true]'), 'rejected inherited token')
      if (dialog()) await press('Cancel', dialog())
      await press('Configuration Diff')
      assert(!btn('Clear A') && !btn('Clear B'), 'editor left invalid snapshot')
      safe()
      return
    }
    if (suite === 'snapshots') {
      await snapshots()
      await snapshotLifecycle()
      return
    }
    await operations()
    if (suite === 'demo') return
    if (suite === 'events') {
      await events()
      return
    }
    await goToRun()
    await baseline()
    if (suite === 'timeout') {
      const key = 'P/sessions/session-048/runs/048'
      f.overrides.set(
        key,
        ({ signal }) =>
          new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), {
              once: true
            })
          })
      )
      const session = q('[aria-label="Baseline session"]')
      await fill(session, '')
      await fill(session, 'session-048')
      await until(
        () => q('[aria-label="Baseline run"] [value="048"]'),
        'timeout option'
      )
      await fill(q('[aria-label="Baseline run"]'), '048')
      const start = Date.now()
      while (!q('main').textContent.includes('timed out after 15 seconds')) {
        if (Date.now() - start > 18000) throw Error('run timeout')
        await delay(100)
      }
      const result = q('.cp-compare table').textContent
      assert(
        Date.now() - start > 14500 &&
          result.includes('38 s') &&
          !result.includes('+22 s'),
        'B after timeout'
      )
      f.overrides.delete(key)
      const count = f.calls.length
      await press('Retry run A')
      await until(
        () => q('.cp-compare table').textContent.includes('+22 s'),
        'retry A'
      )
      assert(
        f.calls.length === count + 1 &&
          f.calls[count].path === '/sessions/session-048/runs/048',
        'A only retry'
      )
      safe()
      return
    }
    if (suite === 'compare') {
      await compare()
      return
    }
    await press('Exit comparison')
    await until(
      () =>
        btn('Compare runs') &&
        q('#selected-run-details')?.textContent.includes('052'),
      'exit to 052'
    )
    await view('Control Plane')
    await snapshots()
  }
})()
