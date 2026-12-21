import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { getSessionDatabaseOptionsAPI } from '@/api/os'
import { registry, type Capability } from '@/control/capabilities'
import { useCapabilities } from '@/hooks/useCapabilities'
import { useStore } from '@/store'
import { recheckCapability } from '@/control/transport'

/** Leave unavailable bookmarks intact. If the active tab disappeared while it
 * held focus, keep a keyboard user next to the remaining choices. */
export function SourceUnavailable({ source }: { source: Capability }) {
  const caps = useCapabilities()
  const notice = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (document.activeElement === document.body) notice.current?.focus()
  }, [source])
  return (
    <p ref={notice} tabIndex={-1} role="status" className="rounded-xl border border-border bg-card p-4 text-sm text-muted">
      {registry[source].title} · {caps.reason(source)}{' '}
      {caps.status(source) === 'notConfigured' && <button type="button" className="mr-3 font-semibold text-brand underline" onClick={() => recheckCapability(source)}>Recheck</button>}
      <Link className="font-semibold text-brand underline" href="/?view=system&system_section=capabilities">
        Check capabilities
      </Link>
    </p>
  )
}

// Data and Observe can both use the connection's verified projection on entry.
// A failed database refresh never blocks the selected workspace source.
export function useDatabaseOptions(enabled: boolean, refreshKey: number) {
  const { selectedEndpoint, authToken, connections, activeId } = useStore()
  const initial = connections.find((c) => c.id === activeId)?.checks.config?.config?.session_db_ids
  const [retry, setRetry] = useState(0)
  const [ids, setIds] = useState<string[]>(initial ?? [])
  const [loading, setLoading] = useState(!initial)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!enabled || (!refreshKey && !retry && initial)) {
      setIds(enabled && initial ? initial : [])
      setLoading(false)
      setError(null)
      return
    }
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    getSessionDatabaseOptionsAPI(selectedEndpoint, authToken, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setIds(result)
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setError(reason instanceof Error ? reason.message : 'Unable to load databases.')
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [selectedEndpoint, authToken, enabled, refreshKey, retry, initial])
  return { ids, loading, error, retry: () => setRetry((n) => n + 1) }
}
