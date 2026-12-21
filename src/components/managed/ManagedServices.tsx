'use client'

import { useCallback, useEffect, useState } from 'react'
import { cpFetch, ManagedApiError, type ServicesSummary } from './api'

type Props = {
  onSessionExpired: () => void
}

function stateBadge(state: string) {
  if (state === 'connected') {
    return <span className="rounded-md bg-[#e8f5f3] px-2.5 py-1 text-xs font-semibold text-[#0f766e]">Connected</span>
  }
  if (state === 'unavailable') {
    return <span className="rounded-md bg-[#fdeceb] px-2.5 py-1 text-xs font-semibold text-[#b22e35]">Unreachable</span>
  }
  if (state === 'unknown') {
    return <span className="rounded-md bg-[#fcf4e7] px-2.5 py-1 text-xs font-semibold text-[#92500a]">Configured · Unchecked</span>
  }
  return <span className="rounded-md bg-[#ecf1f5] px-2.5 py-1 text-xs font-semibold text-[#5a6d82]">Unconfigured</span>
}

export default function ManagedServices({ onSessionExpired }: Props) {
  const [data, setData] = useState<ServicesSummary | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      const res = await cpFetch<ServicesSummary>('/services')
      setData(res)
    } catch (err) {
      if (err instanceof ManagedApiError && err.status === 401 && err.source === 'platform') {
        onSessionExpired()
        return
      }
      setError('Could not load service settings.')
    }
  }, [onSessionExpired])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Service Settings</h1>
        <p className="mt-1 text-sm text-[#5a6d82]">
          Deployment settings control core services and access providers. Opening this page does not probe optional integrations.
        </p>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-[#ebb7b9] bg-[#fdeceb] p-4 text-sm text-[#8c2228]">
          {error}
        </div>
      )}

      {data && (
        <>
          <section className="divide-y divide-[#eaf0f5] rounded-xl border border-[#dbe3ea] bg-white">
            {data.core.map((c) => (
              <div key={c.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                <div>
                  <div className="font-semibold">{c.label}</div>
                  <p className="text-xs text-[#5a6d82]">{c.description}</p>
                </div>
                <div className="flex items-center gap-2">
                  {c.checkedAt && (
                    <span className="font-mono text-xs text-[#5a6d82]">
                      {new Date(c.checkedAt).toLocaleTimeString('en-US', { hour12: false })}
                    </span>
                  )}
                  {stateBadge(c.state)}
                </div>
              </div>
            ))}
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              <div>
                <div className="font-semibold">Authentication provider</div>
                <p className="text-xs text-[#5a6d82]">{data.authSource.label}</p>
              </div>
              <span className="rounded-md bg-[#edf2ff] px-2.5 py-1 text-xs font-semibold text-[#224fc4]">
                Read-only
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              <div>
                <div className="font-semibold">Authorization provider</div>
                <p className="text-xs text-[#5a6d82]">{data.authzSource.label}</p>
              </div>
              <span className="rounded-md bg-[#edf2ff] px-2.5 py-1 text-xs font-semibold text-[#224fc4]">
                Read-only
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              <div>
                <div className="font-semibold">Audit output</div>
                <p className="text-xs text-[#5a6d82]">{data.auditStore.label}</p>
              </div>
              <span className="rounded-md bg-[#ecf1f5] px-2.5 py-1 text-xs font-semibold text-[#5a6d82]">
                {data.auditStore.kind}
              </span>
            </div>
          </section>

          <section className="divide-y divide-[#eaf0f5] rounded-xl border border-[#dbe3ea] bg-white">
            <div className="px-5 py-4">
              <div className="font-semibold">Optional integrations</div>
              <p className="text-xs text-[#5a6d82]">
                Disabled integrations skip Vault lookups and probes. Sign-in and AgentOS connections remain available.
              </p>
            </div>
            {data.optionalIntegrations.map((opt) => (
              <div key={opt.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                <span className="text-sm font-medium">{opt.label}</span>
                {stateBadge(opt.state)}
              </div>
            ))}
          </section>
        </>
      )}
    </div>
  )
}
