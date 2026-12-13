import { useEffect, useRef, useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import { CheckRunner, rejectSavedToken } from '@/control/checks'
import {
  extensions,
  type Extension,
  environments,
  newId,
  normalizeBase,
  type Connection,
  type Checks,
  type Source
} from '@/control/connections'
import { useStore } from '@/store'
import { syncPreferencesWithExtensions } from '@/providers/store'
import { CheckGrid, Dialog } from './Controls'

type Props = {
  row?: Connection
  tokenOnly: boolean
  confirm: (row: Connection, proceed: () => void, force?: boolean) => void
  save: (row: Connection, activate: boolean, bookmark: boolean) => void
  close: () => void
}

export default function Editor({
  row,
  tokenOnly,
  confirm,
  save,
  close
}: Props) {
  const [id] = useState(() => row?.id ?? newId())
  const [name, setName] = useState(row?.name ?? '')
  const [environment, setEnvironment] = useState(row?.environment ?? 'DEV')
  const [url, setUrl] = useState(row?.baseUrl ?? '')
  const [enabled, setEnabled] = useState<Extension[]>(row?.extensions ?? [])
  const [anonymous, setAnonymous] = useState(row?.anonymous ?? false)
  const [secret, setSecret] = useState('')
  const [detached, setDetached] = useState(false)
  const [checks, setChecks] = useState<Checks>({})
  const [error, setError] = useState('')
  const [bookmark, setBookmark] = useState(false)
  const [runner] = useState(() => new CheckRunner())
  const [switching, setSwitching] = useState(false)
  const [initialScope] = useState(() => useStore.getState().scope)
  const activeId = useStore((s) => s.activeId)
  const active = activeId === id
  const target = normalizeBase(url, environment)
  const inherited =
    !detached &&
    checks.config?.status !== 401 &&
    row?.baseUrl === target &&
    row.token
  const token = anonymous ? '' : secret.trim() || inherited || ''
  const changed =
    !!row &&
    (enabled.join() !== (row.extensions ?? []).join() ||
      anonymous !== !!row.anonymous ||
      detached ||
      !!secret.trim() ||
      target !== row.baseUrl)
  const pending = Object.values(checks).some((c) => c.pending)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      runner.dispose()
    }
  }, [runner])
  const hasResource =
    !useStore.getState().isEndpointActive &&
    [
      'session',
      'session_id',
      'run_id',
      'db_id',
      'trace_id',
      'trace_run_id',
      'agent',
      'team',
      'factory_id'
    ].some((k) => new URLSearchParams(location.search).has(k))
  const title = !row
    ? 'Add AgentOS'
    : tokenOnly
      ? row.token
        ? 'Replace token'
        : 'Add token'
      : 'Edit connection'
  function reset() {
    runner.dispose()
    setChecks({})
    setError('')
  }
  function changeUrl(next: string) {
    if (normalizeBase(next, environment) !== target) {
      reset()
      setSecret('')
      setDetached(true)
      setEnabled([])
      setAnonymous(false)
    }
    setUrl(next)
  }
  function isCurrent() {
    const saved = useStore.getState().connections.find((c) => c.id === id)
    if (
      initialScope.signal.aborted ||
      (row && saved?.revision !== row.revision)
    ) {
      setError('The connection changed. Close and reopen this form.')
      return false
    }
    return true
  }
  function snapshot() {
    if (!target) {
      setError(
        'Enter an HTTPS base URL without credentials, query or fragment. Only non-production loopback URLs may use HTTP.'
      )
      return
    }
    if (token && !/^[!-~]+$/.test(token)) {
      setError('Enter a token without spaces or a Bearer prefix.')
      return
    }
    if (token && (name.includes(token) || target.includes(token))) {
      setError('Remove the token from the name or URL before saving.')
      return
    }
    if (!isCurrent()) return
    return {
      id,
      name: name.trim() || new URL(target).hostname,
      environment,
      baseUrl: target,
      token,
      anonymous,
      extensions: enabled,
      revision: (row?.revision ?? 0) + (changed || !row ? 1 : 0),
      checks: {}
    }
  }
  function test(draft: Connection, source?: Source) {
    setError('')
    return runner.run(
      draft,
      (key, check) => {
        setChecks((prev) => ({ ...prev, [key]: check }))
        if (
          !initialScope.signal.aborted &&
          rejectSavedToken(draft, key, check)
        ) {
          setError('Token rejected. Close and reopen this form to add a token.')
        }
      },
      source
    )
  }
  function submit(activate: boolean) {
    const draft = snapshot()
    if (!draft || pending || switching) return
    if (checks.config?.status === 401 && secret.trim()) {
      setError('Replace or clear the rejected token before saving.')
      return
    }
    if (activate && !token && !anonymous) {
      setError('Enter a token to switch, or save the connection for later.')
      return
    }
    const commit = async () => {
      if (!isCurrent()) return
      if (activate) {
        setSwitching(true)
        const results = await test(draft)
        if (!mounted.current) return
        setSwitching(false)
        // An inactive profile can be revoked while the dialog or its public
        // probes are pending without changing the active workspace scope.
        if (!isCurrent()) return
        if (!results.config?.ok) {
          setError(
            (results.config?.label ?? 'Cancelled') +
              '. The active connection was not changed.'
          )
          return
        }
        syncPreferencesWithExtensions(draft.id, enabled)
        save({ ...draft, checks: results }, true, bookmark)
      } else {
        const current = useStore.getState().connections.find((c) => c.id === id)
        const retained = !changed && current ? current.checks : {}
        const tested = checks.config?.status === 401 ? {} : checks
        syncPreferencesWithExtensions(draft.id, enabled)
        save(
          {
            ...draft,
            checks: active && !changed ? retained : { ...retained, ...tested }
          },
          false,
          false
        )
      }
    }
    if (activate || (active && changed))
      confirm(draft, commit, active && target !== row?.baseUrl)
    else void commit()
  }
  const activateOnSave =
    active && (changed || !row?.checks.config?.ok) && (!!token || anonymous)
  return (
    <Dialog title={title} close={close} drawer>
      <form
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault()
          submit(activateOnSave)
        }}
      >
        <div className="cp-body">
          <div className="cp-note">
            <ShieldCheck />
            Tokens stay in this tab and clear on reload. Use only AgentOS URLs
            you trust.
          </div>
          <label>
            Connection name
            <input
              data-start={!tokenOnly ? true : undefined}
              readOnly={tokenOnly || switching}
              maxLength={80}
              placeholder={target ? new URL(target).hostname : 'e.g. Staging'}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            Environment
            <select
              disabled={tokenOnly || switching}
              value={environment}
              onChange={(e) => {
                const env = e.target.value as Connection['environment']
                if (normalizeBase(url, env) !== target) {
                  reset()
                  setSecret('')
                  setDetached(true)
                  setEnabled([])
                  setAnonymous(false)
                }
                setEnvironment(env)
              }}
            >
              {environments.map((env) => (
                <option key={env}>{env}</option>
              ))}
            </select>
          </label>
          <label>
            AgentOS URL
            <input
              value={url}
              inputMode="url"
              readOnly={tokenOnly || switching}
              spellCheck={false}
              placeholder="https://agents.example.org"
              onChange={(e) => changeUrl(e.target.value)}
            />
          </label>
          <small>
            Enter the base URL, including any path. Local development supports
            HTTP on loopback.
          </small>
          {target && (
            <div className="cp-target">
              Direct connection to <code>{target}</code>
            </div>
          )}
          {environment === 'PROD' && (
            <p className="cp-warning">Production · HTTPS required</p>
          )}
          <label className="cp-checkbox">
            <input
              type="checkbox"
              disabled={switching}
              checked={anonymous}
              onChange={(e) => {
                reset()
                setSecret('')
                setAnonymous(e.target.checked)
              }}
            />
            Connect without a token (public AgentOS)
          </label>
          <label>
            Auth token
            <input
              type="password"
              disabled={anonymous}
              autoComplete="new-password"
              data-start={tokenOnly ? true : undefined}
              readOnly={switching}
              value={secret}
              placeholder={
                inherited
                  ? 'In memory · leave blank to keep'
                  : 'Paste token without Bearer'
              }
              onChange={(e) => {
                reset()
                setSecret(e.target.value)
              }}
            />
          </label>
          <details>
            <summary>Optional /factory endpoints ({enabled.length})</summary>
            <small>
              Enable only routes your server provides. Applies to this tab until
              reload.
            </small>
            {extensions.map((key) => (
              <label className="cp-checkbox" key={key}>
                <input
                  type="checkbox"
                  disabled={switching}
                  checked={enabled.includes(key)}
                  onChange={(event) => {
                    reset()
                    setEnabled(
                      event.target.checked
                        ? [...enabled, key]
                        : enabled.filter((k) => k !== key)
                    )
                  }}
                />
                /factory/{key}
              </label>
            ))}
          </details>
          {detached && row && (
            <small>URL changed. The saved token cannot be reused.</small>
          )}
          {hasResource && (
            <label className="cp-checkbox">
              <input
                type="checkbox"
                checked={bookmark}
                onChange={(e) => setBookmark(e.target.checked)}
              />
              Open the bookmarked resource on this connection after switching
            </label>
          )}
          <button
            type="button"
            className="cp-btn"
            disabled={pending || switching}
            onClick={() => {
              const draft = snapshot()
              if (draft) void test(draft)
            }}
          >
            Test connection
          </button>
          {!!Object.keys(checks).length && (
            <CheckGrid
              checks={checks}
              retry={(key) => {
                const draft = snapshot()
                if (draft && !switching) void test(draft, key)
              }}
              cancel={(key) => runner.cancel(key)}
            />
          )}
          {error && <p role="alert">{error}</p>}
        </div>
        <div className="cp-footer">
          <button type="button" className="cp-btn mr-auto" onClick={close}>
            Cancel
          </button>
          <button
            type="submit"
            className={'cp-btn ' + (active ? 'primary' : '')}
            disabled={pending || switching}
          >
            {active ? 'Save changes' : 'Save'}
          </button>
          {!active && (
            <button
              type="button"
              className="cp-btn primary"
              disabled={pending || switching}
              onClick={() => submit(true)}
            >
              Save &amp; switch
            </button>
          )}
        </div>
      </form>
    </Dialog>
  )
}
