;(() => {
  const suite = new URLSearchParams(location.search).get('suite')
  if (!suite) return
  const f = window.fixture
  const q = (selector, root = document) => root.querySelector(selector)
  const all = (selector, root = document) =>
    Array.from(root.querySelectorAll(selector))
  const output = document.createElement('output')
  output.style =
    'position:fixed;bottom:0;right:0;z-index:9999;padding:6px;background:#112539;color:white;font:14px monospace'
  const report = (text) => {
    document.title = text
    output.textContent = text
    if (!output.isConnected) document.body.append(output)
  }
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const assert = (ok, message) => {
    if (!ok) throw Error(message)
  }
  const until = async (match, label = 'timeout') => {
    const start = Date.now()
    while (!match()) {
      if (Date.now() - start > 7000) throw Error(label)
      await delay(40)
    }
    return match()
  }
  const dialog = () => all('dialog[open]').at(-1)
  const btn = (label, root = document) =>
    all('button', root).find(
      (b) =>
        !b.disabled &&
        b.textContent.trim() === label &&
        b.getClientRects().length
    )
  const click = async (el) => {
    assert(el, 'missing control')
    el.click()
    await delay(55)
  }
  const press = async (label, root = document) =>
    click(await until(() => btn(label, root), 'missing ' + label))
  const fill = async (el, value) => {
    assert(el, 'missing field')
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(el),
      'value'
    ).set.call(el, value)
    el.dispatchEvent(
      new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })
    )
    await delay(30)
  }
  const rows = () => all('.cp-row[data-selected]')
  const row = (n) => rows()[n]
  const view = async (label) => {
    if (q('aside[data-compact-strip="true"]'))
      await click(q('[aria-label="Expand sidebar"]'))
    await press(label, q('aside'))
    await delay(260)
  }
  const active = () => q('.cp-switch button').textContent
  const select = async (n) => {
    await click(q('.cp-switch button'))
    await click(all('button[aria-current]', dialog())[n])
  }
  const choose = async (n) => {
    await select(n)
    await until(
      () => !dialog() && active().includes(f.profiles[n][0]),
      'switch ' + n
    )
    await delay(140)
  }
  const editor = async (n, token = true) => {
    // Switching can briefly unmount the workspace while the route is reset.
    await click(await until(() => {
      const main = q('main')
      return main && btn('Add AgentOS', main)
    }, 'Add AgentOS'))
    await until(() => dialog()?.querySelector('input'), 'editor')
    const [name, url, secret] = all('input', dialog())
    const [label, env, target, id] = f.profiles[n]
    await fill(name, label)
    await fill(q('select', dialog()), env)
    await fill(url, target + '/')
    if (id && token) await fill(secret, f.credential(id))
  }
  const add = async (n, activate = false, test = false) => {
    await editor(n)
    if (test) await press('Test connection', dialog())
    await press(activate ? 'Save & switch' : 'Save', dialog())
    if (activate && f.profiles[n][1] === 'PROD')
      await press('Confirm switch', dialog())
    await until(() => !dialog(), 'save ' + n)
  }
  const more = async (n, label) => {
    await click(q('[aria-haspopup]', row(n)))
    await press(label, dialog())
  }
  const checkSecrets = () => {
    const material = [
      JSON.stringify(localStorage),
      JSON.stringify(sessionStorage),
      location.href,
      JSON.stringify(history.state),
      document.body.innerText
    ]
    assert(
      !material.some((value) => value.includes('synthetic-')),
      'secret exposure'
    )
    assert(!f.violations.length, 'request guard ' + f.violations.join(','))
  }
  const main = async () => {
    await until(
      () => (q('.cp-page') || suite === 'feedly') && q('aside'),
      'hydrate'
    )
    report('RUN ' + suite)
    if (suite === 'reload') {
      await until(() => rows().length, 'restored rows')
    }
    if (f.frontendResponse) {
      const runSuite = f.viewSuite ? f.searchViewsTest : f.frontendTest
      await runSuite({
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
        report,
        checkSecrets
      })
      if (suite === 'demo' || suite === 'search-demo') output.remove()
    } else if (suite === 'feedly' || suite === 'hydration-control') {
      await delay(500)
      const feedly = suite === 'feedly'
      assert(
        document.body.getAttribute(
          feedly ? 'data-feedly-mini' : 'data-unexpected'
        ) === 'yes',
        'body mutation missing'
      )
      assert(!!f.hydrationMismatch === !feedly, 'unexpected hydration result')
    } else if (suite === 'migration') {
      assert(
        row(0)?.textContent.includes('localhost:7777') &&
          !active().includes('localhost') &&
          !f.calls.length,
        'migration'
      )
    } else if (suite === 'broken' || suite === 'disabled') {
      assert(q('[role=alert]') && !rows().length, 'storage warning')
      await add(0)
      assert(rows().length === 1 && !f.calls.length, 'offline save')
      return
    } else if (suite === 'reload') {
      assert(
        rows().length &&
          !q('main').innerText.includes('In memory') &&
          !f.calls.length &&
          !q('[data-connected=true]'),
        'fresh credentials'
      )
    } else if (suite === 'preview') {
      for (const n of [0, 1, 2, 3, 4])
        await add(n, n === 0, [1, 2, 4].includes(n))
      await click(q('.cp-name', row(0)))
      checkSecrets()
      output.remove()
      return
    } else if (suite === 'files') {
      // Keep downloads inside this test. Exercise the real Blob, File and Web Crypto APIs.
      const password = 'synthetic-backup-passphrase'
      const exportFile = async (encrypt) => {
        let result
        const create = URL.createObjectURL
        const clickLink = HTMLAnchorElement.prototype.click
        try {
          URL.createObjectURL = (blob) => {
            result = blob
            return create(blob)
          }
          HTMLAnchorElement.prototype.click = function () {
            assert(
              this.download.endsWith('.json') && this.href.startsWith('blob:'),
              'download destination'
            )
          }
          await press('Export')
          if (encrypt) {
            await click(q('[type=checkbox]', dialog()))
            const [first, second] = all('[type=password]', dialog())
            await fill(first, password)
            await fill(second, 'wrong')
            await press('Download backup', dialog())
            await until(
              () => q('[role=alert]', dialog()),
              'confirmation mismatch'
            )
            assert(!result, 'early download')
            await fill(first, 'tiny')
            await fill(second, 'tiny')
            await press('Download backup', dialog())
            await until(
              () =>
                q('[role=alert]', dialog())?.innerText.includes(
                  '12 characters'
                ),
              'short password'
            )
            assert(!result, 'weak password')
            await fill(first, password)
            await fill(second, password)
          }
          await press(encrypt ? 'Download backup' : 'Download JSON', dialog())
          await until(() => result && !dialog(), 'download')
          const json = await result.text()
          assert(!json.includes('synthetic-'), 'plain credential')
          return JSON.parse(json)
        } finally {
          URL.createObjectURL = create
          HTMLAnchorElement.prototype.click = clickLink
        }
      }
      const upload = async (payload) => {
        const transfer = new DataTransfer()
        transfer.items.add(
          new File(
            [typeof payload === 'string' ? payload : JSON.stringify(payload)],
            'backup.json',
            { type: 'application/json' }
          )
        )
        const input = q('[type=file]', dialog())
        input.files = transfer.files
        input.dispatchEvent(new Event('change', { bubbles: true }))
        await delay(45)
        await until(() => !input.disabled, 'read file')
      }
      const unlock = async (value) => {
        await fill(q('[type=password]', dialog()), value)
        await press('Unlock', dialog())
        await until(() => q('[role=alert],.cp-import-list', dialog()), 'unlock')
      }
      const preview = () => q('.cp-import-list', dialog())?.innerText || ''
      const confirm = async () => {
        await press('Import', dialog())
        await until(() => !dialog(), 'commit')
      }
      const cancel = async () => press('Cancel', dialog())
      const reject = async () => {
        await until(() => q('[role=alert]', dialog()), 'file rejected')
        assert(
          !btn('Import', dialog()) && !preview(),
          'invalid file applicable'
        )
      }
      const erase = async (n) => {
        await more(n, 'Remove connection')
        await press('Remove connection', dialog())
      }
      await add(0, true)
      await add(1)
      await add(5)
      const before = f.calls.length
      const plain = await exportFile(false)
      assert(
        plain.connections.length === 3 &&
          plain.connections.every(
            (r) =>
              Object.keys(r).sort().join(',') === 'baseUrl,environment,id,name'
          ),
        'profile allowlist'
      )
      const backup = await exportFile(true)
      assert(
        !JSON.stringify(backup).includes('localhost') && !backup.connections,
        'encrypted metadata'
      )
      const second = await exportFile(true)
      assert(
        backup.iv !== second.iv &&
          backup.salt !== second.salt &&
          backup.ciphertext !== second.ciphertext,
        'fresh randomness'
      )
      await press('Import')
      const entry = plain.connections[0]
      for (const bad of [
        'broken',
        'x'.repeat(1048577),
        { ...plain, version: 2 },
        { ...plain, connections: [entry, entry] },
        { ...plain, connections: Array(501).fill(entry) },
        { ...plain, connections: [{ ...entry, token: 'synthetic-plain' }] },
        { ...plain, connections: [{ ...entry, environment: 'PROD' }] },
        {
          ...plain,
          connections: [
            entry,
            { ...entry, id: 'another', baseUrl: 'https://example.org?query' }
          ]
        }
      ]) {
        await upload(bad)
        await reject()
      }
      await upload({
        ...backup,
        ciphertext:
          (backup.ciphertext.startsWith('A') ? 'B' : 'A') +
          backup.ciphertext.slice(1)
      })
      await unlock(password)
      await reject()
      await upload(backup)
      await unlock(password + '!')
      await reject()
      await unlock(password)
      assert(
        preview().includes('Skip existing') && !btn('Import', dialog()),
        'repeat import'
      )
      await cancel()
      await erase(1)
      await more(1, 'Clear token')
      await press('Clear token', dialog())
      await press('Import')
      await upload(backup)
      await unlock(password)
      assert(
        ['Skip existing', 'Restore token', 'Add'].every((s) =>
          preview().includes(s)
        ),
        'merge summary'
      )
      await cancel()
      assert(
        rows().length === 2 && !row(1).innerText.includes('In memory'),
        'cancel changed list'
      )
      await press('Import')
      await upload(backup)
      await unlock(password)
      await confirm()
      assert(
        active().includes('Factory Local') &&
          row(0).innerText.includes('Connected') &&
          rows().length === 3,
        'active preserved'
      )
      await press('Import')
      await upload({
        ...plain,
        connections: [{ ...entry, baseUrl: 'https://different.example.org' }]
      })
      assert(
        preview().includes('Skip conflict') && !btn('Import', dialog()),
        'conflicting identity'
      )
      await cancel()
      await press('Clear all tokens')
      await press('Clear all tokens', dialog())
      for (const n of [2, 1, 0]) await erase(n)
      await press('Import')
      await upload(plain)
      await confirm()
      assert(
        rows().length === 3 &&
          !active().includes('Factory') &&
          !q('main').innerText.includes('In memory'),
        'plain import'
      )
      await press('Import')
      await upload(backup)
      await unlock(password)
      assert(all('.cp-import-list li', dialog()).length === 3, 'decrypted list')
      checkSecrets()
      await confirm()
      assert(
        rows().every(
          (el) =>
            el.innerText.includes('In memory') &&
            el.innerText.includes('Not tested')
        ),
        'restore tokens'
      )
      assert(f.calls.length === before, 'file operation reached AgentOS')
      for (const n of [0, 2, 1]) {
        await press('Switch', row(n))
        await until(
          () => active().includes(q('strong', row(n)).innerText),
          'verify restored'
        )
      }
      assert(
        f.calls
          .filter((c) => c.path === '/config')
          .map((c) => c.id)
          .join('') === 'AACB',
        'restored auth'
      )
    } else if (suite === 'main') {
      assert(!rows().length, 'empty')
      await add(0, true)
      await add(1)
      await add(5)
      assert(
        active().includes('Factory Local') && f.calls.length === 3,
        'save must not activate'
      )
      f.overrides.set('B/info', () => new Promise(() => {}))
      await select(1)
      await press('Cancel', dialog())
      assert(active().includes('Local'), 'cancel after config')
      f.overrides.clear()
      await choose(1)
      await choose(0)
      await select(2)
      await until(() => active().includes('Reviewer'), 'same host')
      assert(
        f.calls
          .filter((c) => c.path === '/config')
          .map((c) => c.id)
          .join('') === 'ABBAC',
        'profile auth'
      )
      await click(q('.cp-name', row(0)))
      assert(active().includes('Reviewer'), 'selection changed identity')
      await fill(q('[type=search]'), 'no match')
      assert(!rows().length, 'search')
      await press('Clear filters')
      await fill(q('.cp-filters select'), 'LOCAL')
      assert(rows().length === 1, 'environment')
      await press('Clear filters')
      await more(1, 'Edit connection')
      const [name, url, secret] = all('input', dialog())
      assert(!secret.value, 'prefilled')
      await fill(name, 'Discarded')
      await fill(url, f.profiles[2][2])
      await press('Test connection', dialog())
      assert(dialog().innerText.includes('Skipped'), 'token must detach')
      await press('Cancel', dialog())
      assert(row(1).innerText.includes('Development'), 'cancel')
      await more(1, 'Edit connection')
      await fill(q('input', dialog()), 'Renamed')
      await press('Save', dialog())
      assert(
        row(1).innerText.includes('Renamed') &&
          row(1).innerText.includes('In memory'),
        'rename'
      )
      await more(1, 'Edit connection')
      await fill(all('input', dialog())[1], f.profiles[2][2])
      await press('Save', dialog())
      assert(!row(1).innerText.includes('In memory'), 'change URL')
      await more(0, 'Clear token')
      await press('Clear token', dialog())
      assert(
        row(2).innerText.includes('In memory') &&
          !row(0).innerText.includes('In memory'),
        'clear one'
      )
      await more(2, 'Remove connection')
      await press('Remove connection', dialog())
      assert(active().includes('Select AgentOS'), 'remove active')
      await add(5, true)
      await press('Clear all tokens')
      await press('Clear all tokens', dialog())
      assert(
        rows().length === 3 && !q('main').innerText.includes('In memory'),
        'clear all'
      )
      const data = JSON.parse(localStorage.getItem('endpoint-storage'))
      assert(
        Object.keys(data).sort().join() === 'activeId,connections,version' &&
          data.connections.every(
            (c) =>
              Object.keys(c).sort().join() === 'baseUrl,environment,id,name'
          ),
        'allowlist'
      )
    } else if (suite === 'errors') {
      await editor(0, false)
      const [, url, secret] = all('input', dialog())
      for (const value of [
        'file:///tmp/os',
        'http://example.org',
        'https://a:b@example.org',
        'https://example.org?',
        'https://example.org/#x'
      ]) {
        await fill(url, value)
        await press('Test connection', dialog())
        assert(q('[role=alert]', dialog()) && !f.calls.length, 'invalid URL')
      }
      await fill(url, f.profiles[0][2])
      await fill(q('select', dialog()), 'PROD')
      await press('Test connection', dialog())
      assert(!f.calls.length, 'PROD HTTP')
      await fill(q('select', dialog()), 'LOCAL')
      await press('Test connection', dialog())
      assert(
        f.calls.length === 2 && dialog().innerText.includes('Skipped'),
        'no auth'
      )
      await fill(secret, f.credential('A'))
      f.overrides.set('A/info', () => f.json({}))
      f.overrides.set('A/config', () => f.json({}))
      await press('Test connection', dialog())
      assert(
        dialog().innerText.includes('Unknown version') &&
          dialog().innerText.includes('Invalid response'),
        'invalid body'
      )
      for (const [code, label] of [
        [401, 'Token rejected'],
        [403, 'Restricted'],
        [404, 'Not found'],
        [503, 'Temporarily unavailable']
      ]) {
        f.overrides.set('A/config', () => f.json({}, code))
        const count = f.calls.length
        await click(q('[aria-label="Retry Configuration"]', dialog()))
        if (code === 401) {
          await press('Save', dialog())
          assert(
            dialog() && rows().length === 0,
            'rejected draft must not be saved'
          )
        }
        assert(
          dialog().innerText.includes(label) && f.calls.length === count + 1,
          'single retry ' + code
        )
      }
      f.overrides.set('A/config', () =>
        f.json({ agents: [], teams: [], workflows: [] })
      )
      await click(q('[aria-label="Retry Configuration"]', dialog()))
      assert(dialog().innerText.includes('200 Readable'), 'empty components')
      const beforeRedirect = f.calls.length
      f.overrides.set('A/config', () =>
        Response.redirect('https://other.example.org', 302)
      )
      await click(q('[aria-label="Retry Configuration"]', dialog()))
      assert(
        dialog().innerText.includes('302') &&
          f.calls.length === beforeRedirect + 1,
        'redirect must not be followed'
      )
      f.overrides.set('A/config', () => {
        throw new TypeError('Failed to fetch')
      })
      await click(q('[aria-label="Retry Configuration"]', dialog()))
      assert(dialog().innerText.includes('Unreachable'), 'network')
      f.overrides.set(
        'A/config',
        () => new Response(new ReadableStream({ start() {} }))
      )
      await click(q('[aria-label="Retry Configuration"]', dialog()))
      await click(q('[aria-label="Cancel Configuration"]', dialog()))
      assert(dialog().innerText.includes('Cancelled'), 'cancel')
      await click(q('[aria-label="Retry Configuration"]', dialog()))
      await delay(15200)
      assert(dialog().innerText.includes('Timed out'), 'body timeout')
      await press('Cancel', dialog())
    } else if (suite === 'guards') {
      await add(0, true)
      await add(1)
      await editor(3)
      await fill(q('input[type=password]', dialog()), f.credential('P'))
      await press('Save & switch', dialog())
      await press('Cancel', dialog())
      await press('Cancel', dialog())
      assert(rows().length === 2 && f.calls.length === 3, 'prod cancelled')
      for (const status of [403, 401]) {
        f.overrides.set('B/config', () => f.json({}, status))
        await select(1)
        await press('Close', dialog())
        assert(
          active().includes('Local') &&
            row(1).innerText.includes('In memory') === (status === 403),
          'failed switch ' + status
        )
      }
      f.overrides.clear()
      await more(1, 'Add token')
      await fill(q('input[type=password]', dialog()), f.credential('B'))
      await press('Save', dialog())
      let release
      f.overrides.set(
        'B/config',
        () =>
          new Promise((resolve) => {
            release = () => resolve(f.json({}, 401))
          })
      )
      await more(1, 'Test connection')
      await more(1, 'Replace token')
      await fill(q('input[type=password]', dialog()), f.credential('B'))
      await press('Save', dialog())
      release()
      await delay(90)
      assert(row(1).innerText.includes('In memory'), 'late 401')
      await more(1, 'Test connection')
      await more(1, 'Clear token')
      await press('Clear token', dialog())
      release()
      await delay(90)
      assert(!row(1).innerText.includes('Token rejected'), 'late after clear')
      await more(1, 'Add token')
      await fill(q('input[type=password]', dialog()), f.credential('B'))
      await press('Save', dialog())
      await more(1, 'Test connection')
      await more(1, 'Remove connection')
      await press('Remove connection', dialog())
      release()
      await delay(90)
      assert(rows().length === 1, 'late after removal')
      f.overrides.set('A/approvals', () => f.json({}, 401))
      await press('Operations')
      await until(
        () => q('main')?.innerText.includes('Token rejected'),
        'active 401'
      )
      assert(!q('[data-connected=true]'), 'active 401 disconnected')
      await click(q('.cp-tabs button'))
      assert(!row(0).innerText.includes('In memory'), 'active token cleared')
    } else if (suite === 'ops') {
      await add(0, true)
      await add(1)
      let release
      f.overrides.set(
        'A/approvals',
        () =>
          new Promise((resolve) => {
            release = () =>
              resolve(
                f.json(f.page([{ id: 'obsolete', source_name: 'Late reply' }]))
              )
          })
      )
      await press('Operations')
      await until(() => release)
      await choose(1)
      release()
      await until(
        () => q('main').innerText.includes('Software Delivery · B'),
        'deployment B'
      )
      assert(
        !q('main').innerText.includes('Late reply') &&
          !f.calls.some(
            (c) => c.path === '/queue/jobs' || c.path.endsWith('/runs')
          ),
        'no background reads'
      )
      await press('View jobs')
      await press('Run history')
      assert(
        q('main').innerText.includes('job-B') &&
          !q('main').innerText.includes('hidden-field'),
        'safe jobs'
      )
      assert(q('main').innerText.includes('0 queued'), 'zero jobs')
      assert(
        f.calls.every(
          (c) =>
            !c.params.has('db_id') &&
            c.method === 'GET' &&
            (c.path !== '/approvals' || c.params.get('status') === 'pending')
        ),
        'deployment scope'
      )
      f.overrides.set('B/schedules/daily/runs', () => f.json(f.page([])))
      await press('Run history')
      await press('Run history')
      assert(
        q('main').innerText.includes('No visible history'),
        'empty history'
      )
      f.overrides.set('B/schedules', () => f.json(f.page([])))
      await click(q('[aria-label="Refresh schedules"]'))
      assert(
        q('main').innerText.includes('No visible schedules'),
        'empty schedules'
      )
      f.overrides.set('B/queue/stats', () => f.json({}, 503))
      await click(q('[aria-label="Refresh queue"]'))
      assert(
        q('main').innerText.includes('503') &&
          q('main').innerText.includes('Software Delivery'),
        'source failure'
      )
      f.overrides.set('B/queue/stats', () => f.json({ counts: {} }))
      await press('Retry queue')
      assert(q('main').innerText.includes('— queued'), 'missing count')
      f.overrides.set('B/approvals', () => f.json(f.page([])))
      await click(q('[aria-label="Refresh approvals"]'))
      assert(q('main').innerText.includes('No visible pending'), 'zero')
      f.overrides.clear()
      await choose(0)
      await until(() => q('[aria-label="Run database"]'))
      const path = 'A/sessions/shared-session/runs/shared-run'
      f.overrides.set(path, () =>
        f.json({
          session_id: 'different',
          run_id: 'shared-run',
          workflow_id: 'release'
        })
      )
      await fill(q('[aria-label="Run database"]'), 'audit')
      await press('View run')
      assert(
        q('main').innerText.includes('could not be verified'),
        'session guard'
      )
      f.overrides.delete(path)
      await fill(q('[aria-label="Run database"]'), 'main')
      await press('View run')
      await until(() => location.search.includes('view=runs'), 'Run link')
      assert(
        location.search.includes('db_id=main') &&
          location.search.includes('session_type=workflow'),
        'Run identity'
      )
      await click(
        await until(
          () =>
            all('button').find((b) =>
              b.textContent.includes('View traces for')
            ),
          'Trace link'
        )
      )
      await until(
        () => f.calls.some((c) => c.path === '/traces'),
        'trace query'
      )
      await delay(300)
      assert(
        f.calls
          .filter((c) => c.path === '/traces')
          .every(
            (c) =>
              c.params.get('run_id') === 'shared-run' &&
              c.params.get('session_id') === 'shared-session'
          ),
        'Trace filters'
      )
      f.traces = 2
      await until(
        () =>
          q('main').innerText.includes('Run') &&
          q('main').innerText.includes('HTTP 200'),
        'no trace'
      )
      await press('Refresh', q('main'))
      await until(
        () => q('main').innerText.includes('Review 1'),
        'multiple traces'
      )
      await choose(1)
      const count = f.calls.length
      history.back()
      await until(
        () => q('main')?.innerText.includes('Choose where to continue'),
        'cross-scope history'
      )
      await delay(300)
      assert(
        !location.search.includes('shared-run') && f.calls.length === count,
        'unexpected reads after Back ' +
          f.calls
            .slice(count)
            .map((c) => c.path)
            .join(',')
      )
      history.forward()
      await until(
        () => q('main')?.innerText.includes('Observability'),
        'forward'
      )
    } else if (suite === 'search-stream') {
      // Set up an in-page mock SSE stream independently of the read-only search suites.
      await add(0, true)
      await view('Chat')
      const message = await until(
        () => q('textarea:not(:disabled)'),
        'chat input'
      )
      const cancelNavigation = async () => {
        const start = f.calls.length
        await click(q('button[aria-label="Search"]'))
        await fill(q('input[aria-label="Search by name or ID"]'), 'Runs')
        await click(q('[role="option"]', dialog()))
        await until(
          () => q('dialog[aria-label="Leave this workspace?"]'),
          'leave protection'
        )
        await press('Cancel', dialog())
        assert(
          f.calls.length === start && location.search.includes('view=chat'),
          'search navigation cancelled'
        )
      }
      await fill(message, 'Unsent review')
      await delay(250)
      await cancelNavigation()
      assert(message.value === 'Unsent review', 'draft retained')
      await press('Send')
      await until(() => f.streams.length === 1, 'fixture Chat stream')
      await delay(250)
      await cancelNavigation()
      assert(!f.streams[0].signal.aborted, 'stream retained')
      assert(
        f.calls.filter((c) => c.method !== 'GET').length === 1,
        'unexpected write'
      )
    } else if (suite === 'stream') {
      await add(0, true)
      await add(1)
      await view('Chat')
      const message = await until(
        () => q('textarea:not(:disabled)'),
        'chat input'
      )
      await fill(message, 'Unsent review')
      const transfer = new DataTransfer()
      transfer.items.add(
        new File(['example'], 'only-A.txt', { type: 'text/plain' })
      )
      const input = q('input[type=file]')
      input.files = transfer.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
      await select(1)
      await press('Cancel', dialog())
      assert(
        message.value && q('main').innerText.includes('only-A.txt'),
        'draft'
      )
      await press('Send')
      await until(() => f.streams.length === 1, 'Chat SSE')
      await delay(250)
      await select(1)
      await press('Cancel', dialog())
      assert(!f.streams[0].signal.aborted, 'Chat kept')
      await select(1)
      await press('Confirm switch', dialog())
      f.streams[0].emit('stale Chat')
      await until(() => q('main')?.innerText.includes('Reviewer B'), 'Chat B')
      assert(
        !/stale Chat|only-A|Receiving A/.test(q('main').innerText) &&
          f.streams[0].signal.aborted,
        'Chat aborted'
      )
      await view('Workflows')
      await press('Run workflow')
      await fill(q('#workflow-run-message'), 'Run test')
      await press('Run once')
      await until(() => f.streams.length === 2, 'Workflow SSE')
      await delay(250)
      await select(0)
      await press('Cancel', dialog())
      assert(!f.streams[1].signal.aborted, 'Workflow kept')
      await select(0)
      await press('Confirm switch', dialog())
      f.streams[1].emit('stale workflow')
      await delay(300)
      assert(
        !q('#workflow-run-launcher') &&
          f.streams[1].signal.aborted &&
          !location.search.includes('shared-run'),
        'Workflow aborted'
      )
      assert(
        f.calls.filter((c) => c.method !== 'GET').length === 2,
        'extra Run request'
      )
      assert(
        !Object.keys(sessionStorage).some(
          (k) => k.includes('cursor') || k.includes('event-index')
        ),
        'old cursor'
      )
    } else if (suite === 'matrix') {
      await add(0, true)
      await add(1)
      for (const label of [
        'Overview',
        'Chat',
        'Workflows',
        'Runs',
        'Agents',
        'Tools',
        'Data',
        'Observe',
        'System'
      ]) {
        report('RUN ' + label)
        await view(label)
        const before = new URLSearchParams(location.search).get('view')
        await choose(1)
        await choose(0)
        assert(
          new URLSearchParams(location.search).get('view') === before &&
            q('main') &&
            !q('main').innerText.includes('Reviewer B'),
          'workspace ' + label
        )
      }
    } else throw Error('Unknown suite')
    checkSecrets()
  }
  main().then(
    () => {
      if (!['preview', 'demo', 'search-demo'].includes(suite))
        report(
          'PASS ' +
            suite +
            ' · ' +
            f.calls.length +
            ' requests · ' +
            f.violations.length +
            ' violations'
        )
    },
    (error) =>
      report(
        'FAIL ' +
          suite +
          ' · ' +
          error.message +
          ' · ' +
          (
            error.stack?.match(/(?:control-[a-z]+|search-views)\.js:\d+/g) || []
          ).join(' ')
      )
  )
})()
