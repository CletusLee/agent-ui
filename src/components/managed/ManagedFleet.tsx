'use client'

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowRight, Database, Plus, RefreshCw, ShieldCheck, X } from 'lucide-react'
import {
  cpFetch,
  ManagedApiError,
  readCsrfToken,
  ROLE_LABELS,
  SENSITIVE_ACTION_LABELS,
  type ManagedRuntime,
  type ManagedRuntimeListResponse,
  type ManagedTeam,
  type RuntimeCheckReport,
  type RuntimeOptionsResponse
} from './api'

type Props = {
  isPlatformAdmin: boolean
  activeRuntimeId: string | null
  onSelectRuntime: (runtime: ManagedRuntime | null) => void
  onSessionExpired: () => void
}

function healthLabel(h: ManagedRuntime['health']): string {
  switch (h) {
    case 'available':
      return '可用'
    case 'offline':
      return '離線'
    case 'unauthorized':
      return '未授權'
    case 'missing_credential':
      return '缺少憑證'
    case 'disabled':
      return '停用'
    case 'error':
      return '錯誤'
    default:
      return '待檢查'
  }
}

function healthBadgeClass(h: ManagedRuntime['health']): string {
  if (h === 'available') return 'bg-[#e8f5f3] text-[#0f766e]'
  if (h === 'disabled') return 'bg-[#ecf1f5] text-[#5a6d82]'
  if (h === 'unchecked') return 'bg-[#edf2ff] text-[#224fc4]'
  return 'bg-[#fcf4e7] text-[#92500a]'
}

function stepStateLabel(s: string): string {
  if (s === 'ok') return '通過'
  if (s === 'unauthorized') return '權限不足'
  if (s === 'unknown') return '未知'
  if (s === 'skipped') return '未執行'
  return '失敗'
}

