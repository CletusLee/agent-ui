import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Download, FileLock2, ShieldCheck, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { useStore, commitConnections } from '@/store'
import { discardChecks } from '@/control/checks'
import {
  createConnectionFile,
  FileError,
  planImport,
  readConnectionFile,
  unlockConnections,
  type ConnectionFile
} from '@/control/connectionFile'
import { Dialog, EnvironmentBadge } from './Controls'

function download(blob: Blob, encrypted: boolean) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = encrypted
    ? 'agentos-encrypted.json'
    : 'agentos-connections.json'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}

function TransferDialog({
  exporting,
  close,
  imported
}: {
  exporting: boolean
  close: () => void
  imported: () => void
}) {
  const connections = useStore((s) => s.connections)
  const tokens = connections.filter((row) => row.token).length
  const form = useRef<HTMLFormElement>(null)
  const [encrypt, setEncrypt] = useState(false)
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [file, setFile] = useState<ConnectionFile>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const locked = file && 'encrypted' in file
  const plan =
    file && 'entries' in file ? planImport(connections, file.entries) : null
  const action = exporting
    ? encrypt
      ? 'Download backup'
      : 'Download JSON'
    : locked
      ? 'Unlock'
      : 'Import'

  useEffect(() => {
    if (file && !busy) {
      const field = 'encrypted' in file ? '[type=password]' : '[data-review]'
      form.current?.querySelector<HTMLElement>(field)?.focus()
    }
  }, [file, busy])

  async function run(task: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await task()
    } catch (e) {
      setError(
        e instanceof FileError
          ? e.message
          : 'Cannot process this file. Check your browser and try again.'
      )
    } finally {
      setBusy(false)
    }
  }

  function select(input?: File) {
    setFile(undefined)
    setPassword('')
    setError('')
    if (input) void run(async () => setFile(await readConnectionFile(input)))
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    if (exporting) {
      if (encrypt && password !== confirmation)
        return setError('Passwords do not match.')
      void run(async () => {
        const blob = await createConnectionFile(
          connections,
          encrypt ? password : undefined
        )
        if (!form.current) return
        if (connections !== useStore.getState().connections)
          throw new FileError(
            'Connections changed. Review them before exporting again.'
          )
        download(blob, encrypt)
        close()
      })
    } else if (file && 'encrypted' in file) {
      void run(async () => {
        const entries = await unlockConnections(file.encrypted, password)
        setPassword('')
        setFile({ entries })
      })
    } else if (plan?.changes.size) {
      const state = useStore.getState()
      if (state.connections !== connections)
        return setError('Connections changed. Review the updated preview.')
      for (const id of plan.changes.keys()) discardChecks(id)
      commitConnections(
        plan.rows,
        state.activeId,
        state.selectedId ?? plan.rows[0].id
      )
      toast.success('Import complete', {
        description:
          plan.changes.size +
          ' updated, ' +
          (plan.preview.length - plan.changes.size) +
          ' skipped. No switch was made.'
      })
      imported()
      close()
    }
  }

  return (
    <Dialog
      title={exporting ? 'Export connections' : 'Import connections'}
      close={close}
      drawer
    >
      <form ref={form} autoComplete="off" onSubmit={submit}>
        <div className="cp-body">
          {exporting ? (
            <>
              <div className="cp-note">
                <ShieldCheck />
                Export all {connections.length} saved connections, including any
                hidden by filters.
              </div>
              <p>
                Settings include names, environments, URLs and connection IDs.
                Check results and workspace data are excluded.
              </p>
              <label className="cp-checkbox cp-flex">
                <input
                  type="checkbox"
                  data-start
                  disabled={busy || !tokens}
                  checked={encrypt}
                  onChange={(e) => {
                    setEncrypt(e.target.checked)
                    setPassword('')
                    setConfirmation('')
                    setError('')
                  }}
                />
                Include tokens in an encrypted backup ({tokens})
              </label>
              <small>
                {encrypt
                  ? 'Only tokens currently in this tab will be included. Store the password separately. It cannot be recovered.'
                  : tokens
                    ? 'The default JSON file contains settings only.'
                    : 'There are no tokens in this tab. You can still export settings.'}
              </small>
            </>
          ) : (
            <>
              <div className="cp-note">
                <ShieldCheck />
                Only import files you trust. Review each destination before
                connecting. Files stay on this device.
              </div>
              <label>
                Connections file
                <input
                  type="file"
                  data-start
                  disabled={busy}
                  accept=".json,application/json"
                  onChange={(e) => select(e.target.files?.[0])}
                />
              </label>
              <small>
                Agent UI JSON or encrypted backup · Up to 1 MiB and 500
                connections
              </small>
            </>
          )}
          {(encrypt || locked) && (
            <>
              <label>
                Backup password
                <input
                  type="password"
                  required
                  disabled={busy}
                  autoComplete={encrypt ? 'new-password' : 'off'}
                  placeholder={
                    encrypt
                      ? 'At least 12 characters'
                      : 'Enter your backup password'
                  }
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </label>
              {encrypt && (
                <label>
                  Confirm password
                  <input
                    type="password"
                    autoComplete="new-password"
                    required
                    disabled={busy}
                    value={confirmation}
                    onChange={(e) => setConfirmation(e.target.value)}
                  />
                </label>
              )}
            </>
          )}
          {plan && (
            <>
              <div aria-live="polite">
                <h2 data-review tabIndex={-1}>
                  Review connections
                </h2>
                <p className="mt-1">
                  {plan.changes.size} to import ·{' '}
                  {plan.preview.length - plan.changes.size} skipped
                </p>
              </div>
              <p>
                Existing settings and tokens are kept. Imported tokens stay in
                this tab until reload. Choose a connection to verify it after
                import.
              </p>
              <ul className="cp-import-list">
                {plan.preview.map(({ entry, action }) => (
                  <li key={entry.id}>
                    <div className="cp-flex flex-wrap">
                      <EnvironmentBadge env={entry.environment} />
                      <strong>{entry.name}</strong>
                    </div>
                    <code>{entry.baseUrl}</code>
                    <div className="cp-flex">
                      <span
                        className={
                          'cp-tag ' +
                          (action.startsWith('Skip') ? 'warn' : 'good')
                        }
                      >
                        {action}
                      </span>
                      {action === 'Add' &&
                        (entry.token ? (
                          <>
                            <FileLock2 /> Token included
                          </>
                        ) : (
                          'No token'
                        ))}
                      {action === 'Skip conflict' &&
                        'ID matches different settings'}
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
          {error && (
            <div role="alert" className="bad">
              {error}
            </div>
          )}
        </div>
        <div className="cp-footer">
          <button type="button" className="cp-btn" onClick={close}>
            Cancel
          </button>
          <button
            type="submit"
            className="cp-btn primary"
            disabled={busy || (!exporting && !locked && !plan?.changes.size)}
          >
            {busy ? 'Working…' : action}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

export default function ConnectionFiles({
  imported
}: {
  imported: () => void
}) {
  const [mode, setMode] = useState<'export' | 'import'>()
  const count = useStore((s) => s.connections.length)
  return (
    <>
      <button className="cp-btn" onClick={() => setMode('import')}>
        <Download /> Import
      </button>
      <button
        className="cp-btn"
        disabled={!count}
        onClick={() => setMode('export')}
      >
        <Upload /> Export
      </button>
      {mode && (
        <TransferDialog
          exporting={mode === 'export'}
          close={() => setMode(undefined)}
          imported={imported}
        />
      )}
    </>
  )
}
