'use client'

import { useCallback, useEffect, useState } from 'react'
import { cpFetch, ManagedApiError, type ServicesSummary } from './api'

type Props = {
  onSessionExpired: () => void
}

function stateBadge(state: string) {
  if (state === 'connected') {
    return <span className="rounded-md bg-[#e8f5f3] px-2.5 py-1 text-xs font-semibold text-[#0f766e]">已連接</span>
  }
  if (state === 'unavailable') {
    return <span className="rounded-md bg-[#fdeceb] px-2.5 py-1 text-xs font-semibold text-[#b22e35]">無法連線</span>
  }
  if (state === 'unknown') {
    return <span className="rounded-md bg-[#fcf4e7] px-2.5 py-1 text-xs font-semibold text-[#92500a]">已設定 · 未檢查</span>
  }
  return <span className="rounded-md bg-[#ecf1f5] px-2.5 py-1 text-xs font-semibold text-[#5a6d82]">未設定</span>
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
      setError('無法讀取服務設定摘要。')
    }
  }, [onSessionExpired])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">服務設定</h1>
        <p className="mt-1 text-sm text-[#5a6d82]">
          核心依賴與認證、授權來源由部署端唯讀指定；開頁不會主動探測外部選配服務。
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
                      {new Date(c.checkedAt).toLocaleTimeString('zh-TW', { hour12: false })}
                    </span>
                  )}
                  {stateBadge(c.state)}
                </div>
              </div>
            ))}
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              <div>
                <div className="font-semibold">認證來源</div>
                <p className="text-xs text-[#5a6d82]">{data.authSource.label}</p>
              </div>
              <span className="rounded-md bg-[#edf2ff] px-2.5 py-1 text-xs font-semibold text-[#224fc4]">
                部署唯讀
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              <div>
                <div className="font-semibold">授權來源</div>
                <p className="text-xs text-[#5a6d82]">{data.authzSource.label}</p>
              </div>
              <span className="rounded-md bg-[#edf2ff] px-2.5 py-1 text-xs font-semibold text-[#224fc4]">
                部署唯讀
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              <div>
                <div className="font-semibold">稽核輸出</div>
                <p className="text-xs text-[#5a6d82]">{data.auditStore.label}</p>
              </div>
              <span className="rounded-md bg-[#ecf1f5] px-2.5 py-1 text-xs font-semibold text-[#5a6d82]">
                {data.auditStore.kind}
              </span>
            </div>
          </section>

          <section className="divide-y divide-[#eaf0f5] rounded-xl border border-[#dbe3ea] bg-white">
            <div className="px-5 py-4">
              <div className="font-semibold">選配整合</div>
              <p className="text-xs text-[#5a6d82]">
                未啟用時不查詢 Vault、不發送探測請求，也不影響登入或 AgentOS 連線。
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
