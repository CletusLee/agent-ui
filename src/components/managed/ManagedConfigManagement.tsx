'use client'

import { useCallback, useEffect, useState } from 'react'
import { FileCode2, GitPullRequest, RefreshCw, ShieldBan } from 'lucide-react'
import { cpFetch, ManagedApiError, type ManagedSession } from './api'

type ConfigResourceItem = {
  key: string
  kind: string
  id: string
  tenantId: string | null
  environment: string | null
  revision: number
  yaml: string | null
  availableActions: string[]
}

type ConfigChangeItem = {
  changeId: string
  scopeType: string
  tenantId: string | null
  environment: string | null
  reason: string
  status: string
  prRef: string | null
  baseCommit: string
  desiredCommit: string | null
  appliedCommit: string | null
  errorSummary: string | null
  createdAt: string
}

type ConfigSyncResponse = {
  desiredCommit: string | null
  appliedCommit: string | null
  lastCheckedAt: string | null
  syncState: string
  driftItems: unknown[]
  errorReason: string | null
  activeSuspensions: Array<{
    suspensionId: string
    targetKind: string
    targetId: string
    environment: string
    reason: string
    reviewAt: string
    ticketId: string
    reviewOverdue: boolean
  }>
}

type ConfigPlanResponse = {
  decision?: 'direct' | 'review' | 'blocked'
  planId: string
  baseCommit: string
  digest: string
  expiresAt: string
  ok: boolean
  diff: Array<{ op: string; key: string; privilegeExpansion: boolean; changedFields: string[] }>
  blockingReasons: Array<{ code: string; path: string; message: string }>
  approvalRequirements: Array<{ rule: string; role: string; tenantId?: string; description: string }>
}

