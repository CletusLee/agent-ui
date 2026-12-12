import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { getSessionRunAPI } from '@/api/os'
import { useStore } from '@/store'
import { runHref, type RunTarget } from './systemReads'

type Props = {
  target?: RunTarget
  dbId?: string
  sessionId?: string
  runId?: string
  onVerified?: (db: string) => void
  initialDb?: string
}

export default function RelatedRun({
  target,
  dbId,
  sessionId,
  runId,
  onVerified,
  initialDb
}: Props) {
  const row = useStore((s) => s.connections.find((c) => c.id === s.activeId))
  const scope = useStore((s) => s.scope)
  const router = useRouter()
  const databases = row?.checks.config?.config?.session_databases ?? []
  const [choice, setChoice] = useState(initialDb || '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const verified = useRef(onVerified)
  useEffect(() => {
    // Preserve the current filters and scroll position if a read was slow.
    verified.current = onVerified
  }, [onVerified])
  const available = databases.some((d) => d.db_id === choice)
  const db =
    dbId ??
    (databases.length === 1 ? databases[0].db_id : available ? choice : '')
  const confirmed = databases.some((d) => d.db_id === db)
  useEffect(() => {
    setBusy(false)
    setError('')
    if (!available) setChoice('')
    return () => controller.current?.abort()
  }, [
    scope,
    sessionId,
    runId,
    target?.id,
    target?.type,
    db,
    confirmed,
    available
  ])
  if (!target || !sessionId || !runId || !row)
    return <small>Run not identified</small>
  if (!databases.length || (db && !confirmed))
    return <small>Database not confirmed</small>
  const href = runHref(target, sessionId, runId, db)
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {!dbId && databases.length > 1 && (
        <select
          aria-label="Run database"
          disabled={busy}
          value={db}
          onChange={(e) => {
            setChoice(e.target.value)
            setError('')
          }}
          className="max-w-full rounded border p-1"
        >
          <option value="">Choose DB</option>
          {databases.map((d) => (
            <option key={d.db_id} value={d.db_id}>
              {d.display_name || d.db_id}
            </option>
          ))}
        </select>
      )}
      <button
        type="button"
        className="cp-link"
        disabled={!href || busy}
        onClick={async () => {
          if (!href || busy) return
          const request = new AbortController()
          controller.current = request
          setBusy(true)
          setError('')
          try {
            const run = await getSessionRunAPI(
              row.baseUrl,
              target.type,
              sessionId,
              runId,
              db,
              row.token,
              request.signal
            )
            if (request.signal.aborted || scope.signal.aborted) return
            const state = useStore.getState()
            const config = state.connections.find(
              (c) => c.id === state.activeId
            )?.checks.config
            if (
              state.activeId !== row.id ||
              !config?.ok ||
              !config.config?.session_db_ids.includes(db)
            )
              return
            const component =
              run[
                target.type === 'workflow'
                  ? 'workflow_id'
                  : target.type === 'team'
                    ? 'team_id'
                    : 'agent_id'
              ]
            if (
              run.session_id !== sessionId ||
              run.run_id !== runId ||
              component !== target.id ||
              ('db_id' in run && run.db_id !== db)
            )
              throw new Error()
            verified.current?.(db)
            router.push(href)
          } catch {
            if (!request.signal.aborted && !scope.signal.aborted)
              setError('Run identity could not be verified in this database.')
          } finally {
            if (!request.signal.aborted) setBusy(false)
          }
        }}
      >
        {busy ? 'Checking…' : 'View run'}
      </button>
      {error && <small role="alert">{error}</small>}
    </div>
  )
}