export default function ManagedFleet({
  isPlatformAdmin,
  activeRuntimeId,
  onSelectRuntime,
  onSessionExpired
}: Props) {
  const [listData, setListData] = useState<ManagedRuntimeListResponse | null>(null)
  const [teams, setTeams] = useState<ManagedTeam[]>([])
  const [options, setOptions] = useState<RuntimeOptionsResponse>({ endpoints: [], credentials: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)

  const [envFilter, setEnvFilter] = useState<string>('')
  const [search, setSearch] = useState<string>('')

  const [testingId, setTestingId] = useState<string | null>(null)
  const [reportDialog, setReportDialog] = useState<{ runtime: ManagedRuntime; report: RuntimeCheckReport } | null>(null)
  const [rightsDialog, setRightsDialog] = useState<ManagedRuntime | null>(null)
  const [editorDialog, setEditorDialog] = useState<{ mode: 'create' | 'edit'; runtime?: ManagedRuntime } | null>(null)
  const [confirmDialog, setConfirmDialog] = useState<{
    kind: 'toggle' | 'remove'
    runtime: ManagedRuntime
  } | null>(null)
  const [runDialog, setRunDialog] = useState<{
    runtime: ManagedRuntime
    workflows: { id: string; name: string }[]
    selectedWorkflowId: string
    message: string
    loading: boolean
    submitting: boolean
    result?: { runId?: string; status: string; detail?: string }
  } | null>(null)

  const activeIdRef = useRef<string | null>(activeRuntimeId)
  activeIdRef.current = activeRuntimeId

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3500)
  }, [])

  const loadAll = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const qs = new URLSearchParams()
      if (envFilter) qs.set('environment', envFilter)
      if (search.trim()) qs.set('q', search.trim())
      const queryStr = qs.toString() ? `?${qs.toString()}` : ''

      const [runtimesRes, teamsRes, optsRes] = await Promise.all([
        cpFetch<ManagedRuntimeListResponse>(`/runtimes${queryStr}`),
        cpFetch<{ items: ManagedTeam[] }>('/teams'),
        isPlatformAdmin
          ? cpFetch<RuntimeOptionsResponse>('/runtime-options')
          : Promise.resolve({ endpoints: [], credentials: [] })
      ])
      setListData(runtimesRes)
      setTeams(teamsRes.items)
      setOptions(optsRes)

      const cur = runtimesRes.items.find((r) => r.id === activeIdRef.current) ?? runtimesRes.items[0] ?? null
      onSelectRuntime(cur)
    } catch (err) {
      if (err instanceof ManagedApiError && err.status === 401 && err.source === 'platform') {
        onSessionExpired()
        return
      }
      setError('無法載入 AgentOS 清單，請稍後重試。')
    } finally {
      setLoading(false)
    }
  }, [envFilter, search, isPlatformAdmin, onSelectRuntime, onSessionExpired])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  const items = listData?.items ?? []
  const selected = items.find((r) => r.id === activeRuntimeId) ?? items[0] ?? null

  async function handleTest(runtime: ManagedRuntime) {
    setTestingId(runtime.id)
    const targetRev = runtime.revision
    try {
      const report = await cpFetch<RuntimeCheckReport>(`/runtimes/${runtime.id}/test`, {
        method: 'POST'
      })
      // MGD-06a: Only apply report if user hasn't switched away and revision matches.
      await loadAll()
      if (activeIdRef.current === runtime.id && report.revision === targetRev) {
        setReportDialog({ runtime: { ...runtime, health: report.health, version: report.version, checkedAt: report.checkedAt, lastCheckReport: report }, report })
      }
      showToast(`檢查完成 · ${healthLabel(report.health)}`)
    } catch (err) {
      if (err instanceof ManagedApiError && err.status === 401 && err.source === 'platform') {
        onSessionExpired()
        return
      }
      showToast('檢查連線失敗，請重試。')
    } finally {
      setTestingId(null)
    }
  }

  async function openRunDialog(runtime: ManagedRuntime) {
    setRunDialog({
      runtime,
      workflows: [],
      selectedWorkflowId: '',
      message: 'Health check run from Managed Control Plane',
      loading: true,
      submitting: false
    })
    try {
      const res = await fetch(`/api/control-plane/v1/runtimes/${runtime.id}/agentos/workflows`, {
        credentials: 'same-origin',
        cache: 'no-store'
      })
      if (res.status === 401) {
        const body = (await res.json().catch(() => ({}))) as { source?: string }
        if (body.source === 'platform') {
          onSessionExpired()
          return
        }
      }
      const list = res.ok ? ((await res.json().catch(() => [])) as { id?: string; workflow_id?: string; name?: string }[]) : []
      const normalized = Array.isArray(list)
        ? list
            .map((w) => ({ id: String(w.id ?? w.workflow_id ?? ''), name: String(w.name ?? w.id ?? w.workflow_id ?? '') }))
            .filter((w) => w.id)
        : []
      setRunDialog((prev) =>
        prev && prev.runtime.id === runtime.id
          ? {
              ...prev,
              workflows: normalized,
              selectedWorkflowId: normalized[0]?.id ?? '',
              loading: false
            }
          : prev
      )
    } catch {
      setRunDialog((prev) => (prev ? { ...prev, loading: false } : null))
    }
  }

  async function submitWorkflowRun(e: FormEvent) {
    e.preventDefault()
    if (!runDialog || !runDialog.selectedWorkflowId) return
    const { runtime, selectedWorkflowId, message } = runDialog
    setRunDialog((prev) => (prev ? { ...prev, submitting: true, result: undefined } : null))
    try {
      const headers = new Headers({
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Runtime-Revision': String(runtime.revision)
      })
      const csrf = readCsrfToken()
      if (csrf) headers.set('X-CSRF-Token', csrf)

      const formBody = new URLSearchParams({
        message,
        stream: 'false',
        background: 'false'
      }).toString()

      const resp = await fetch(
        `/api/control-plane/v1/runtimes/${runtime.id}/agentos/workflows/${encodeURIComponent(selectedWorkflowId)}/runs`,
        {
          method: 'POST',
          headers,
          body: formBody,
          credentials: 'same-origin',
          cache: 'no-store'
        }
      )

      if (resp.status === 401) {
        const errData = (await resp.json().catch(() => ({}))) as { source?: string }
        if (errData.source === 'platform') {
          onSessionExpired()
          return
        }
      }
      if (resp.status === 409) {
        setRunDialog((prev) =>
          prev
            ? {
                ...prev,
                submitting: false,
                result: { status: 'conflict', detail: '連線設定已變更，請關閉並重新確認後再執行。' }
              }
            : null
        )
        void loadAll()
        return
      }
      if (!resp.ok) {
        const errData = (await resp.json().catch(() => ({}))) as { code?: string }
        setRunDialog((prev) =>
          prev
            ? {
                ...prev,
                submitting: false,
                result: { status: 'error', detail: `執行被拒或失敗（${errData.code ?? `HTTP ${resp.status}`}）。` }
              }
            : null
        )
        return
      }
      const data = (await resp.json().catch(() => ({}))) as { run_id?: string; status?: string }
      setRunDialog((prev) =>
        prev
          ? {
              ...prev,
              submitting: false,
              result: {
                runId: data.run_id,
                status: data.status ?? 'accepted',
                detail: data.run_id ? `上游已受理，Run ID: ${data.run_id}` : '上游已受理執行請求。'
              }
            }
          : null
      )
      showToast('已送出工作流程執行')
    } catch {
      setRunDialog((prev) =>
        prev
          ? {
              ...prev,
              submitting: false,
              result: { status: 'error', detail: '送出逾時或網路中斷，系統不會自動重送。' }
            }
          : null
      )
    }
  }

  async function executeConfirm() {
    if (!confirmDialog) return
    const { kind, runtime } = confirmDialog
    try {
      if (kind === 'toggle') {
        await cpFetch(`/runtimes/${runtime.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            enabled: !runtime.enabled,
            expectedRevision: runtime.revision
          })
        })
        showToast(runtime.enabled ? `已停用 ${runtime.name}` : `已重新啟用 ${runtime.name}`)
      } else {
        await cpFetch(`/runtimes/${runtime.id}?expectedRevision=${runtime.revision}`, {
          method: 'DELETE'
        })
        showToast(`已移除登錄 ${runtime.name}（上游資料已保留）`)
      }
      setConfirmDialog(null)
      await loadAll()
    } catch (err) {
      if (err instanceof ManagedApiError && err.status === 409) {
        showToast('設定版本已變更（409），已重新載入最新狀態。')
        setConfirmDialog(null)
        await loadAll()
      } else if (err instanceof ManagedApiError && err.status === 401 && err.source === 'platform') {
        onSessionExpired()
      } else {
        showToast('操作失敗，請稍後重試。')
      }
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">AgentOS 管理</h1>
          <p className="mt-1 text-sm text-[#5a6d82]">
            僅顯示你獲授權存取的受控 AgentOS 連線與即時權限
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadAll()}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#c7d3dd] bg-white px-3 py-2 text-sm font-medium hover:bg-[#f2f5f9]"
          >
            <RefreshCw size={14} />
            重新整理
          </button>
          {isPlatformAdmin && (
            <button
              type="button"
              onClick={() => setEditorDialog({ mode: 'create' })}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#224fc4] px-3.5 py-2 text-sm font-semibold text-white hover:bg-[#1c41a8]"
            >
              <Plus size={15} />
              登錄 AgentOS
            </button>
          )}
        </div>
      </div>

      {/* KPI Tiles (MGD-08a: visible = available + needsCheck + disabled) */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-[#dbe3ea] bg-white p-4">
          <div className="text-xs text-[#5a6d82]">可見連線</div>
          <div className="mt-1 font-mono text-2xl font-bold" data-testid="kpi-visible">
            {listData?.summary.visible ?? 0}
          </div>
        </div>
        <div className="rounded-xl border border-[#dbe3ea] bg-white p-4">
          <div className="text-xs text-[#5a6d82]">可用</div>
          <div className="mt-1 font-mono text-2xl font-bold text-[#0f766e]" data-testid="kpi-available">
            {listData?.summary.available ?? 0}
          </div>
        </div>
        <div className="rounded-xl border border-[#dbe3ea] bg-white p-4">
          <div className="text-xs text-[#5a6d82]">需要檢查</div>
          <div className="mt-1 font-mono text-2xl font-bold text-[#92500a]" data-testid="kpi-needs-check">
            {listData?.summary.needsCheck ?? 0}
          </div>
        </div>
        <div className="rounded-xl border border-[#dbe3ea] bg-white p-4">
          <div className="text-xs text-[#5a6d82]">停用</div>
          <div className="mt-1 font-mono text-2xl font-bold text-[#5a6d82]" data-testid="kpi-disabled">
            {listData?.summary.disabled ?? 0}
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="搜尋連線名稱或團隊…"
          aria-label="搜尋連線名稱或團隊"
          className="h-9 w-full max-w-xs rounded-md border border-[#c7d3dd] bg-white px-3 text-sm"
        />
        <select
          value={envFilter}
          onChange={(e) => setEnvFilter(e.target.value)}
          aria-label="環境篩選"
          className="h-9 rounded-md border border-[#c7d3dd] bg-white px-3 text-sm"
        >
          <option value="">全部環境</option>
          <option value="DEV">DEV</option>
          <option value="UAT">UAT</option>
          <option value="PROD">PROD</option>
        </select>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-[#ebb7b9] bg-[#fdeceb] p-4 text-sm text-[#8c2228]">
          {error}
        </div>
      )}

      {loading && !listData ? (
        <div role="status" className="rounded-xl border border-[#dbe3ea] bg-white p-6 text-sm text-[#5a6d82]">
          載入受控連線中…
        </div>
      ) : items.length === 0 ? (
        <section className="rounded-xl border border-[#dbe3ea] bg-white p-6">
          <h2 className="text-base font-semibold">目前沒有可用的連線</h2>
          <p className="mt-1.5 text-sm text-[#5a6d82]">
            {isPlatformAdmin
              ? options.endpoints.length === 0
                ? '部署端尚未設定核准的 AgentOS 目的地清單（CONTROL_PLANE_RUNTIME_OPTIONS）。你仍可先管理帳號、團隊與角色綁定。'
                : '尚無已登錄的 AgentOS 連線。可點選右上角「登錄 AgentOS」新增第一台連線。'
              : '請向平台管理員或所屬團隊管理員申請存取權。'}
          </p>
        </section>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.45fr)_minmax(300px,1fr)]">
          {/* Runtime list */}
          <section className="overflow-hidden rounded-xl border border-[#dbe3ea] bg-white">
            <div className="flex items-center justify-between border-b border-[#eaf0f5] px-5 py-3.5">
              <div>
                <h2 className="text-sm font-semibold">連線清單</h2>
                <p className="text-xs text-[#5a6d82]">{items.length} 台 · 選取以同步標頭與詳情</p>
              </div>
            </div>
            <div className="divide-y divide-[#eaf0f5]">
              {items.map((rt) => {
                const isSelected = selected?.id === rt.id
                return (
                  <button
                    key={rt.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => onSelectRuntime(rt)}
                    className={`flex w-full items-center gap-3 px-4 py-4 text-left transition-colors ${
                      isSelected
                        ? 'bg-[#f1f6ff] shadow-[inset_3px_0_0_#224fc4]'
                        : 'hover:bg-[#f8fbff]'
                    }`}
                  >
                    <span className="hidden h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#edf2ff] text-[#224fc4] sm:flex">
                      <Database size={18} aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold text-[#172536]">{rt.name}</span>
                      <span className="mt-0.5 block truncate text-xs text-[#5a6d82]">
                        {rt.environment} · {rt.teamName} ·{' '}
                        {rt.conflict
                          ? '權限衝突（已拒絕）'
                          : rt.effectiveRoles.map((r) => ROLE_LABELS[r]).join(' / ')}
                      </span>
                    </span>
                    <span className={`shrink-0 rounded-md px-2.5 py-1 text-xs font-semibold ${healthBadgeClass(rt.health)}`}>
                      {healthLabel(rt.health)}
                    </span>
                    <ArrowRight size={14} className="shrink-0 text-[#5a6d82]" aria-hidden="true" />
                  </button>
                )
              })}
            </div>
          </section>

          {/* Runtime detail pane */}
          {selected && (
            <section className="rounded-xl border border-[#dbe3ea] bg-white">
              <div className="space-y-4 p-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="rounded-md bg-[#edf2ff] px-2.5 py-1 text-xs font-semibold text-[#224fc4]">
                    {selected.environment}
                  </span>
                  <span className="text-xs text-[#5a6d82]">目前選取工作區 · rev {selected.revision}</span>
                </div>

                <div>
                  <h2 className="text-lg font-bold">{selected.name}</h2>
                  <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-[#5a6d82]">
                    <span>AgentOS {selected.health === 'available' && selected.version ? selected.version : '—'}</span>
                    <span>
                      檢查時間 ·{' '}
                      {selected.checkedAt
                        ? new Date(selected.checkedAt).toLocaleTimeString('zh-TW', { hour12: false })
                        : '尚未檢查'}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {selected.effectiveRoles.map((role) => (
                    <span
                      key={role}
                      className="rounded-md bg-[#edf2ff] px-2.5 py-1 text-xs font-semibold text-[#224fc4]"
                    >
                      {ROLE_LABELS[role]}
                    </span>
                  ))}
                  <span className="text-xs text-[#36495e]">{selected.teamName}</span>
                </div>

                <div className="rounded-lg bg-[#eff4fa] p-3 text-xs leading-relaxed text-[#36495e]">
                  {selected.conflict
                    ? '偵測到同層級角色綁定衝突，系統已預設拒絕爭議動作，請聯絡管理員排除。'
                    : !selected.enabled
                      ? '此連線已停用，禁止新操作。'
                      : selected.health !== 'available'
                        ? `狀態為「${healthLabel(selected.health)}」。其他已授權的工作區仍可正常使用。`
                        : selected.allowedActions.includes('runtime.run')
                          ? '可查看摘要、執行 Agent 與 Workflow。'
                          : selected.effectiveRoles.includes('platform_admin')
                            ? '平台管理權限不含預設執行權；如需執行請另授 Developer／Operator 角色。'
                            : '僅可查看授權範圍內的去敏摘要，無法執行或讀取私人內容。'}
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={
                      !selected.enabled ||
                      !selected.allowedActions.includes('runtime.test') ||
                      testingId === selected.id
                    }
                    onClick={() => void handleTest(selected)}
                    className="rounded-md border border-[#c7d3dd] bg-white px-3.5 py-2 text-sm font-medium hover:bg-[#f2f5f9] disabled:opacity-40"
                  >
                    {testingId === selected.id ? '檢查中…' : '檢查連線'}
                  </button>
                  <button
                    type="button"
                    disabled={
                      !selected.enabled ||
                      selected.health !== 'available' ||
                      !selected.allowedActions.includes('runtime.run')
                    }
                    onClick={() => void openRunDialog(selected)}
                    className="rounded-md bg-[#224fc4] px-3.5 py-2 text-sm font-semibold text-white hover:bg-[#1c41a8] disabled:opacity-40"
                  >
                    執行工作流程
                  </button>
                </div>

                <div className="flex flex-wrap gap-2">
                  {selected.lastCheckReport && (
                    <button
                      type="button"
                      onClick={() =>
                        setReportDialog({ runtime: selected, report: selected.lastCheckReport! })
                      }
                      className="rounded-md border border-[#c7d3dd] bg-white px-3 py-1.5 text-xs font-medium hover:bg-[#f2f5f9]"
                    >
                      查看檢查結果
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setRightsDialog(selected)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[#c7d3dd] bg-white px-3 py-1.5 text-xs font-medium hover:bg-[#f2f5f9]"
                  >
                    <ShieldCheck size={14} />
                    查看我的操作權限
                  </button>
                </div>
              </div>

              {isPlatformAdmin && (
                <div className="flex flex-wrap items-center gap-2 border-t border-[#eaf0f5] px-5 py-3.5">
                  <button
                    type="button"
                    onClick={() => setEditorDialog({ mode: 'edit', runtime: selected })}
                    className="rounded-md border border-[#c7d3dd] bg-white px-3 py-1.5 text-xs font-medium hover:bg-[#f2f5f9]"
                  >
                    編輯
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDialog({ kind: 'toggle', runtime: selected })}
                    className="rounded-md border border-[#c7d3dd] bg-white px-3 py-1.5 text-xs font-medium hover:bg-[#f2f5f9]"
                  >
                    {selected.enabled ? '停用' : '啟用'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDialog({ kind: 'remove', runtime: selected })}
                    className="rounded-md border border-[#ebb7b9] bg-white px-3 py-1.5 text-xs font-medium text-[#b22e35] hover:bg-[#fdeceb]"
                  >
                    移除
                  </button>
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {/* 3-Step Check Report Dialog (MGD-07b) */}
      {reportDialog && (
        <Modal title={`檢查結果 · ${reportDialog.runtime.name}`} onClose={() => setReportDialog(null)}>
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className={`rounded-md px-2.5 py-1 text-xs font-semibold ${healthBadgeClass(reportDialog.report.health)}`}>
                {healthLabel(reportDialog.report.health)}
              </span>
              <span className="font-mono text-xs text-[#5a6d82]">
                {new Date(reportDialog.report.checkedAt).toLocaleString('zh-TW', { hour12: false })}
              </span>
            </div>
            <div className="divide-y divide-[#eaf0f5] rounded-lg border border-[#dbe3ea]">
              {reportDialog.report.checks.map((c) => (
                <div key={c.step} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                  <div>
                    <div className="font-semibold">
                      {c.step === 'health'
                        ? '健康狀態 /health'
                        : c.step === 'info'
                          ? '版本 /info'
                          : '設定讀取 /config'}
                    </div>
                    <div className="text-xs text-[#5a6d82]">{c.reason}</div>
                  </div>
                  <span className="shrink-0 font-mono text-xs font-semibold">
                    {stepStateLabel(c.state)}
                  </span>
                </div>
              ))}
            </div>
            <p className="text-xs text-[#5a6d82]">此檢查不含模型執行或選配外部服務。</p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  const rt = reportDialog.runtime
                  setReportDialog(null)
                  void handleTest(rt)
                }}
                className="rounded-md border border-[#c7d3dd] bg-white px-3 py-1.5 text-xs font-semibold"
              >
                重新檢查
              </button>
              <button
                type="button"
                onClick={() => setReportDialog(null)}
                className="rounded-md bg-[#224fc4] px-3 py-1.5 text-xs font-semibold text-white"
              >
                關閉
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* My Effective Permissions Dialog (MGD-08a) */}
      {rightsDialog && (
        <Modal title="我的操作權限" onClose={() => setRightsDialog(null)}>
          <div className="space-y-3">
            <p className="text-sm font-medium">
              {rightsDialog.name} · {rightsDialog.environment} ·{' '}
              {rightsDialog.effectiveRoles.map((r) => ROLE_LABELS[r]).join(' / ') || '無角色'}
            </p>
            <div className="max-h-[55vh] divide-y divide-[#eaf0f5] overflow-y-auto rounded-lg border border-[#dbe3ea]">
              {[
                { key: 'runtime.read', label: '讀取摘要' },
                { key: 'runtime.test', label: '檢查連線' },
                { key: 'runtime.run', label: '執行 Agent／Workflow' },
                { key: 'runtime.cancel.team', label: '取消其他成員的 Run' },
                { key: 'runtime.schedule.manage', label: '管理排程' },
                { key: 'runtime.queue.manage', label: '管理 Queue' },
                { key: 'secret.read', label: '讀取憑證明文（永不開放）' },
                ...SENSITIVE_ACTION_LABELS
              ].map((item) => {
                const allowed = rightsDialog.allowedActions.includes(item.key)
                return (
                  <div key={item.key} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                    <span>{item.label}</span>
                    <span
                      className={`rounded-md px-2 py-0.5 text-xs font-semibold ${
                        allowed ? 'bg-[#e8f5f3] text-[#0f766e]' : 'bg-[#ecf1f5] text-[#5a6d82]'
                      }`}
                    >
                      {allowed ? '允許' : '未授權'}
                    </span>
                  </div>
                )
              })}
            </div>
          </div>
        </Modal>
      )}

      {/* Workflow Run Confirmation Dialog (MGD-07b) */}
      {runDialog && (
        <Modal title="確認執行工作流程" onClose={() => setRunDialog(null)}>
          <form onSubmit={submitWorkflowRun} className="space-y-4">
            <div className="rounded-lg bg-[#eff4fa] p-3 text-xs text-[#36495e]">
              目標主機：<strong>{runDialog.runtime.name}</strong> · 環境：
              <strong>{runDialog.runtime.environment}</strong> · rev {runDialog.runtime.revision}
            </div>
            {runDialog.loading ? (
              <p className="text-sm text-[#5a6d82]">讀取上游 Workflow 清單中…</p>
            ) : runDialog.workflows.length === 0 ? (
              <p className="text-sm text-[#5a6d82]">此 AgentOS 目前未回傳可執行的 Workflow。</p>
            ) : (
              <>
                <label className="block space-y-1 text-sm font-semibold">
                  <span>選擇 Workflow</span>
                  <select
                    value={runDialog.selectedWorkflowId}
                    onChange={(e) =>
                      setRunDialog((p) => (p ? { ...p, selectedWorkflowId: e.target.value } : null))
                    }
                    className="h-9 w-full rounded-md border border-[#c7d3dd] bg-white px-3 text-sm font-normal"
                  >
                    {runDialog.workflows.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name} ({w.id})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1 text-sm font-semibold">
                  <span>執行訊息</span>
                  <input
                    type="text"
                    required
                    value={runDialog.message}
                    onChange={(e) =>
                      setRunDialog((p) => (p ? { ...p, message: e.target.value } : null))
                    }
                    className="h-9 w-full rounded-md border border-[#c7d3dd] bg-white px-3 text-sm font-normal"
                  />
                </label>
              </>
            )}

            {runDialog.result && (
              <div
                role="status"
                className={`rounded-lg p-3 text-xs ${
                  runDialog.result.status === 'error' || runDialog.result.status === 'conflict'
                    ? 'bg-[#fdeceb] text-[#8c2228]'
                    : 'bg-[#e3f4ec] text-[#166547]'
                }`}
              >
                {runDialog.result.detail}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRunDialog(null)}
                className="rounded-md border border-[#c7d3dd] bg-white px-3.5 py-2 text-sm font-medium"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={runDialog.loading || runDialog.submitting || !runDialog.selectedWorkflowId}
                className="rounded-md bg-[#224fc4] px-3.5 py-2 text-sm font-semibold text-white hover:bg-[#1c41a8] disabled:opacity-40"
              >
                {runDialog.submitting ? '送出中…' : '確認送出執行'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* Disable / Remove Confirmation Dialog (MGD-06a) */}
      {confirmDialog && (
        <Modal
          title={confirmDialog.kind === 'remove' ? '移除 AgentOS 登錄' : confirmDialog.runtime.enabled ? '停用連線' : '重新啟用連線'}
          onClose={() => setConfirmDialog(null)}
        >
          <div className="space-y-4 text-sm">
            <p>
              對象：<strong>{confirmDialog.runtime.name}</strong>（{confirmDialog.runtime.environment}）
            </p>
            {confirmDialog.kind === 'remove' ? (
              <p className="text-[#5a6d82]">
                只移除平台登錄資料與對應綁定，<strong>不會刪除上游 AgentOS 的任何資料</strong>。
              </p>
            ) : (
              <p className="text-[#5a6d82]">
                {confirmDialog.runtime.enabled
                  ? '停用後將禁止所有新操作，且統計將歸入停用。'
                  : '重新啟用後將清除舊檢查時間，需重新檢查連線。'}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDialog(null)}
                className="rounded-md border border-[#c7d3dd] bg-white px-3.5 py-2 text-sm font-medium"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void executeConfirm()}
                className={`rounded-md px-3.5 py-2 text-sm font-semibold text-white ${
                  confirmDialog.kind === 'remove' ? 'bg-[#b22e35] hover:bg-[#93242a]' : 'bg-[#224fc4] hover:bg-[#1c41a8]'
                }`}
              >
                {confirmDialog.kind === 'remove' ? '確認移除' : '確認'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Create / Edit Runtime Dialog (MGD-06a) */}
      {editorDialog && (
        <RuntimeEditorModal
          mode={editorDialog.mode}
          runtime={editorDialog.runtime}
          teams={teams}
          options={options}
          onClose={() => setEditorDialog(null)}
          onSaved={async (msg) => {
            setEditorDialog(null)
            showToast(msg)
            await loadAll()
          }}
          onSessionExpired={onSessionExpired}
        />
      )}

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 right-5 z-50 rounded-lg bg-[#142332] px-4 py-2.5 text-xs font-medium text-white shadow-lg"
        >
          {toast}
        </div>
      )}
    </div>
  )
}

function Modal({
  title,
  onClose,
  children
}: {
  title: string
  onClose: () => void
  children: React.ReactNode
}) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#142332]/45 p-4"
    >
      <div className="w-full max-w-lg rounded-xl border border-[#dbe3ea] bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-[#eaf0f5] px-5 py-3.5">
          <h2 className="text-base font-bold">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉視窗"
            className="rounded-md p-1 text-[#5a6d82] hover:bg-[#ecf1f5]"
          >
            <X size={16} />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  )
}

function RuntimeEditorModal({
  mode,
  runtime,
  teams,
  options,
  onClose,
  onSaved,
  onSessionExpired
}: {
  mode: 'create' | 'edit'
  runtime?: ManagedRuntime
  teams: ManagedTeam[]
  options: RuntimeOptionsResponse
  onClose: () => void
  onSaved: (msg: string) => Promise<void>
  onSessionExpired: () => void
}) {
  const [name, setName] = useState(runtime?.name ?? '')
  const [environment, setEnvironment] = useState<'DEV' | 'UAT' | 'PROD'>(runtime?.environment ?? 'DEV')
  const [teamId, setTeamId] = useState(runtime?.teamId ?? teams[0]?.id ?? '')
  const [endpointId, setEndpointId] = useState(runtime?.endpointId ?? options.endpoints[0]?.id ?? '')
  const [credentialMode, setCredentialMode] = useState<'service_account' | 'per_team'>(
    runtime?.credentialMode ?? 'service_account'
  )
  const [credentialId, setCredentialId] = useState(
    runtime?.credentialId ?? options.credentials[0]?.id ?? ''
  )
  const [teamCredentialId, setTeamCredentialId] = useState(
    (runtime?.teamId && runtime.teamCredentials?.[runtime.teamId]) || options.credentials[0]?.id || ''
  )
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (submitting) return
    setError(null)
    setSubmitting(true)
    try {
      const payload = {
        name: name.trim(),
        environment,
        teamId,
        endpointId,
        credentialMode,
        credentialId: credentialMode === 'service_account' ? credentialId || null : null,
        teamCredentials:
          credentialMode === 'per_team' && teamId && teamCredentialId
            ? { [teamId]: teamCredentialId }
            : {},
        ...(mode === 'edit' && runtime ? { expectedRevision: runtime.revision } : {})
      }
      if (mode === 'create') {
        await cpFetch('/runtimes', { method: 'POST', body: JSON.stringify(payload) })
        await onSaved(`已登錄 ${payload.name}`)
      } else if (runtime) {
        await cpFetch(`/runtimes/${runtime.id}`, { method: 'PATCH', body: JSON.stringify(payload) })
        await onSaved(`已更新 ${payload.name}`)
      }
    } catch (err) {
      if (err instanceof ManagedApiError) {
        if (err.status === 401 && err.source === 'platform') {
          onSessionExpired()
          return
        }
        if (err.status === 409) {
          setError(err.code === 'revision_conflict' ? '設定版本衝突（409），請關閉視窗重新載入。' : '此名稱已存在。')
        } else {
          setError(`儲存失敗（${err.code}）。`)
        }
      } else {
        setError('儲存失敗，請稍後重試。')
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal title={mode === 'create' ? '登錄 AgentOS' : `編輯連線 · ${runtime?.name}`} onClose={onClose}>
      {options.endpoints.length === 0 ? (
        <div className="space-y-3 text-sm text-[#5a6d82]">
          <p>部署端尚未設定任何核准的目的地參照（CONTROL_PLANE_RUNTIME_OPTIONS）。</p>
          <p>請先由維運人員在伺服器端設定核准的目的地與憑證參照。</p>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          <label className="block space-y-1 text-sm font-semibold">
            <span>顯示名稱</span>
            <input
              type="text"
              required
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如 Factory DEV"
              className="h-9 w-full rounded-md border border-[#c7d3dd] bg-white px-3 text-sm font-normal"
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1 text-sm font-semibold">
              <span>環境</span>
              <select
                value={environment}
                onChange={(e) => setEnvironment(e.target.value as 'DEV' | 'UAT' | 'PROD')}
                className="h-9 w-full rounded-md border border-[#c7d3dd] bg-white px-3 text-sm font-normal"
              >
                <option value="DEV">DEV</option>
                <option value="UAT">UAT</option>
                <option value="PROD">PROD</option>
              </select>
            </label>
            <label className="block space-y-1 text-sm font-semibold">
              <span>負責團隊</span>
              <select
                value={teamId}
                onChange={(e) => setTeamId(e.target.value)}
                required
                className="h-9 w-full rounded-md border border-[#c7d3dd] bg-white px-3 text-sm font-normal"
              >
                {teams.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="block space-y-1 text-sm font-semibold">
            <span>核准的服務端目的地</span>
            <select
              value={endpointId}
              onChange={(e) => setEndpointId(e.target.value)}
              className="h-9 w-full rounded-md border border-[#c7d3dd] bg-white px-3 text-sm font-normal"
            >
              {options.endpoints.map((ep) => (
                <option key={ep.id} value={ep.id}>
                  {ep.label} ({ep.id})
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1 text-sm font-semibold">
            <span>憑證模式</span>
            <select
              value={credentialMode}
              onChange={(e) => setCredentialMode(e.target.value as 'service_account' | 'per_team')}
              className="h-9 w-full rounded-md border border-[#c7d3dd] bg-white px-3 text-sm font-normal"
            >
              <option value="service_account">服務帳號（共用憑證）</option>
              <option value="per_team">依團隊憑證</option>
            </select>
          </label>
          <label className="block space-y-1 text-sm font-semibold">
            <span>{credentialMode === 'service_account' ? '核准的憑證參照' : '此團隊的憑證參照'}</span>
            <select
              value={credentialMode === 'service_account' ? credentialId : teamCredentialId}
              onChange={(e) =>
                credentialMode === 'service_account'
                  ? setCredentialId(e.target.value)
                  : setTeamCredentialId(e.target.value)
              }
              className="h-9 w-full rounded-md border border-[#c7d3dd] bg-white px-3 text-sm font-normal"
            >
              <option value="">（未綁定憑證）</option>
              {options.credentials.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label} ({c.id})
                </option>
              ))}
            </select>
          </label>

          {error && (
            <div role="alert" className="text-xs text-[#b22e35]">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-[#c7d3dd] bg-white px-3.5 py-2 text-sm font-medium"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-md bg-[#224fc4] px-3.5 py-2 text-sm font-semibold text-white hover:bg-[#1c41a8] disabled:opacity-40"
            >
              {submitting ? '儲存中…' : '儲存'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  )
}
