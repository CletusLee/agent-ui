'use client'

import { useCallback, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { cpFetch, ManagedApiError, type AuditEventItem } from './api'

type Props = {
  isPlatformAdmin: boolean
  onSessionExpired: () => void
}

export default function ManagedAudit({ isPlatformAdmin, onSessionExpired }: Props) {
  const [state, setState] = useState<'loading' | 'not_configured' | 'ready' | 'error'>('loading')
  const [items, setItems] = useState<AuditEventItem[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [errorText, setErrorText] = useState<string | null>(null)

  const load = useCallback(
    async (cursor?: string | null, append = false) => {
      if (!append) setState('loading')
      setErrorText(null)
      try {
        const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''
        const res = await cpFetch<{
          state: 'not_configured' | 'ready'
          items: AuditEventItem[]
          nextCursor: string | null
        }>(`/audit-events${qs}`)
        if (res.state === 'not_configured') {
          setState('not_configured')
          setItems([])
          setNextCursor(null)
        } else {
          setState('ready')
          setItems((prev) => (append ? [...prev, ...res.items] : res.items))
          setNextCursor(res.nextCursor)
        }
      } catch (err) {
        if (err instanceof ManagedApiError && err.status === 401 && err.source === 'platform') {
          onSessionExpired()
          return
        }
        setState('error')
        setErrorText('Audit data is temporarily unavailable. Try again later.')
      }
    },
    [onSessionExpired]
  )

  useEffect(() => {
    void load()
  }, [load])

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Audit Log</h1>
          <p className="mt-1 text-sm text-[#5a6d82]">
            {isPlatformAdmin
              ? 'Redacted platform events · Newest first'
              : 'Events for teams you manage · Newest first'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1.5 rounded-md border border-[#c7d3dd] bg-white px-3 py-1.5 text-sm font-medium hover:bg-[#f2f5f9]"
        >
          <RefreshCw size={14} />
          Refresh
        </button>
      </div>

      {state === 'loading' && (
        <div role="status" className="rounded-xl border border-[#dbe3ea] bg-white p-6 text-sm text-[#5a6d82]">
          Loading audit log…
        </div>
      )}

      {state === 'not_configured' && (
        <section className="rounded-xl border border-[#dbe3ea] bg-white p-6">
          <h2 className="text-base font-semibold">Audit queries are disabled</h2>
          <p className="mt-2 text-sm text-[#5a6d82]">
            This deployment writes redacted audit events to stdout for log collectors such as ELK or Loki. The built-in query database is disabled. Events are still logged.
          </p>
        </section>
      )}

      {state === 'error' && (
        <section role="alert" className="rounded-xl border border-[#ebb7b9] bg-[#fdeceb] p-5 text-sm text-[#8c2228]">
          <p>{errorText}</p>
          <button
            type="button"
            onClick={() => void load()}
            className="mt-3 rounded-md border border-[#c7d3dd] bg-white px-3 py-1.5 text-xs font-semibold text-[#172536]"
          >
            Retry
          </button>
        </section>
      )}

      {state === 'ready' && (
        <section className="overflow-hidden rounded-xl border border-[#dbe3ea] bg-white">
          {items.length === 0 ? (
            <div className="p-6 text-sm text-[#5a6d82]">No audit events in your scope.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[#dbe3ea] bg-[#f6f8fb] text-[#5a6d82]">
                    <th className="px-4 py-2.5 font-semibold">Time</th>
                    <th className="px-4 py-2.5 font-semibold">Actor</th>
                    <th className="px-4 py-2.5 font-semibold">Action</th>
                    <th className="px-4 py-2.5 font-semibold">Resource</th>
                    <th className="px-4 py-2.5 font-semibold">Result</th>
                    <th className="px-4 py-2.5 font-semibold">Request ID</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((ev) => (
                    <tr key={ev.id} className="border-b border-[#eaf0f5] last:border-b-0">
                      <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[#36495e]">
                        {new Date(ev.timestamp).toLocaleString('en-US', { hour12: false })}
                      </td>
                      <td className="px-4 py-2.5 font-medium">{ev.actorName || ev.actorId}</td>
                      <td className="px-4 py-2.5 font-mono">{ev.action}</td>
                      <td className="px-4 py-2.5 font-mono text-[#5a6d82]">
                        {ev.resourceType}
                        {ev.resourceId ? ` · ${ev.resourceId.slice(0, 8)}` : ''}
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`inline-block rounded px-2 py-0.5 font-semibold ${
                            ev.result === 'allow'
                              ? 'bg-[#e3f4ec] text-[#166547]'
                              : ev.result === 'deny'
                                ? 'bg-[#fcf4e7] text-[#92500a]'
                                : 'bg-[#fdeceb] text-[#b22e35]'
                          }`}
                        >
                          {ev.result}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[#5a6d82]">{ev.requestId.slice(0, 8)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {nextCursor && (
            <div className="border-t border-[#eaf0f5] p-3 text-center">
              <button
                type="button"
                onClick={() => void load(nextCursor, true)}
                className="rounded-md border border-[#c7d3dd] bg-white px-3 py-1.5 text-xs font-semibold hover:bg-[#f2f5f9]"
              >
                Load more
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  )
}