export default function ManagedConfigManagement({
  tenantId,
  tenantName,
  session,
  initialYamlDraft,
  onSessionExpired
}: {
  tenantId: string | null
  tenantName: string
  session: ManagedSession
  initialYamlDraft?: string | null
  onSessionExpired: () => void
}) {
  const [subTab, setSubTab] = useState<'resources' | 'changes' | 'propose' | 'sync'>(
    initialYamlDraft ? 'propose' : 'resources'
  )
  const [resources, setResources] = useState<ConfigResourceItem[]>([])
  const [changes, setChanges] = useState<ConfigChangeItem[]>([])
  const [syncData, setSyncData] = useState<ConfigSyncResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // Proposal state (unmounted cleanly when parent switches tenant via key={tenantId})
  const [yamlText, setYamlText] = useState(initialYamlDraft ?? '')
  const [proposalKind, setProposalKind] = useState<'ServiceSubscription' | 'SharedService' | 'Runtime' | 'Team' | 'RoleBinding'>('ServiceSubscription')
  const [proposalId, setProposalId] = useState('')
  const [proposalEnv, setProposalEnv] = useState<'DEV' | 'UAT' | 'PROD'>('UAT')
  const [proposalOp, setProposalOp] = useState<'create' | 'update' | 'delete'>('create')
  const [proposalReason, setProposalReason] = useState('')
  const [planResult, setPlanResult] = useState<ConfigPlanResponse | null>(null)
  const [busy, setBusy] = useState(false)

  // Emergency suspension state
  const [suspTargetKind, setSuspTargetKind] = useState<'ServiceSubscription' | 'Runtime'>('ServiceSubscription')
  const [suspTargetId, setSuspTargetId] = useState('')
  const [suspEnv] = useState<'DEV' | 'UAT' | 'PROD'>('UAT')
  const [suspTicket, setSuspTicket] = useState('')
  const [suspReason, setSuspReason] = useState('')

  const basePath = tenantId ? `/tenants/${encodeURIComponent(tenantId)}/config` : '/platform/config'
  const canPropose = session.isPlatformAdmin || session.managedTeamIds.length > 0
  const versioned = session.configMode === 'versioned'
  const directSave = versioned && planResult?.decision === 'direct'

  const loadAll = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [resList, chList, syncInfo] = await Promise.all([
        cpFetch<{ items: ConfigResourceItem[] }>(`${basePath}/resources`),
        cpFetch<{ items: ConfigChangeItem[] }>(`${basePath}/changes`),
        cpFetch<ConfigSyncResponse>(`${basePath}/sync`)
      ])
      setResources(resList.items ?? [])
      setChanges(chList.items ?? [])
      setSyncData(syncInfo)
    } catch (err) {
      if (err instanceof ManagedApiError && err.status === 401 && err.source === 'platform') {
        onSessionExpired()
        return
      }
      setError(err instanceof ManagedApiError ? `讀取失敗（${err.code}）` : '無法載入設定管理資料。')
    } finally {
      setLoading(false)
    }
  }, [basePath, onSessionExpired])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  async function handlePreviewPlan() {
    if (!proposalId.trim()) {
      setError('請填寫目標資源 ID。')
      return
    }
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const baseCommit = syncData?.appliedCommit || 'bootstrap'
      const environment = proposalKind === 'Team' ? undefined : proposalEnv
      const current = resources.find(r => r.kind === proposalKind && r.id === proposalId.trim() &&
        r.tenantId === tenantId && (r.environment ?? undefined) === environment)
      const res = await cpFetch<ConfigPlanResponse>(`${basePath}/plans`, {
        method: 'POST',
        body: JSON.stringify({
          baseCommit: versioned ? undefined : baseCommit,
          environment,
          changes: [
            {
              op: proposalOp,
              kind: proposalKind,
              id: proposalId.trim(),
              tenantId: tenantId ?? undefined,
              environment,
              expectedRevision: proposalOp === 'create' ? undefined : current?.revision,
              yaml: proposalOp === 'delete' ? undefined : yamlText,
              reason: proposalReason.trim() || undefined
            }
          ]
        })
      })
      setPlanResult(res)
    } catch (err) {
      if (err instanceof ManagedApiError && err.status === 401 && err.source === 'platform') {
        onSessionExpired()
        return
      }
      setError(err instanceof ManagedApiError ? `預覽失敗（${err.code}）` : '預覽計畫失敗。')
    } finally {
      setBusy(false)
    }
  }

  async function handleSubmitChange() {
    if (!planResult || !planResult.ok || !proposalReason.trim()) {
      setError('請先產生無阻擋的預覽計畫並填寫變更理由。')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const idempotencyKey = `ui-${planResult.planId.slice(0, 12)}-${planResult.digest.slice(0, 12)}`
      const res = await cpFetch<{ changeId: string; prRef: string; status: string }>(`${basePath}/changes`, {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({
          planId: planResult.planId,
          digest: planResult.digest,
          intent: versioned ? (directSave ? 'save' : 'submit') : undefined,
          reason: proposalReason.trim()
        })
      })
      setNotice(
        session.configMode === 'gitops'
          ? `已送出變更申請 ${res.prRef}（狀態：${res.status}），待審核合併與同步程序套用。`
          : res.status === 'applied' ? '變更已儲存並生效。' : `已送出變更申請（狀態：${res.status}），待獨立審核後套用。`
      )
      setPlanResult(null)
      setSubTab('changes')
      await loadAll()
    } catch (err) {
      if (err instanceof ManagedApiError && err.status === 401 && err.source === 'platform') {
        onSessionExpired()
        return
      }
      setError(err instanceof ManagedApiError ? `送審失敗（${err.code}）` : '送出變更申請失敗。')
    } finally {
      setBusy(false)
    }
  }

  async function handleReconcile() {
    setBusy(true)
    setError(null)
    try {
      await cpFetch(`${basePath}/reconcile`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'ui_manual_reconcile' })
      })
      setNotice('已通知受控同步程序重新核對受保護分支（不直接套用瀏覽器內容）。')
    } catch (err) {
      setError(err instanceof ManagedApiError ? `重查失敗（${err.code}）` : '無法觸發重查。')
    } finally {
      setBusy(false)
    }
  }

  async function handleSuspend() {
    if (!tenantId || !suspTargetId.trim() || !suspTicket.trim() || !suspReason.trim()) {
      setError('緊急封鎖須填寫目標 ID、追蹤單號與事由。')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const reviewAt = new Date(Date.now() + 24 * 3600 * 1000).toISOString()
      await cpFetch(`/tenants/${encodeURIComponent(tenantId)}/config/suspensions`, {
        method: 'POST',
        body: JSON.stringify({
          targetKind: suspTargetKind,
          targetId: suspTargetId.trim(),
          environment: suspEnv,
          ticketId: suspTicket.trim(),
          reason: suspReason.trim(),
          reviewAt
        })
      })
      setNotice('緊急封鎖已生效並獨立持久化；同步與重啟不會自動解鎖。')
      setSuspTargetId('')
      setSuspTicket('')
      setSuspReason('')
      await loadAll()
    } catch (err) {
      setError(err instanceof ManagedApiError ? `封鎖失敗（${err.code}）` : '無法建立緊急封鎖。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="space-y-4 text-[#172536]" aria-label="設定管理">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#dbe3ea] bg-white p-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <FileCode2 size={18} className="text-[#0f62fe]" />
            <h2 className="text-base font-bold">設定管理（Config as Code）</h2>
            <span className="rounded-full bg-[#eef4ff] px-2.5 py-0.5 text-xs font-medium text-[#0f62fe]">
              {tenantName}
            </span>
          </div>
          <p className="mt-1 text-xs text-[#5a6d82]">
            {session.configMode === 'gitops'
              ? 'Git 保存期望設定，PostgreSQL 保存已套用版本。所有異動皆須預覽、送審、合併並由受控同步程序套用，無直接儲存旁路。'
              : versioned
                ? 'PostgreSQL 保存已套用設定、不可變版本歷史與審核紀錄。核定範圍內可直接儲存，超額或敏感異動須經獨立審核後套用。'
                : '目前使用 legacy 模式，未啟用站內版本審核。'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[#c7d3dd] bg-white px-3 text-xs font-medium hover:bg-[#f2f5f9]"
        >
          <RefreshCw size={13} />
          重新整理
        </button>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-[#f5c2c7] bg-[#fff5f5] px-4 py-2.5 text-xs text-[#b42318]">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-lg border border-[#badbcc] bg-[#e8f7ee] px-4 py-2.5 text-xs text-[#146c43]">
          {notice}
        </div>
      )}

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="設定管理分頁">
        {(
          [
            ['resources', `已套用資源 (${resources.length})`],
            ['changes', `變更申請 (${changes.length})`],
            ...(canPropose ? [['propose', '提出變更（表單／YAML）']] : []),
            ...(session.configMode === 'gitops' ? [['sync', `同步與偏差（${syncData?.syncState ?? 'Unknown'}）`]] : [])
          ] as [typeof subTab, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={subTab === key}
            onClick={() => setSubTab(key)}
            className={`rounded-md border px-3 py-1.5 text-xs font-medium ${
              subTab === key
                ? 'border-[#0f62fe] bg-[#0f62fe] text-white'
                : 'border-[#c7d3dd] bg-white text-[#3b4f66] hover:bg-[#f2f5f9]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {subTab === 'resources' && (
        <div className="rounded-xl border border-[#dbe3ea] bg-white">
          <div className="border-b border-[#eaf0f5] px-4 py-3 text-xs text-[#5a6d82]">
            已套用版本：<span className="font-mono text-[#172536]">{syncData?.appliedCommit ?? (session.configMode === 'gitops' ? '尚未同步' : '尚未套用')}</span>
          </div>
          {loading ? (
            <p className="p-4 text-xs text-[#5a6d82]">載入中…</p>
          ) : resources.length === 0 ? (
            <p className="p-4 text-xs text-[#5a6d82]">此範圍尚無已套用資源。</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[540px] text-left text-xs">
                <thead className="border-b border-[#eaf0f5] bg-[#f8fafc] text-[#5a6d82]">
                  <tr>
                    <th className="px-4 py-2 font-medium">類型 (Kind)</th>
                    <th className="px-3 py-2 font-medium">資源 ID</th>
                    <th className="px-3 py-2 font-medium">環境</th>
                    <th className="px-3 py-2 font-medium">修訂號</th>
                    <th className="px-4 py-2 font-medium">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#eaf0f5]">
                  {resources.map((r) => (
                    <tr key={r.key}>
                      <td className="px-4 py-2 font-medium">{r.kind}</td>
                      <td className="px-3 py-2 font-mono">{r.id}</td>
                      <td className="px-3 py-2">{r.environment ?? '全域'}</td>
                      <td className="px-3 py-2">rev {r.revision}</td>
                      <td className="px-4 py-2">
                        {canPropose && r.yaml ? (
                          <button
                            type="button"
                            onClick={() => {
                              setProposalKind(r.kind as typeof proposalKind)
                              setProposalId(r.id)
                              if (r.environment === 'DEV' || r.environment === 'UAT' || r.environment === 'PROD') {
                                setProposalEnv(r.environment)
                              }
                              setProposalOp('update')
                              setYamlText(r.yaml ?? '')
                              setPlanResult(null)
                              setSubTab('propose')
                            }}
                            className="rounded border border-[#c7d3dd] px-2 py-0.5 text-xs hover:bg-[#f2f5f9]"
                          >
                            提出變更
                          </button>
                        ) : (
                          <span className="text-[#8a99ad]">唯讀</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {subTab === 'changes' && (
        <div className="rounded-xl border border-[#dbe3ea] bg-white">
          {changes.length === 0 ? (
            <p className="p-4 text-xs text-[#5a6d82]">尚無變更申請紀錄。</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[600px] text-left text-xs">
                <thead className="border-b border-[#eaf0f5] bg-[#f8fafc] text-[#5a6d82]">
                  <tr>
                    <th className="px-4 py-2 font-medium">{session.configMode === 'gitops' ? 'PR 參考' : '變更編號'}</th>
                    <th className="px-3 py-2 font-medium">狀態</th>
                    <th className="px-3 py-2 font-medium">理由</th>
                    <th className="px-3 py-2 font-medium">基準 → 套用版本</th>
                    <th className="px-4 py-2 font-medium">時間</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#eaf0f5]">
                  {changes.map((c) => (
                    <tr key={c.changeId}>
                      <td className="px-4 py-2 font-mono">{c.prRef ?? c.changeId.slice(0, 8)}</td>
                      <td className="px-3 py-2">
                        <span className="rounded-full bg-[#eef4ff] px-2 py-0.5 text-[11px] font-medium text-[#0f62fe]">
                          {c.status}
                        </span>
                      </td>
                      <td className="px-3 py-2">{c.reason}</td>
                      <td className="px-3 py-2 font-mono text-[11px]">
                        {c.baseCommit.slice(0, 8)} → {c.appliedCommit ? c.appliedCommit.slice(0, 8) : '待套用'}
                      </td>
                      <td className="px-4 py-2 text-[#5a6d82]">{c.createdAt.slice(0, 19).replace('T', ' ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {subTab === 'propose' && canPropose && (
        <div onChange={() => setPlanResult(null)} className="space-y-3 rounded-xl border border-[#dbe3ea] bg-white p-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <label className="flex flex-col gap-1 text-xs">
              <span className="text-[#5a6d82]">動作</span>
              <select
                value={proposalOp}
                onChange={(e) => setProposalOp(e.target.value as typeof proposalOp)}
                className="h-8 rounded-md border border-[#c7d3dd] bg-white px-2 text-xs"
              >
                <option value="create">create（新增）</option>
                <option value="update">update（修改）</option>
                <option value="delete">delete（移除）</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="text-[#5a6d82]">資源類型</span>
              <select
                value={proposalKind}
                onChange={(e) => setProposalKind(e.target.value as typeof proposalKind)}
                className="h-8 rounded-md border border-[#c7d3dd] bg-white px-2 text-xs"
              >
                <option value="ServiceSubscription">ServiceSubscription</option>
                <option value="SharedService">SharedService</option>
                <option value="Runtime">Runtime</option>
                <option value="Team">Team</option>
                <option value="RoleBinding">RoleBinding</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="text-[#5a6d82]">環境</span>
              <select
                value={proposalEnv}
                disabled={proposalKind === 'Team'}
                onChange={(e) => setProposalEnv(e.target.value as typeof proposalEnv)}
                className="h-8 rounded-md border border-[#c7d3dd] bg-white px-2 text-xs"
              >
                <option value="DEV">DEV</option>
                <option value="UAT">UAT</option>
                <option value="PROD">PROD</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="text-[#5a6d82]">資源 ID</span>
              <input
                type="text"
                value={proposalId}
                onChange={(e) => setProposalId(e.target.value)}
                placeholder="例如 delivery-impact"
                className="h-8 rounded-md border border-[#c7d3dd] px-2 text-xs"
              />
            </label>
          </div>

          {proposalOp !== 'delete' && (
            <label className="flex flex-col gap-1 text-xs">
              <span className="text-[#5a6d82]">設定 YAML（apiVersion: agent-platform/v1alpha1）</span>
              <textarea
                rows={10}
                value={yamlText}
                onChange={(e) => setYamlText(e.target.value)}
                className="w-full rounded-md border border-[#c7d3dd] bg-[#f8fafc] p-2.5 font-mono text-xs"
                placeholder="apiVersion: agent-platform/v1alpha1&#10;kind: ServiceSubscription&#10;..."
              />
            </label>
          )}

          <label className="flex flex-col gap-1 text-xs">
            <span className="text-[#5a6d82]">變更理由</span>
            <input
              type="text"
              value={proposalReason}
              onChange={(e) => setProposalReason(e.target.value)}
              placeholder="說明此變更目的與影響範圍"
              className="h-8 rounded-md border border-[#c7d3dd] px-2 text-xs"
            />
          </label>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handlePreviewPlan()}
              className="rounded-md border border-[#0f62fe] px-3 py-1.5 text-xs font-medium text-[#0f62fe] hover:bg-[#eef4ff] disabled:opacity-50"
            >
              預覽差異與審核要求（Plan）
            </button>
            <button
              type="button"
              disabled={busy || !planResult?.ok}
              onClick={() => void handleSubmitChange()}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#0f62fe] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0353e9] disabled:opacity-50"
            >
              {session.configMode === 'gitops' ? <GitPullRequest size={13} /> : <FileCode2 size={13} />}
              {session.configMode === 'gitops' ? '送出變更申請（建立 PR）' : directSave ? '儲存變更（立即生效）' : '送出變更申請'}
            </button>
          </div>

          {planResult && (
            <div className="rounded-lg border border-[#dbe3ea] bg-[#f8fafc] p-3 text-xs space-y-2">
              <div className="font-semibold">
                計畫摘要：<span className="font-mono">{planResult.digest.slice(0, 12)}</span> ·{' '}
                <span className={planResult.ok ? 'text-[#146c43]' : 'text-[#b42318]'}>
                  {planResult.ok ? (directSave ? '驗證通過，可直接儲存' : '驗證通過，可送審') : '存在阻擋項目'}
                </span>
              </div>
              {planResult.blockingReasons.length > 0 && (
                <ul className="list-disc pl-5 text-[#b42318]">
                  {planResult.blockingReasons.map((b, i) => (
                    <li key={i}>
                      [{b.code}] {b.path}: {b.message}
                    </li>
                  ))}
                </ul>
              )}
              {planResult.approvalRequirements.length > 0 && (
                <div>
                  <div className="font-medium text-[#3b4f66]">必要審核條件：</div>
                  <ul className="list-disc pl-5 text-[#5a6d82]">
                    {planResult.approvalRequirements.map((r, i) => (
                      <li key={i}>{r.description}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {subTab === 'sync' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-[#dbe3ea] bg-white p-4 text-xs space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">同步狀態與偏差</h3>
              {canPropose && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleReconcile()}
                  className="rounded-md border border-[#c7d3dd] px-3 py-1 text-xs font-medium hover:bg-[#f2f5f9]"
                >
                  要求同步程序重查（Reconcile）
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <div className="rounded-lg bg-[#f8fafc] p-2.5">
                <div className="text-[#5a6d82]">同步狀態</div>
                <div className="mt-0.5 font-semibold">{syncData?.syncState ?? 'Unknown'}</div>
              </div>
              <div className="rounded-lg bg-[#f8fafc] p-2.5">
                <div className="text-[#5a6d82]">期望 / 已套用提交</div>
                <div className="mt-0.5 font-mono">
                  {syncData?.desiredCommit?.slice(0, 10) ?? '—'} / {syncData?.appliedCommit?.slice(0, 10) ?? '—'}
                </div>
              </div>
              <div className="rounded-lg bg-[#f8fafc] p-2.5">
                <div className="text-[#5a6d82]">最後檢查時間</div>
                <div className="mt-0.5">{syncData?.lastCheckedAt ?? '尚未檢查'}</div>
              </div>
            </div>
          </div>

          {/* Emergency Suspensions */}
          <div className="rounded-xl border border-[#dbe3ea] bg-white p-4 text-xs space-y-3">
            <div className="flex items-center gap-1.5">
              <ShieldBan size={15} className="text-[#b42318]" />
              <h3 className="text-sm font-semibold">
                {session.configMode === 'gitops' ? '緊急封鎖（獨立於 Git 同步與主機健康）' : '緊急封鎖（獨立於主機健康）'}
              </h3>
            </div>
            {syncData?.activeSuspensions?.length ? (
              <ul className="space-y-1.5">
                {syncData.activeSuspensions.map((s) => (
                  <li key={s.suspensionId} className="rounded-lg border border-[#f5c2c7] bg-[#fff5f5] p-2.5">
                    <span className="font-semibold text-[#b42318]">
                      [{s.targetKind}] {s.targetId} ({s.environment})
                    </span>{' '}
                    · 單號 {s.ticketId} · {s.reason}
                    {s.reviewOverdue && <span className="ml-2 font-bold text-[#b42318]">（複核已逾期）</span>}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[#5a6d82]">目前無啟用中的緊急封鎖。</p>
            )}

            {canPropose && tenantId && (
              <div className="grid grid-cols-1 gap-2 border-t border-[#eaf0f5] pt-3 sm:grid-cols-5">
                <select
                  aria-label="封鎖對象類型"
                  value={suspTargetKind}
                  onChange={(e) => setSuspTargetKind(e.target.value as typeof suspTargetKind)}
                  className="h-8 rounded-md border border-[#c7d3dd] bg-white px-2 text-xs"
                >
                  <option value="ServiceSubscription">ServiceSubscription</option>
                  {session.isPlatformAdmin && <option value="Runtime">Runtime</option>}
                </select>
                <input
                  type="text"
                  placeholder="目標 ID"
                  value={suspTargetId}
                  onChange={(e) => setSuspTargetId(e.target.value)}
                  className="h-8 rounded-md border border-[#c7d3dd] px-2 text-xs"
                />
                <input
                  type="text"
                  placeholder="追蹤單號 (如 INC-101)"
                  value={suspTicket}
                  onChange={(e) => setSuspTicket(e.target.value)}
                  className="h-8 rounded-md border border-[#c7d3dd] px-2 text-xs"
                />
                <input
                  type="text"
                  placeholder="緊急封鎖事由"
                  value={suspReason}
                  onChange={(e) => setSuspReason(e.target.value)}
                  className="h-8 rounded-md border border-[#c7d3dd] px-2 text-xs"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSuspend()}
                  className="h-8 rounded-md bg-[#b42318] px-3 text-xs font-medium text-white hover:bg-[#912018] disabled:opacity-50"
                >
                  立即封鎖
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
