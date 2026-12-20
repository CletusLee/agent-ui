'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { ArrowRight, Clock, Database, Plus, RefreshCw, ShieldCheck, X } from 'lucide-react'
import {
  isFaultHealth,
  loadFleetPrefs,
  MAX_PINNED,
  saveFleetPrefs,
  togglePinnedId,
  type FleetGroupBy,
  type FleetSortBy,
  type FleetUserPrefs,
  type FleetViewMode
} from '@/control/fleetPrefs'
import { ManagedTenantSelector, useManaged } from './ManagedContext'
import {
  cpFetch,
  ManagedApiError,
  readCsrfToken,
  ROLE_LABELS,
  SENSITIVE_ACTION_LABELS,
  type FleetSummaryItem,
  type FleetSummaryResponse,
  type ManagedRuntime,
  type ManagedRuntimeListResponse,
  type ManagedTeam,
  type RuntimeCheckReport,
  type RuntimeOptionsResponse
} from './api'

type Props = {
  isPlatformAdmin: boolean
  managedConfig: boolean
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

function healthDotClass(h: ManagedRuntime['health']): string {
  if (h === 'available') return 'bg-[#0f766e]'
  if (h === 'disabled') return 'bg-[#94a3b8]'
  if (h === 'unchecked') return 'bg-[#224fc4]'
  return 'bg-[#b22e35]'
}

function envBadgeClass(env: ManagedRuntime['environment']): string {
  if (env === 'PROD') return 'bg-[#fdeceb] text-[#b22e35]'
  if (env === 'UAT') return 'bg-[#fcf4e7] text-[#92500a]'
  return 'bg-[#edf2ff] text-[#224fc4]'
}

function formatApprovals(item?: FleetSummaryItem): string {
  if (!item) return '—'
  const a = item.ops.approvals
  if (a.status === 'available' && a.pendingCount !== null) return String(a.pendingCount)
  if (a.status === 'not_configured' || a.status === 'unsupported') return '未啟用'
  if (a.status === 'restricted') return '受限'
  return '—'
}

function formatQueue(item?: FleetSummaryItem, includeAge = false): string {
  if (!item) return '—'
  const q = item.ops.queue
  if (q.status === 'available' && q.queuedCount !== null) {
    if (includeAge && q.queuedCount > 0 && q.oldestAgeSeconds != null) {
      return `${q.queuedCount} (${q.oldestAgeSeconds}s)`
    }
    return String(q.queuedCount)
  }
  if (q.status === 'not_configured' || q.status === 'unsupported') return '未啟用'
  if (q.status === 'restricted') return '受限'
  return '—'
}

function formatCheckedTime(checkedAt: string | null): string {
  if (!checkedAt) return '尚未檢查'
  const d = new Date(checkedAt)
  if (Number.isNaN(d.getTime())) return '尚未檢查'
  return d.toLocaleTimeString('zh-TW', { hour12: false })
}

function groupRuntimes(
  list: ManagedRuntime[],
  groupBy: FleetGroupBy
): { key: string; items: ManagedRuntime[] }[] {
  if (groupBy === 'none') return [{ key: '__all__', items: list }]
  const map = new Map<string, ManagedRuntime[]>()
  for (const rt of list) {
    const key = groupBy === 'environment' ? rt.environment : rt.teamName || rt.teamId
    const arr = map.get(key)
    if (arr) arr.push(rt)
    else map.set(key, [rt])
  }
  return Array.from(map.entries()).map(([key, items]) => ({ key, items }))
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
  managedConfig,
  activeRuntimeId,
  onSelectRuntime,
  onSessionExpired
}: Props) {
  const { session } = useManaged()
  const userId = session?.user?.id ?? null
  const prefScope = useMemo(() => (userId ? (`managed:${userId}` as const) : null), [userId])

  const [prefs, setPrefs] = useState<FleetUserPrefs>(() =>
    prefScope
      ? loadFleetPrefs(prefScope)
      : { pinnedIds: [], recentIds: [], viewMode: 'split', groupBy: 'none', sortBy: 'fault_first' }
  )

  useEffect(() => {
    if (!prefScope) {
      setPrefs({ pinnedIds: [], recentIds: [], viewMode: 'split', groupBy: 'none', sortBy: 'fault_first' })
      return
    }
    setPrefs(loadFleetPrefs(prefScope))
  }, [prefScope])

  const updatePrefs = useCallback(
    (updater: (prev: FleetUserPrefs) => FleetUserPrefs) => {
      setPrefs((prev) => {
        const next = updater(prev)
        if (prefScope) saveFleetPrefs(prefScope, next)
        return next
      })
    },
    [prefScope]
  )

  const [listData, setListData] = useState<ManagedRuntimeListResponse | null>(null)
  const [fleetSummary, setFleetSummary] = useState<FleetSummaryResponse | null>(null)
  const [teams, setTeams] = useState<ManagedTeam[]>([])
  const [options, setOptions] = useState<RuntimeOptionsResponse>({ endpoints: [], credentials: [] })
  const [loading, setLoading] = useState(true)
  const [refreshingAll, setRefreshingAll] = useState(false)
  const [autoRefresh, setAutoRefresh] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)

  const [envFilter, setEnvFilter] = useState<string>('')
  const [teamFilter, setTeamFilter] = useState<string>('')
  const [healthFilter, setHealthFilter] = useState<string>('')
  const [search, setSearch] = useState<string>('')
  const [page, setPage] = useState<number>(1)
  const [pageSize, setPageSize] = useState<25 | 50>(25)
  const [selectedId, setSelectedId] = useState<string | null>(activeRuntimeId)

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
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useEffect(() => {
    if (activeRuntimeId) setSelectedId(activeRuntimeId)
  }, [activeRuntimeId])

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3500)
  }, [])

  const loadFleetSummary = useCallback(async () => {
    try {
      const qs = new URLSearchParams()
      if (envFilter) qs.set('environment', envFilter)
      if (teamFilter) qs.set('teamId', teamFilter)
      const queryStr = qs.toString() ? `?${qs.toString()}` : ''
      const summary = await cpFetch<FleetSummaryResponse>(`/fleet/summary${queryStr}`)
      setFleetSummary(summary)
    } catch (err) {
      if (err instanceof ManagedApiError && err.status === 401 && err.source === 'platform') {
        onSessionExpired()
      }
      // Non-blocking: keep /runtimes working cleanly if /fleet/summary fails or is unavailable
    }
  }, [envFilter, teamFilter, onSessionExpired])

  const loadAll = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!opts?.silent) setLoading(true)
      setError(null)
      try {
        const qs = new URLSearchParams()
        qs.set('page', String(page))
        qs.set('pageSize', String(pageSize))
        qs.set('sort', prefs.sortBy)
        if (envFilter) qs.set('environment', envFilter)
        if (teamFilter) qs.set('teamId', teamFilter)
        if (healthFilter) qs.set('health', healthFilter)
        if (search.trim()) qs.set('q', search.trim())

        const [runtimesRes, teamsRes, optsRes] = await Promise.all([
          cpFetch<ManagedRuntimeListResponse>(`/runtimes?${qs.toString()}`),
          cpFetch<{ items: ManagedTeam[] }>('/teams'),
          isPlatformAdmin
            ? cpFetch<RuntimeOptionsResponse>('/runtime-options')
            : Promise.resolve({ endpoints: [], credentials: [] })
        ])
        // A tenant switch remounts this view. Never activate a late result from the previous tenant.
        if (!mounted.current) return
        setListData(runtimesRes)
        setTeams(teamsRes.items)
        setOptions(optsRes)

        const matchedActive = runtimesRes.items.find((r) => r.id === activeIdRef.current)
        if (matchedActive) {
          onSelectRuntime(matchedActive)
        } else if (!activeIdRef.current && runtimesRes.items[0]) {
          onSelectRuntime(runtimesRes.items[0])
        }
      } catch (err) {
        if (err instanceof ManagedApiError && err.status === 401 && err.source === 'platform') {
          onSessionExpired()
          return
        }
        setError('無法載入 AgentOS 清單，請稍後重試。')
      } finally {
        if (!opts?.silent) setLoading(false)
      }
    },
    [
      page,
      pageSize,
      prefs.sortBy,
      envFilter,
      teamFilter,
      healthFilter,
      search,
      isPlatformAdmin,
      onSelectRuntime,
      onSessionExpired
    ]
  )

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  useEffect(() => {
    void loadFleetSummary()
  }, [loadFleetSummary])

  // FLT-04: Opt-in foreground auto-refresh (30s), paused when tab is hidden or offline
  useEffect(() => {
    if (!autoRefresh) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return
      void loadAll({ silent: true })
      void loadFleetSummary()
    }, 30_000)
    return () => window.clearInterval(timer)
  }, [autoRefresh, loadAll, loadFleetSummary])

  const items = useMemo(() => listData?.items ?? [], [listData?.items])
  const selected =
    items.find((r) => r.id === selectedId) ??
    items.find((r) => r.id === activeRuntimeId) ??
    items[0] ??
    null

  const fleetMap = useMemo(() => {
    const map = new Map<string, FleetSummaryItem>()
    if (fleetSummary?.items) {
      for (const item of fleetSummary.items) {
        map.set(item.runtimeId, item)
      }
    }
    return map
  }, [fleetSummary])

  const pinnedSet = useMemo(() => new Set(prefs.pinnedIds), [prefs.pinnedIds])

  const totalItems = listData?.pagination?.totalItems ?? listData?.summary.visible ?? items.length
  const currentPage = listData?.pagination?.page ?? page
  const totalPages = listData?.pagination?.totalPages ?? Math.max(1, Math.ceil(totalItems / pageSize))
  const rangeStart = totalItems === 0 ? 0 : (currentPage - 1) * pageSize + 1
  const rangeEnd = Math.min(totalItems, (currentPage - 1) * pageSize + items.length)
  const hasActiveFilters = Boolean(envFilter || teamFilter || healthFilter || search.trim())

  const handleTogglePin = useCallback(
    (runtimeId: string) => {
      const res = togglePinnedId(prefs.pinnedIds, runtimeId)
      if (res.limitReached) {
        showToast(`最多可釘選 ${MAX_PINNED} 台常用 AgentOS`)
        return
      }
      updatePrefs((prev) => ({ ...prev, pinnedIds: res.pinnedIds }))
      showToast(res.pinned ? '已釘選至切換器頂部' : '已取消釘選')
    },
    [prefs.pinnedIds, updatePrefs, showToast]
  )

  const handleSelectRow = useCallback(
    (rt: ManagedRuntime) => {
      setSelectedId(rt.id)
      onSelectRuntime(rt)
    },
    [onSelectRuntime]
  )

  async function handleRefreshAll() {
    if (refreshingAll) return
    setRefreshingAll(true)
    try {
      const body: Record<string, string> = {}
      if (envFilter) body.environment = envFilter
      if (teamFilter) body.teamId = teamFilter
      const res = await cpFetch<FleetSummaryResponse>('/fleet/refresh', {
        method: 'POST',
        body: JSON.stringify(body)
      })
      if (res && typeof res === 'object' && 'totals' in res && Array.isArray(res.items)) {
        setFleetSummary(res)
      } else {
        void loadFleetSummary()
      }
      await loadAll({ silent: true })
      showToast('已完成多機狀態刷新')
    } catch (err) {
      if (err instanceof ManagedApiError) {
        if (err.status === 401 && err.source === 'platform') {
          onSessionExpired()
          return
        }
        if (err.status === 429) {
          showToast(`刷新過於頻繁，請於 ${err.retryAfterSec ?? 10} 秒後再試。`)
          return
        }
      }
      showToast('刷新全部狀態失敗，請稍後重試。')
    } finally {
      setRefreshingAll(false)
    }
  }

  async function handleTest(runtime: ManagedRuntime) {
    setTestingId(runtime.id)
    const targetRev = runtime.revision
    try {
      const report = await cpFetch<RuntimeCheckReport>(`/runtimes/${runtime.id}/test`, {
        method: 'POST'
      })
      // MGD-06a: Only apply report if user hasn't switched away and revision matches.
      await loadAll()
      void loadFleetSummary()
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

  const groupedItems = useMemo(() => groupRuntimes(items, prefs.groupBy), [items, prefs.groupBy])

  const renderPaginationBar = () => (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#eaf0f5] bg-[#f8fafc] px-4 py-2.5 text-xs text-[#5a6d82]">
      <span>
        第 <strong className="font-mono text-[#172536]">{rangeStart}–{rangeEnd}</strong> 台，共{' '}
        <strong className="font-mono text-[#172536]">{totalItems}</strong> 台（第{' '}
        <span className="font-mono">{currentPage} / {totalPages}</span> 頁）
      </span>
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex items-center gap-1.5">
          <span>每頁</span>
          <select
            value={pageSize}
            onChange={(e) => {
              const nextSize = Number(e.target.value) === 50 ? 50 : 25
              setPageSize(nextSize)
              setPage(1)
            }}
            aria-label="每頁顯示筆數"
            className="h-7 rounded-md border border-[#c7d3dd] bg-white px-2 text-xs text-[#172536]"
          >
            <option value={25}>25 台</option>
            <option value={50}>50 台</option>
          </select>
        </label>
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={currentPage <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="rounded-md border border-[#c7d3dd] bg-white px-2.5 py-1 text-xs font-medium text-[#172536] hover:bg-[#f2f5f9] disabled:opacity-40"
          >
            ← 上一頁
          </button>
          <button
            type="button"
            disabled={currentPage >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            className="rounded-md border border-[#c7d3dd] bg-white px-2.5 py-1 text-xs font-medium text-[#172536] hover:bg-[#f2f5f9] disabled:opacity-40"
          >
            下一頁 →
          </button>
        </div>
      </div>
    </div>
  )

  const renderGroupSummary = (groupKey: string, groupItems: ManagedRuntime[]) => {
    const faultCount = groupItems.filter((r) => isFaultHealth(r.health)).length
    const uncheckedCount = groupItems.filter((r) => r.health === 'unchecked').length
    return (
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 bg-[#f5f8fc] px-4 py-2 text-xs font-semibold text-[#172536] hover:bg-[#edf2f8]">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate">{groupKey}</span>
          <span className="shrink-0 font-mono text-[11px] font-medium text-[#5a6d82]">
            {groupItems.length} 台
          </span>
        </span>
        <span className="shrink-0">
          {faultCount > 0 ? (
            <span className="rounded-md bg-[#fdeceb] px-2 py-0.5 text-[11px] font-semibold text-[#b22e35]">
              {faultCount} 台異常
            </span>
          ) : uncheckedCount > 0 ? (
            <span className="rounded-md bg-[#edf2ff] px-2 py-0.5 text-[11px] font-semibold text-[#224fc4]">
              {uncheckedCount} 台待查
            </span>
          ) : (
            <span className="rounded-md bg-[#e8f5f3] px-2 py-0.5 text-[11px] font-semibold text-[#0f766e]">
              全部正常
            </span>
          )}
        </span>
      </summary>
    )
  }

  const selectedFleetItem = selected ? fleetMap.get(selected.id) : undefined
  const approvalsTotals = fleetSummary?.totals.pendingApprovals
  const queueTotals = fleetSummary?.totals.queuedJobs
  const authorizedEnabled = fleetSummary?.totals.authorizedEnabled ?? 0

  return (
    <div className="min-w-0 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight">AgentOS 管理</h1>
          <p className="mt-1 text-sm text-[#5a6d82]">
            僅顯示你獲授權存取的受控 AgentOS 連線與即時權限
            {fleetSummary?.generatedAt && (
              <span className="ml-2 font-mono text-xs text-[#6d7f93]">
                · 聚合時間 {formatCheckedTime(fleetSummary.generatedAt)}
              </span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={refreshingAll}
            onClick={() => void handleRefreshAll()}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#c7d3dd] bg-white px-3 py-2 text-sm font-medium text-[#172536] hover:bg-[#f2f5f9] disabled:opacity-50"
          >
            <RefreshCw size={14} className={refreshingAll ? 'animate-spin' : ''} />
            {refreshingAll ? '刷新中…' : '刷新全部狀態'}
          </button>
          <button
            type="button"
            aria-pressed={autoRefresh}
            onClick={() => setAutoRefresh((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-2 text-sm font-medium transition-colors ${
              autoRefresh
                ? 'border-[#224fc4] bg-[#edf2ff] text-[#224fc4]'
                : 'border-[#c7d3dd] bg-white text-[#172536] hover:bg-[#f2f5f9]'
            }`}
            title="前景分頁每 30 秒自動刷新；切換分頁或離線時自動暫停"
          >
            <Clock size={14} />
            <span>前景自動刷新 (30s)：{autoRefresh ? '開' : '關'}</span>
          </button>
          {isPlatformAdmin && !managedConfig && (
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

      {/* KPI Tiles (MGD-08a: visible = available + needsCheck + disabled; FLT-04: approvals & queue separate) */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <div className="min-w-0 rounded-xl border border-[#dbe3ea] bg-white p-4">
          <div className="truncate text-xs text-[#5a6d82]">可見連線</div>
          <div className="mt-1 font-mono text-2xl font-bold" data-testid="kpi-visible">
            {listData?.summary.visible ?? 0}
          </div>
        </div>
        <div className="min-w-0 rounded-xl border border-[#dbe3ea] bg-white p-4">
          <div className="truncate text-xs text-[#5a6d82]">可用</div>
          <div className="mt-1 font-mono text-2xl font-bold text-[#0f766e]" data-testid="kpi-available">
            {listData?.summary.available ?? 0}
          </div>
        </div>
        <div className="min-w-0 rounded-xl border border-[#dbe3ea] bg-white p-4">
          <div className="truncate text-xs text-[#5a6d82]">需要檢查</div>
          <div className="mt-1 font-mono text-2xl font-bold text-[#92500a]" data-testid="kpi-needs-check">
            {listData?.summary.needsCheck ?? 0}
          </div>
        </div>
        <div className="min-w-0 rounded-xl border border-[#dbe3ea] bg-white p-4">
          <div className="truncate text-xs text-[#5a6d82]">停用</div>
          <div className="mt-1 font-mono text-2xl font-bold text-[#5a6d82]" data-testid="kpi-disabled">
            {listData?.summary.disabled ?? 0}
          </div>
        </div>
        <div className="min-w-0 rounded-xl border border-[#dbe3ea] bg-white p-4">
          <div className="truncate text-xs text-[#5a6d82]">待審總數</div>
          <div className="mt-1 font-mono text-2xl font-bold text-[#224fc4]" data-testid="kpi-approvals">
            {approvalsTotals && approvalsTotals.count !== null ? approvalsTotals.count : '—'}
          </div>
          <div className="mt-1 truncate text-[11px] text-[#5a6d82]">
            {approvalsTotals
              ? `${approvalsTotals.reportedRuntimes}/${authorizedEnabled} 台已回報`
              : '尚未聚合'}
          </div>
        </div>
        <div className="min-w-0 rounded-xl border border-[#dbe3ea] bg-white p-4">
          <div className="truncate text-xs text-[#5a6d82]">排隊總數</div>
          <div className="mt-1 font-mono text-2xl font-bold text-[#92500a]" data-testid="kpi-queue">
            {queueTotals && queueTotals.count !== null ? queueTotals.count : '—'}
          </div>
          <div
            className="mt-1 truncate text-[11px] text-[#5a6d82]"
            title={
              queueTotals
                ? `${queueTotals.reportedRuntimes}/${authorizedEnabled} 台已回報${
                    queueTotals.notConfiguredRuntimes > 0
                      ? ` · ${queueTotals.notConfiguredRuntimes} 台未啟用`
                      : ''
                  }`
                : '尚未聚合'
            }
          >
            {queueTotals
              ? `${queueTotals.reportedRuntimes}/${authorizedEnabled} 台已回報${
                  queueTotals.notConfiguredRuntimes > 0
                    ? ` · ${queueTotals.notConfiguredRuntimes} 未啟用`
                    : ''
                }`
              : '尚未聚合'}
          </div>
        </div>
      </div>

      {/* Filters, View Modes, Grouping & Sort Toolbar */}
      <div className="space-y-3 rounded-xl border border-[#dbe3ea] bg-white p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              setPage(1)
            }}
            placeholder="搜尋連線名稱或團隊…"
            aria-label="搜尋連線名稱或團隊"
            className="h-9 min-w-0 flex-1 rounded-md border border-[#c7d3dd] bg-white px-3 text-sm sm:max-w-xs"
          />
          <ManagedTenantSelector fleet />
          <select
            value={envFilter}
            onChange={(e) => {
              setEnvFilter(e.target.value)
              setPage(1)
            }}
            aria-label="環境篩選"
            className="h-9 rounded-md border border-[#c7d3dd] bg-white px-3 text-sm"
          >
            <option value="">全部環境</option>
            <option value="PROD">PROD</option>
            <option value="UAT">UAT</option>
            <option value="DEV">DEV</option>
          </select>
          {!session?.multiTenantEnabled && <select
            value={teamFilter}
            onChange={(e) => {
              setTeamFilter(e.target.value)
              setPage(1)
            }}
            aria-label="團隊篩選"
            className="h-9 max-w-[180px] rounded-md border border-[#c7d3dd] bg-white px-3 text-sm"
          >
            <option value="">全部團隊</option>
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>}
          <select
            value={healthFilter}
            onChange={(e) => {
              setHealthFilter(e.target.value)
              setPage(1)
            }}
            aria-label="狀態篩選"
            className="h-9 rounded-md border border-[#c7d3dd] bg-white px-3 text-sm"
          >
            <option value="">全部狀態</option>
            <option value="needs_check">需要檢查</option>
            <option value="available">可用</option>
            <option value="offline">離線</option>
            <option value="error">錯誤</option>
            <option value="unauthorized">未授權</option>
            <option value="missing_credential">缺少憑證</option>
            <option value="unchecked">待檢查</option>
            <option value="disabled">停用</option>
          </select>
          {hasActiveFilters && (
            <button
              type="button"
              onClick={() => {
                setSearch('')
                setEnvFilter('')
                setTeamFilter('')
                setHealthFilter('')
                setPage(1)
              }}
              className="h-9 rounded-md border border-[#c7d3dd] bg-white px-2.5 text-xs font-medium text-[#5a6d82] hover:bg-[#f2f5f9]"
            >
              清除篩選
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#eaf0f5] pt-3">
          <div className="flex flex-wrap items-center gap-2">
            {/* View mode segmented buttons */}
            <div
              role="group"
              aria-label="檢視模式"
              className="inline-flex max-w-full flex-wrap rounded-md border border-[#c7d3dd] bg-[#f5f7fa] p-0.5"
            >
              {(
                [
                  { id: 'split', label: '雙欄＋Sticky 詳情' },
                  { id: 'table', label: '多機總覽表' },
                  { id: 'cards', label: '狀態卡片牆' }
                ] as { id: FleetViewMode; label: string }[]
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={prefs.viewMode === m.id}
                  onClick={() => updatePrefs((prev) => ({ ...prev, viewMode: m.id }))}
                  className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                    prefs.viewMode === m.id
                      ? 'bg-white text-[#224fc4] shadow-sm'
                      : 'text-[#5a6d82] hover:text-[#172536]'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            {/* Grouping segmented buttons */}
            <div
              role="group"
              aria-label="分組方式"
              className="inline-flex max-w-full flex-wrap rounded-md border border-[#c7d3dd] bg-[#f5f7fa] p-0.5"
            >
              {(
                [
                  { id: 'none', label: '純清單' },
                  { id: 'environment', label: '依環境折疊' },
                  { id: 'team', label: '依團隊折疊' }
                ] as { id: FleetGroupBy; label: string }[]
              ).map((g) => (
                <button
                  key={g.id}
                  type="button"
                  aria-pressed={prefs.groupBy === g.id}
                  onClick={() => updatePrefs((prev) => ({ ...prev, groupBy: g.id }))}
                  className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                    prefs.groupBy === g.id
                      ? 'bg-white text-[#224fc4] shadow-sm'
                      : 'text-[#5a6d82] hover:text-[#172536]'
                  }`}
                >
                  {g.label}
                </button>
              ))}
            </div>
          </div>

          <label className="inline-flex items-center gap-1.5 text-xs text-[#5a6d82]">
            <span>排序</span>
            <select
              value={prefs.sortBy}
              onChange={(e) => {
                const nextSort = e.target.value as FleetSortBy
                updatePrefs((prev) => ({ ...prev, sortBy: nextSort }))
                setPage(1)
              }}
              aria-label="排序方式"
              className="h-8 rounded-md border border-[#c7d3dd] bg-white px-2.5 text-xs text-[#172536]"
            >
              <option value="fault_first">異常優先（預設）</option>
              <option value="environment">環境（PROD→DEV）</option>
              <option value="name">名稱 A–Z</option>
              <option value="checked_at">最後檢查時間</option>
            </select>
          </label>
        </div>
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
          <h2 className="text-base font-semibold">
            {hasActiveFilters ? '沒有符合篩選條件的連線' : '目前沒有可用的連線'}
          </h2>
          <p className="mt-1.5 text-sm text-[#5a6d82]">
            {hasActiveFilters
              ? '請調整搜尋關鍵字、環境、團隊或狀態篩選條件。'
              : isPlatformAdmin && managedConfig
                ? '請從「設定管理」提出 AgentOS 連線變更。'
              : isPlatformAdmin
                ? options.endpoints.length === 0
                  ? '部署端尚未設定核准的 AgentOS 目的地清單（CONTROL_PLANE_RUNTIME_OPTIONS）。你仍可先管理帳號、團隊與角色綁定。'
                  : '尚無已登錄的 AgentOS 連線。可點選右上角「登錄 AgentOS」新增第一台連線。'
                : '請向平台管理員或所屬團隊管理員申請存取權。'}
          </p>
        </section>
      ) : prefs.viewMode === 'split' ? (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1.45fr)_minmax(300px,1fr)]">
          {/* Runtime list */}
          <section className="min-w-0 overflow-hidden rounded-xl border border-[#dbe3ea] bg-white">
            <div className="flex items-center justify-between border-b border-[#eaf0f5] px-5 py-3.5">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold">連線清單</h2>
                <p className="truncate text-xs text-[#5a6d82]">
                  {totalItems} 台 · 選取以同步標頭與右側 Sticky 詳情
                </p>
              </div>
            </div>

            {groupedItems.map((grp) => {
              const rowsEl = (
                <div className="divide-y divide-[#eaf0f5]">
                  {grp.items.map((rt) => {
                    const isSelected = selected?.id === rt.id
                    const isPinned = pinnedSet.has(rt.id)
                    const isFault = isFaultHealth(rt.health)
                    const fItem = fleetMap.get(rt.id)
                    return (
                      <div
                        key={rt.id}
                        className={`flex min-w-0 items-center gap-2 px-3 py-3 transition-colors sm:px-4 ${
                          isSelected
                            ? 'bg-[#f1f6ff] shadow-[inset_3px_0_0_#224fc4]'
                            : isFault
                              ? 'bg-[#fff9f9] shadow-[inset_3px_0_0_#d9534f] hover:bg-[#fef2f2]'
                              : 'hover:bg-[#f8fbff]'
                        }`}
                      >
                        <button
                          type="button"
                          aria-pressed={isPinned}
                          aria-label={isPinned ? `取消釘選 ${rt.name}` : `釘選 ${rt.name}`}
                          title={isPinned ? '取消釘選' : `釘選常用（最多 ${MAX_PINNED} 台）`}
                          onClick={() => handleTogglePin(rt.id)}
                          className={`shrink-0 rounded p-1 text-base leading-none transition-colors hover:bg-[#eaf0f5] ${
                            isPinned ? 'text-[#d97706]' : 'text-[#94a3b8] hover:text-[#5a6d82]'
                          }`}
                        >
                          {isPinned ? '★' : '☆'}
                        </button>
                        <button
                          type="button"
                          aria-pressed={isSelected}
                          onClick={() => handleSelectRow(rt)}
                          className="flex min-w-0 flex-1 items-center gap-3 text-left"
                        >
                          <span className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#edf2ff] text-[#224fc4] sm:flex">
                            <Database size={16} aria-hidden="true" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span
                                className={`h-2 w-2 shrink-0 rounded-full ${healthDotClass(rt.health)}`}
                                aria-hidden="true"
                              />
                              <span className="truncate font-semibold text-[#172536]" title={rt.name}>
                                {rt.name}
                              </span>
                              <span
                                className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${envBadgeClass(
                                  rt.environment
                                )}`}
                              >
                                {rt.environment}
                              </span>
                              {activeRuntimeId === rt.id && (
                                <span className="hidden shrink-0 rounded bg-[#edf2ff] px-1.5 py-0.5 text-[10px] font-semibold text-[#224fc4] sm:inline">
                                  作用中
                                </span>
                              )}
                            </span>
                            <span
                              className="mt-0.5 block truncate text-xs text-[#5a6d82]"
                              title={`${rt.teamName} · ${
                                rt.conflict
                                  ? '權限衝突（已拒絕）'
                                  : rt.effectiveRoles.map((r) => ROLE_LABELS[r]).join(' / ')
                              }`}
                            >
                              {rt.teamName} ·{' '}
                              {rt.conflict
                                ? '權限衝突（已拒絕）'
                                : rt.effectiveRoles.map((r) => ROLE_LABELS[r]).join(' / ')}
                            </span>
                          </span>
                          {fItem && (
                            <span className="hidden shrink-0 items-center gap-1 xl:flex">
                              <span className="rounded bg-[#f1f5f9] px-1.5 py-0.5 font-mono text-[11px] text-[#36495e]">
                                審:{formatApprovals(fItem)}
                              </span>
                              <span className="rounded bg-[#f1f5f9] px-1.5 py-0.5 font-mono text-[11px] text-[#36495e]">
                                Q:{formatQueue(fItem)}
                              </span>
                            </span>
                          )}
                          <span
                            className={`shrink-0 rounded-md px-2 py-1 text-xs font-semibold ${healthBadgeClass(
                              rt.health
                            )}`}
                          >
                            {healthLabel(rt.health)}
                          </span>
                          <ArrowRight size={14} className="shrink-0 text-[#5a6d82]" aria-hidden="true" />
                        </button>
                      </div>
                    )
                  })}
                </div>
              )

              if (prefs.groupBy === 'none') return <div key={grp.key}>{rowsEl}</div>
              return (
                <details key={grp.key} open className="border-b border-[#eaf0f5] last:border-b-0">
                  {renderGroupSummary(grp.key, grp.items)}
                  {rowsEl}
                </details>
              )
            })}

            {renderPaginationBar()}
          </section>

          {/* Runtime sticky detail pane (FLT-06) */}
          {selected && (
            <section className="min-w-0 rounded-xl border border-[#dbe3ea] bg-white lg:sticky lg:top-6 lg:max-h-[calc(100dvh-6rem)] lg:overflow-y-auto">
              <div className="space-y-4 p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className={`rounded-md px-2.5 py-1 text-xs font-semibold ${envBadgeClass(selected.environment)}`}>
                      {selected.environment}
                    </span>
                    <span className={`rounded-md px-2.5 py-1 text-xs font-semibold ${healthBadgeClass(selected.health)}`}>
                      {healthLabel(selected.health)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      aria-pressed={pinnedSet.has(selected.id)}
                      onClick={() => handleTogglePin(selected.id)}
                      className="inline-flex items-center gap-1 rounded-md border border-[#c7d3dd] bg-white px-2 py-1 text-xs font-medium text-[#172536] hover:bg-[#f2f5f9]"
                    >
                      <span className={pinnedSet.has(selected.id) ? 'text-[#d97706]' : 'text-[#5a6d82]'}>
                        {pinnedSet.has(selected.id) ? '★' : '☆'}
                      </span>
                      <span>{pinnedSet.has(selected.id) ? '已釘選' : '釘選'}</span>
                    </button>
                    <span className="text-xs text-[#5a6d82]">rev {selected.revision}</span>
                  </div>
                </div>

                <div className="min-w-0">
                  <h2 className="truncate text-lg font-bold" title={selected.name}>
                    {selected.name}
                  </h2>
                  <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-[#5a6d82]">
                    <span>AgentOS {selected.health === 'available' && selected.version ? selected.version : '—'}</span>
                    <span>
                      檢查時間 · {formatCheckedTime(selected.checkedAt)}
                      {selectedFleetItem?.stale ? '（快取）' : ''}
                    </span>
                  </div>
                </div>

                {/* Compact ops summary from /fleet/summary */}
                <div className="grid grid-cols-3 gap-2 rounded-lg border border-[#eaf0f5] bg-[#f8fafc] p-2.5 text-center">
                  <div className="min-w-0">
                    <div className="text-[11px] text-[#5a6d82]">版本</div>
                    <div className="mt-0.5 truncate font-mono text-xs font-semibold text-[#172536]">
                      {selected.health === 'available' && selected.version ? selected.version : '—'}
                    </div>
                  </div>
                  <div className="min-w-0 border-x border-[#eaf0f5]">
                    <div className="text-[11px] text-[#5a6d82]">待審</div>
                    <div className="mt-0.5 truncate font-mono text-xs font-semibold text-[#172536]">
                      {formatApprovals(selectedFleetItem)}
                    </div>
                  </div>
                  <div className="min-w-0">
                    <div className="text-[11px] text-[#5a6d82]">Queue</div>
                    <div className="mt-0.5 truncate font-mono text-xs font-semibold text-[#172536]">
                      {formatQueue(selectedFleetItem, true)}
                    </div>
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
                  <span className="truncate text-xs text-[#36495e]" title={selected.teamName}>
                    {selected.teamName}
                  </span>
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

              {isPlatformAdmin && !managedConfig && (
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
      ) : prefs.viewMode === 'table' ? (
        /* Multi-Runtime Overview Table View (FLT-04) */
        <section className="min-w-0 overflow-hidden rounded-xl border border-[#dbe3ea] bg-white">
          {groupedItems.map((grp) => {
            const tableEl = (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#eaf0f5] bg-[#f8fafc] text-[#5a6d82]">
                      <th className="w-10 px-3 py-2.5 text-center font-semibold">★</th>
                      <th className="px-3 py-2.5 font-semibold">名稱 / 團隊</th>
                      <th className="px-3 py-2.5 font-semibold">環境</th>
                      <th className="px-3 py-2.5 font-semibold">狀態</th>
                      <th className="px-3 py-2.5 font-semibold">版本</th>
                      <th className="px-3 py-2.5 font-semibold">待審</th>
                      <th className="px-3 py-2.5 font-semibold">Queue</th>
                      <th className="px-3 py-2.5 font-semibold">最後檢查</th>
                      <th className="px-3 py-2.5 text-right font-semibold">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#eaf0f5]">
                    {grp.items.map((rt) => {
                      const isPinned = pinnedSet.has(rt.id)
                      const isActive = activeRuntimeId === rt.id
                      const isFault = isFaultHealth(rt.health)
                      const fItem = fleetMap.get(rt.id)
                      return (
                        <tr
                          key={rt.id}
                          className={
                            isActive
                              ? 'bg-[#f1f6ff]'
                              : isFault
                                ? 'bg-[#fff9f9] hover:bg-[#fef2f2]'
                                : 'hover:bg-[#f8fbff]'
                          }
                        >
                          <td className="px-3 py-2.5 text-center">
                            <button
                              type="button"
                              aria-pressed={isPinned}
                              aria-label={isPinned ? `取消釘選 ${rt.name}` : `釘選 ${rt.name}`}
                              onClick={() => handleTogglePin(rt.id)}
                              className={`rounded p-1 text-sm leading-none hover:bg-[#eaf0f5] ${
                                isPinned ? 'text-[#d97706]' : 'text-[#94a3b8]'
                              }`}
                            >
                              {isPinned ? '★' : '☆'}
                            </button>
                          </td>
                          <td className="max-w-[240px] px-3 py-2.5">
                            <button
                              type="button"
                              onClick={() => handleSelectRow(rt)}
                              className="block max-w-full truncate font-semibold text-[#172536] hover:text-[#224fc4] hover:underline"
                              title={rt.name}
                            >
                              {rt.name}
                            </button>
                            <div className="truncate text-[11px] text-[#5a6d82]" title={rt.teamName}>
                              {rt.teamName}
                              {isActive ? ' · 目前工作區' : ''}
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5">
                            <span
                              className={`rounded px-2 py-0.5 text-[11px] font-semibold ${envBadgeClass(
                                rt.environment
                              )}`}
                            >
                              {rt.environment}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5">
                            <span
                              className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-semibold ${healthBadgeClass(
                                rt.health
                              )}`}
                            >
                              <span className={`h-1.5 w-1.5 rounded-full ${healthDotClass(rt.health)}`} />
                              {healthLabel(rt.health)}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[#36495e]">
                            {rt.health === 'available' && rt.version ? rt.version : '—'}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[#36495e]">
                            {formatApprovals(fItem)}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[#36495e]">
                            {formatQueue(fItem, true)}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[#5a6d82]">
                            {formatCheckedTime(rt.checkedAt)}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={
                                  !rt.enabled ||
                                  !rt.allowedActions.includes('runtime.test') ||
                                  testingId === rt.id
                                }
                                onClick={() => void handleTest(rt)}
                                className="rounded border border-[#c7d3dd] bg-white px-2 py-1 text-[11px] font-medium text-[#172536] hover:bg-[#f2f5f9] disabled:opacity-40"
                              >
                                {testingId === rt.id ? '檢查中…' : '重查'}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleSelectRow(rt)}
                                className="rounded bg-[#224fc4] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#1c41a8]"
                              >
                                切換
                              </button>
                              <button
                                type="button"
                                onClick={() => setRightsDialog(rt)}
                                aria-label={`查看 ${rt.name} 的操作權限`}
                                title="查看我的操作權限"
                                className="rounded border border-[#c7d3dd] bg-white p-1 text-[#5a6d82] hover:bg-[#f2f5f9] hover:text-[#172536]"
                              >
                                <ShieldCheck size={13} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )

            if (prefs.groupBy === 'none') return <div key={grp.key}>{tableEl}</div>
            return (
              <details key={grp.key} open className="border-b border-[#eaf0f5] last:border-b-0">
                {renderGroupSummary(grp.key, grp.items)}
                {tableEl}
              </details>
            )
          })}
          {renderPaginationBar()}
        </section>
      ) : (
        /* Status Card Wall View (FLT-04) */
        <div className="space-y-4">
          {groupedItems.map((grp) => {
            const gridEl = (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                {grp.items.map((rt) => {
                  const isPinned = pinnedSet.has(rt.id)
                  const isActive = activeRuntimeId === rt.id
                  const isFault = isFaultHealth(rt.health)
                  const fItem = fleetMap.get(rt.id)
                  return (
                    <article
                      key={rt.id}
                      className={`flex min-w-0 flex-col justify-between gap-3 rounded-xl border p-4 transition-colors ${
                        isActive
                          ? 'border-[#224fc4] bg-[#f7faff]'
                          : isFault
                            ? 'border-[#ebb7b9] bg-[#fffafa]'
                            : 'border-[#dbe3ea] bg-white'
                      }`}
                    >
                      <div className="space-y-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              className={`h-2.5 w-2.5 shrink-0 rounded-full ${healthDotClass(rt.health)}`}
                              aria-hidden="true"
                            />
                            <h3 className="truncate text-sm font-bold text-[#172536]" title={rt.name}>
                              {rt.name}
                            </h3>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <span
                              className={`rounded px-2 py-0.5 text-[11px] font-semibold ${envBadgeClass(
                                rt.environment
                              )}`}
                            >
                              {rt.environment}
                            </span>
                            <button
                              type="button"
                              aria-pressed={isPinned}
                              aria-label={isPinned ? `取消釘選 ${rt.name}` : `釘選 ${rt.name}`}
                              onClick={() => handleTogglePin(rt.id)}
                              className={`rounded p-1 text-sm leading-none hover:bg-[#eaf0f5] ${
                                isPinned ? 'text-[#d97706]' : 'text-[#94a3b8]'
                              }`}
                            >
                              {isPinned ? '★' : '☆'}
                            </button>
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 text-xs text-[#5a6d82]">
                          <span className="truncate" title={rt.teamName}>
                            {rt.teamName}
                            {isActive ? ' · 作用中' : ''}
                          </span>
                          <span
                            className={`shrink-0 rounded-md px-2 py-0.5 text-[11px] font-semibold ${healthBadgeClass(
                              rt.health
                            )}`}
                          >
                            {healthLabel(rt.health)}
                          </span>
                        </div>

                        <div className="grid grid-cols-3 gap-2 rounded-lg border border-[#eaf0f5] bg-[#f8fafc] p-2 text-center">
                          <div className="min-w-0">
                            <div className="text-[11px] text-[#5a6d82]">版本</div>
                            <div className="mt-0.5 truncate font-mono text-xs font-semibold text-[#172536]">
                              {rt.health === 'available' && rt.version ? rt.version : '—'}
                            </div>
                          </div>
                          <div className="min-w-0 border-x border-[#eaf0f5]">
                            <div className="text-[11px] text-[#5a6d82]">待審</div>
                            <div className="mt-0.5 truncate font-mono text-xs font-semibold text-[#172536]">
                              {formatApprovals(fItem)}
                            </div>
                          </div>
                          <div className="min-w-0">
                            <div className="text-[11px] text-[#5a6d82]">Queue</div>
                            <div className="mt-0.5 truncate font-mono text-xs font-semibold text-[#172536]">
                              {formatQueue(fItem)}
                            </div>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 border-t border-[#eaf0f5] pt-2.5 text-[11px] text-[#5a6d82]">
                        <span className="truncate font-mono">{formatCheckedTime(rt.checkedAt)}</span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            disabled={
                              !rt.enabled ||
                              !rt.allowedActions.includes('runtime.test') ||
                              testingId === rt.id
                            }
                            onClick={() => void handleTest(rt)}
                            className="rounded border border-[#c7d3dd] bg-white px-2 py-1 text-xs font-medium text-[#172536] hover:bg-[#f2f5f9] disabled:opacity-40"
                          >
                            {testingId === rt.id ? '檢查中…' : '重查'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSelectRow(rt)}
                            className="rounded bg-[#224fc4] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#1c41a8]"
                          >
                            切換
                          </button>
                          <button
                            type="button"
                            onClick={() => setRightsDialog(rt)}
                            aria-label={`查看 ${rt.name} 的操作權限`}
                            title="查看我的操作權限"
                            className="rounded border border-[#c7d3dd] bg-white p-1 text-[#5a6d82] hover:bg-[#f2f5f9] hover:text-[#172536]"
                          >
                            <ShieldCheck size={13} />
                          </button>
                        </div>
                      </div>
                    </article>
                  )
                })}
              </div>
            )

            if (prefs.groupBy === 'none') return <div key={grp.key}>{gridEl}</div>
            return (
              <details
                key={grp.key}
                open
                className="overflow-hidden rounded-xl border border-[#dbe3ea] bg-white"
              >
                {renderGroupSummary(grp.key, grp.items)}
                <div className="p-3.5">{gridEl}</div>
              </details>
            )
          })}

          <div className="overflow-hidden rounded-xl border border-[#dbe3ea] bg-white">
            {renderPaginationBar()}
          </div>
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
          if (err.code === 'revision_conflict') {
            setError('設定版本衝突（409），請關閉視窗重新載入。')
          } else if (err.code === 'config_managed_by_platform') {
            setError('目前為 versioned 模式，Runtime 設定請至「設定管理」或「租戶與服務」透過版本化變更流程修改。')
          } else if (err.code === 'config_managed_by_git') {
            setError('目前為 gitops 模式，Runtime 設定請透過 GitOps 變更流程修改。')
          } else {
            setError('此名稱已存在。')
          }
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
