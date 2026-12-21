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
      return 'Available'
    case 'offline':
      return 'Offline'
    case 'unauthorized':
      return 'Unauthorized'
    case 'missing_credential':
      return 'Missing credentials'
    case 'disabled':
      return 'Disabled'
    case 'error':
      return 'Error'
    default:
      return 'Pending'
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
  if (a.status === 'not_configured' || a.status === 'unsupported') return 'Disabled'
  if (a.status === 'restricted') return 'Restricted'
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
  if (q.status === 'not_configured' || q.status === 'unsupported') return 'Disabled'
  if (q.status === 'restricted') return 'Restricted'
  return '—'
}

function formatCheckedTime(checkedAt: string | null): string {
  if (!checkedAt) return 'Never checked'
  const d = new Date(checkedAt)
  if (Number.isNaN(d.getTime())) return 'Never checked'
  return d.toLocaleTimeString('en-US', { hour12: false })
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
  if (s === 'ok') return 'Passed'
  if (s === 'unauthorized') return 'Insufficient permissions'
  if (s === 'unknown') return 'Unknown'
  if (s === 'skipped') return 'Skipped'
  return 'Failed'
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
        setError('Could not load AgentOS instances. Try again later.')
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
        showToast(`Pin up to ${MAX_PINNED} AgentOS instances`)
        return
      }
      updatePrefs((prev) => ({ ...prev, pinnedIds: res.pinnedIds }))
      showToast(res.pinned ? 'Pinned to the top of the switcher' : 'Unpinned')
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
      showToast('Fleet status refreshed')
    } catch (err) {
      if (err instanceof ManagedApiError) {
        if (err.status === 401 && err.source === 'platform') {
          onSessionExpired()
          return
        }
        if (err.status === 429) {
          showToast(`Too many refreshes. Try again in ${err.retryAfterSec ?? 10} seconds.`)
          return
        }
      }
      showToast('Could not refresh the fleet. Try again later.')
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
      showToast(`Check complete · ${healthLabel(report.health)}`)
    } catch (err) {
      if (err instanceof ManagedApiError && err.status === 401 && err.source === 'platform') {
        onSessionExpired()
        return
      }
      showToast('Connection check failed. Try again.')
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
                result: { status: 'conflict', detail: 'Connection settings changed. Close this dialog and review them before running.' }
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
                result: { status: 'error', detail: `Run denied or failed (${errData.code ?? `HTTP ${resp.status}`}).` }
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
                detail: data.run_id ? `Run accepted. Run ID ${data.run_id}` : 'The upstream service accepted the run.'
              }
            }
          : null
      )
      showToast('Workflow run submitted')
    } catch {
      setRunDialog((prev) =>
        prev
          ? {
              ...prev,
              submitting: false,
              result: { status: 'error', detail: 'The request timed out or lost connection. It will not retry automatically.' }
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
        showToast(runtime.enabled ? `Disabled ${runtime.name}` : `Reactivated ${runtime.name}`)
      } else {
        await cpFetch(`/runtimes/${runtime.id}?expectedRevision=${runtime.revision}`, {
          method: 'DELETE'
        })
        showToast(`Unregistered ${runtime.name} (upstream data retained)`)
      }
      setConfirmDialog(null)
      await loadAll()
    } catch (err) {
      if (err instanceof ManagedApiError && err.status === 409) {
        showToast('Configuration changed (409). Loaded the latest version.')
        setConfirmDialog(null)
        await loadAll()
      } else if (err instanceof ManagedApiError && err.status === 401 && err.source === 'platform') {
        onSessionExpired()
      } else {
        showToast('Action failed. Try again later.')
      }
    }
  }

  const groupedItems = useMemo(() => groupRuntimes(items, prefs.groupBy), [items, prefs.groupBy])

  const renderPaginationBar = () => (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#eaf0f5] bg-[#f8fafc] px-4 py-2.5 text-xs text-[#5a6d82]">
      <span>
        Showing <strong className="font-mono text-[#172536]">{rangeStart}–{rangeEnd}</strong> of{' '}
        <strong className="font-mono text-[#172536]">{totalItems}</strong> instances (page{' '}
        <span className="font-mono">{currentPage} / {totalPages}</span> )
      </span>
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex items-center gap-1.5">
          <span>Per page</span>
          <select
            value={pageSize}
            onChange={(e) => {
              const nextSize = Number(e.target.value) === 50 ? 50 : 25
              setPageSize(nextSize)
              setPage(1)
            }}
            aria-label="Items per page"
            className="h-7 rounded-md border border-[#c7d3dd] bg-white px-2 text-xs text-[#172536]"
          >
            <option value={25}>25 instances</option>
            <option value={50}>50 instances</option>
          </select>
        </label>
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={currentPage <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="rounded-md border border-[#c7d3dd] bg-white px-2.5 py-1 text-xs font-medium text-[#172536] hover:bg-[#f2f5f9] disabled:opacity-40"
          >
            ← Previous
          </button>
          <button
            type="button"
            disabled={currentPage >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            className="rounded-md border border-[#c7d3dd] bg-white px-2.5 py-1 text-xs font-medium text-[#172536] hover:bg-[#f2f5f9] disabled:opacity-40"
          >
            Next →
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
            {groupItems.length} instances
          </span>
        </span>
        <span className="shrink-0">
          {faultCount > 0 ? (
            <span className="rounded-md bg-[#fdeceb] px-2 py-0.5 text-[11px] font-semibold text-[#b22e35]">
              {faultCount} unhealthy
            </span>
          ) : uncheckedCount > 0 ? (
            <span className="rounded-md bg-[#edf2ff] px-2 py-0.5 text-[11px] font-semibold text-[#224fc4]">
              {uncheckedCount} pending
            </span>
          ) : (
            <span className="rounded-md bg-[#e8f5f3] px-2 py-0.5 text-[11px] font-semibold text-[#0f766e]">
              All healthy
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
          <h1 className="text-2xl font-bold tracking-tight">AgentOS Management</h1>
          <p className="mt-1 text-sm text-[#5a6d82]">
            Managed AgentOS connections and your current permissions
            {fleetSummary?.generatedAt && (
              <span className="ml-2 font-mono text-xs text-[#6d7f93]">
                · Aggregated at {formatCheckedTime(fleetSummary.generatedAt)}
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
            {refreshingAll ? 'Refreshing…' : 'Refresh all'}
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
            title="Refreshes every 30 seconds while this tab is active and online."
          >
            <Clock size={14} />
            <span>Auto-refresh (30s) · {autoRefresh ? 'On' : 'Off'}</span>
          </button>
          {isPlatformAdmin && !managedConfig && (
            <button
              type="button"
              onClick={() => setEditorDialog({ mode: 'create' })}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#224fc4] px-3.5 py-2 text-sm font-semibold text-white hover:bg-[#1c41a8]"
            >
              <Plus size={15} />
              Register AgentOS
            </button>
          )}
        </div>
      </div>

      {/* KPI Tiles (MGD-08a: visible = available + needsCheck + disabled; FLT-04: approvals & queue separate) */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <div className="min-w-0 rounded-xl border border-[#dbe3ea] bg-white p-4">
          <div className="truncate text-xs text-[#5a6d82]">Visible connections</div>
          <div className="mt-1 font-mono text-2xl font-bold" data-testid="kpi-visible">
            {listData?.summary.visible ?? 0}
          </div>
        </div>
        <div className="min-w-0 rounded-xl border border-[#dbe3ea] bg-white p-4">
          <div className="truncate text-xs text-[#5a6d82]">Available</div>
          <div className="mt-1 font-mono text-2xl font-bold text-[#0f766e]" data-testid="kpi-available">
            {listData?.summary.available ?? 0}
          </div>
        </div>
        <div className="min-w-0 rounded-xl border border-[#dbe3ea] bg-white p-4">
          <div className="truncate text-xs text-[#5a6d82]">Needs attention</div>
          <div className="mt-1 font-mono text-2xl font-bold text-[#92500a]" data-testid="kpi-needs-check">
            {listData?.summary.needsCheck ?? 0}
          </div>
        </div>
        <div className="min-w-0 rounded-xl border border-[#dbe3ea] bg-white p-4">
          <div className="truncate text-xs text-[#5a6d82]">Disabled</div>
          <div className="mt-1 font-mono text-2xl font-bold text-[#5a6d82]" data-testid="kpi-disabled">
            {listData?.summary.disabled ?? 0}
          </div>
        </div>
        <div className="min-w-0 rounded-xl border border-[#dbe3ea] bg-white p-4">
          <div className="truncate text-xs text-[#5a6d82]">Pending approvals</div>
          <div className="mt-1 font-mono text-2xl font-bold text-[#224fc4]" data-testid="kpi-approvals">
            {approvalsTotals && approvalsTotals.count !== null ? approvalsTotals.count : '—'}
          </div>
          <div className="mt-1 truncate text-[11px] text-[#5a6d82]">
            {approvalsTotals
              ? `${approvalsTotals.reportedRuntimes}/${authorizedEnabled} reporting`
              : 'No data yet'}
          </div>
        </div>
        <div className="min-w-0 rounded-xl border border-[#dbe3ea] bg-white p-4">
          <div className="truncate text-xs text-[#5a6d82]">Queued</div>
          <div className="mt-1 font-mono text-2xl font-bold text-[#92500a]" data-testid="kpi-queue">
            {queueTotals && queueTotals.count !== null ? queueTotals.count : '—'}
          </div>
          <div
            className="mt-1 truncate text-[11px] text-[#5a6d82]"
            title={
              queueTotals
                ? `${queueTotals.reportedRuntimes}/${authorizedEnabled} reporting${
                    queueTotals.notConfiguredRuntimes > 0
                      ? ` · ${queueTotals.notConfiguredRuntimes} disabled`
                      : ''
                  }`
                : 'No data yet'
            }
          >
            {queueTotals
              ? `${queueTotals.reportedRuntimes}/${authorizedEnabled} reporting${
                  queueTotals.notConfiguredRuntimes > 0
                    ? ` · ${queueTotals.notConfiguredRuntimes} Disabled`
                    : ''
                }`
              : 'No data yet'}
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
            placeholder="Search connections or teams…"
            aria-label="Search connections or teams"
            className="h-9 min-w-0 flex-1 rounded-md border border-[#c7d3dd] bg-white px-3 text-sm sm:max-w-xs"
          />
          <ManagedTenantSelector fleet />
          <select
            value={envFilter}
            onChange={(e) => {
              setEnvFilter(e.target.value)
              setPage(1)
            }}
            aria-label="Filter by environment"
            className="h-9 rounded-md border border-[#c7d3dd] bg-white px-3 text-sm"
          >
            <option value="">All environments</option>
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
            aria-label="Filter by team"
            className="h-9 max-w-[180px] rounded-md border border-[#c7d3dd] bg-white px-3 text-sm"
          >
            <option value="">All teams</option>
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
            aria-label="Filter by status"
            className="h-9 rounded-md border border-[#c7d3dd] bg-white px-3 text-sm"
          >
            <option value="">All statuses</option>
            <option value="needs_check">Needs attention</option>
            <option value="available">Available</option>
            <option value="offline">Offline</option>
            <option value="error">Error</option>
            <option value="unauthorized">Unauthorized</option>
            <option value="missing_credential">Missing credentials</option>
            <option value="unchecked">Pending</option>
            <option value="disabled">Disabled</option>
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
              Clear filters
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#eaf0f5] pt-3">
          <div className="flex flex-wrap items-center gap-2">
            {/* View mode segmented buttons */}
            <div
              role="group"
              aria-label="View"
              className="inline-flex max-w-full flex-wrap rounded-md border border-[#c7d3dd] bg-[#f5f7fa] p-0.5"
            >
              {(
                [
                  { id: 'split', label: 'Split view' },
                  { id: 'table', label: 'Fleet table' },
                  { id: 'cards', label: 'Status cards' }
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
              aria-label="Group by"
              className="inline-flex max-w-full flex-wrap rounded-md border border-[#c7d3dd] bg-[#f5f7fa] p-0.5"
            >
              {(
                [
                  { id: 'none', label: 'Flat list' },
                  { id: 'environment', label: 'Environment' },
                  { id: 'team', label: 'Team' }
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
            <span>Sort</span>
            <select
              value={prefs.sortBy}
              onChange={(e) => {
                const nextSort = e.target.value as FleetSortBy
                updatePrefs((prev) => ({ ...prev, sortBy: nextSort }))
                setPage(1)
              }}
              aria-label="Sort by"
              className="h-8 rounded-md border border-[#c7d3dd] bg-white px-2.5 text-xs text-[#172536]"
            >
              <option value="fault_first">Unhealthy first (default)</option>
              <option value="environment">Environment (PROD → DEV)</option>
              <option value="name">Name A–Z</option>
              <option value="checked_at">Last checked</option>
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
          Loading managed connections…
        </div>
      ) : items.length === 0 ? (
        <section className="rounded-xl border border-[#dbe3ea] bg-white p-6">
          <h2 className="text-base font-semibold">
            {hasActiveFilters ? 'No matching connections' : 'No connections available'}
          </h2>
          <p className="mt-1.5 text-sm text-[#5a6d82]">
            {hasActiveFilters
              ? 'Adjust your search or filters.'
              : isPlatformAdmin && managedConfig
                ? 'Propose an AgentOS connection change in Configuration.'
              : isPlatformAdmin
                ? options.endpoints.length === 0
                  ? 'No approved AgentOS destinations are configured (CONTROL_PLANE_RUNTIME_OPTIONS). You can still manage accounts, teams and role bindings.'
                  : 'No connections yet. Select Register AgentOS to add one.'
                : 'Request access from a platform or team administrator.'}
          </p>
        </section>
      ) : prefs.viewMode === 'split' ? (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1.45fr)_minmax(300px,1fr)]">
          {/* Runtime list */}
          <section className="min-w-0 overflow-hidden rounded-xl border border-[#dbe3ea] bg-white">
            <div className="flex items-center justify-between border-b border-[#eaf0f5] px-5 py-3.5">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold">Connections</h2>
                <p className="truncate text-xs text-[#5a6d82]">
                  {totalItems} instances · Select one to update the header and details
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
                          aria-label={isPinned ? `Unpin ${rt.name}` : `Pin ${rt.name}`}
                          title={isPinned ? 'Unpin' : `Pin (up to ${MAX_PINNED})`}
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
                                  Active
                                </span>
                              )}
                            </span>
                            <span
                              className="mt-0.5 block truncate text-xs text-[#5a6d82]"
                              title={`${rt.teamName} · ${
                                rt.conflict
                                  ? 'Permission conflict (denied)'
                                  : rt.effectiveRoles.map((r) => ROLE_LABELS[r]).join(' / ')
                              }`}
                            >
                              {rt.teamName} ·{' '}
                              {rt.conflict
                                ? 'Permission conflict (denied)'
                                : rt.effectiveRoles.map((r) => ROLE_LABELS[r]).join(' / ')}
                            </span>
                          </span>
                          {fItem && (
                            <span className="hidden shrink-0 items-center gap-1 xl:flex">
                              <span className="rounded bg-[#f1f5f9] px-1.5 py-0.5 font-mono text-[11px] text-[#36495e]">
                                Pending {formatApprovals(fItem)}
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
                      <span>{pinnedSet.has(selected.id) ? 'Pinned' : 'Pin'}</span>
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
                      Checked · {formatCheckedTime(selected.checkedAt)}
                      {selectedFleetItem?.stale ? '(cached)' : ''}
                    </span>
                  </div>
                </div>

                {/* Compact ops summary from /fleet/summary */}
                <div className="grid grid-cols-3 gap-2 rounded-lg border border-[#eaf0f5] bg-[#f8fafc] p-2.5 text-center">
                  <div className="min-w-0">
                    <div className="text-[11px] text-[#5a6d82]">Version</div>
                    <div className="mt-0.5 truncate font-mono text-xs font-semibold text-[#172536]">
                      {selected.health === 'available' && selected.version ? selected.version : '—'}
                    </div>
                  </div>
                  <div className="min-w-0 border-x border-[#eaf0f5]">
                    <div className="text-[11px] text-[#5a6d82]">Pending review</div>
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

                {selected.gateway && (
                  <section className="rounded-lg border border-[#d8e1ed] p-3 text-xs text-[#36495e]">
                    <h4 className="mb-2 font-semibold">APISIX Gateway · {selected.endpointId}</h4>
                    <p>Isolated bridge · Management mTLS {selected.gateway.identityConfigured ? 'configured' : 'missing'}</p>
                    <p className="mt-1">
                      Configuration {selected.gateway.configRevision ?? 'unverified'} · Isolation check {selected.gateway.result}
                    </p>
                    {selected.gateway.checkedAt && <time dateTime={selected.gateway.checkedAt}>{selected.gateway.checkedAt}</time>}
                  </section>
                )}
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
                    ? 'Conflicting role bindings at the same level block these actions. Contact an administrator.'
                    : !selected.enabled
                      ? 'This connection is disabled. New actions are blocked.'
                      : selected.health !== 'available'
                        ? `Status “${healthLabel(selected.health)}”. Other authorized workspaces remain available.`
                        : selected.allowedActions.includes('runtime.run')
                          ? 'View summaries and run agents and workflows.'
                          : selected.effectiveRoles.includes('platform_admin')
                            ? 'Platform administrators need a separate Developer or Operator role to start runs.'
                            : 'You can view redacted summaries in scope. Runs and private content are unavailable.'}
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
                    {testingId === selected.id ? 'Checking…' : 'Check connection'}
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
                    Run workflow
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
                      View results
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setRightsDialog(selected)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[#c7d3dd] bg-white px-3 py-1.5 text-xs font-medium hover:bg-[#f2f5f9]"
                  >
                    <ShieldCheck size={14} />
                    View my permissions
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
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDialog({ kind: 'toggle', runtime: selected })}
                    className="rounded-md border border-[#c7d3dd] bg-white px-3 py-1.5 text-xs font-medium hover:bg-[#f2f5f9]"
                  >
                    {selected.enabled ? 'Disable' : 'Enable'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDialog({ kind: 'remove', runtime: selected })}
                    className="rounded-md border border-[#ebb7b9] bg-white px-3 py-1.5 text-xs font-medium text-[#b22e35] hover:bg-[#fdeceb]"
                  >
                    Remove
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
                      <th className="px-3 py-2.5 font-semibold">Name / Team</th>
                      <th className="px-3 py-2.5 font-semibold">Environment</th>
                      <th className="px-3 py-2.5 font-semibold">Status</th>
                      <th className="px-3 py-2.5 font-semibold">Version</th>
                      <th className="px-3 py-2.5 font-semibold">Pending review</th>
                      <th className="px-3 py-2.5 font-semibold">Queue</th>
                      <th className="px-3 py-2.5 font-semibold">Last check</th>
                      <th className="px-3 py-2.5 text-right font-semibold">Actions</th>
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
                              aria-label={isPinned ? `Unpin ${rt.name}` : `Pin ${rt.name}`}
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
                              {isActive ? ' · Current workspace' : ''}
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
                                {testingId === rt.id ? 'Checking…' : 'Recheck'}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleSelectRow(rt)}
                                className="rounded bg-[#224fc4] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#1c41a8]"
                              >
                                Switch
                              </button>
                              <button
                                type="button"
                                onClick={() => setRightsDialog(rt)}
                                aria-label={`View ${rt.name} permissions`}
                                title="View my permissions"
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
                              aria-label={isPinned ? `Unpin ${rt.name}` : `Pin ${rt.name}`}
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
                            {isActive ? ' · Active' : ''}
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
                            <div className="text-[11px] text-[#5a6d82]">Version</div>
                            <div className="mt-0.5 truncate font-mono text-xs font-semibold text-[#172536]">
                              {rt.health === 'available' && rt.version ? rt.version : '—'}
                            </div>
                          </div>
                          <div className="min-w-0 border-x border-[#eaf0f5]">
                            <div className="text-[11px] text-[#5a6d82]">Pending review</div>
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
                            {testingId === rt.id ? 'Checking…' : 'Recheck'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSelectRow(rt)}
                            className="rounded bg-[#224fc4] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#1c41a8]"
                          >
                            Switch
                          </button>
                          <button
                            type="button"
                            onClick={() => setRightsDialog(rt)}
                            aria-label={`View ${rt.name} permissions`}
                            title="View my permissions"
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
        <Modal title={`Results · ${reportDialog.runtime.name}`} onClose={() => setReportDialog(null)}>
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className={`rounded-md px-2.5 py-1 text-xs font-semibold ${healthBadgeClass(reportDialog.report.health)}`}>
                {healthLabel(reportDialog.report.health)}
              </span>
              <span className="font-mono text-xs text-[#5a6d82]">
                {new Date(reportDialog.report.checkedAt).toLocaleString('en-US', { hour12: false })}
              </span>
            </div>
            <div className="divide-y divide-[#eaf0f5] rounded-lg border border-[#dbe3ea]">
              {reportDialog.report.checks.map((c) => (
                <div key={c.step} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                  <div>
                    <div className="font-semibold">
                      {c.step === 'health'
                        ? 'Health /health'
                        : c.step === 'info'
                          ? 'Version /info'
                          : 'Configuration /config'}
                    </div>
                    <div className="text-xs text-[#5a6d82]">{c.reason}</div>
                  </div>
                  <span className="shrink-0 font-mono text-xs font-semibold">
                    {stepStateLabel(c.state)}
                  </span>
                </div>
              ))}
            </div>
            <p className="text-xs text-[#5a6d82]">This check skips model runs and optional external services.</p>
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
                Recheck
              </button>
              <button
                type="button"
                onClick={() => setReportDialog(null)}
                className="rounded-md bg-[#224fc4] px-3 py-1.5 text-xs font-semibold text-white"
              >
                Close
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* My Effective Permissions Dialog (MGD-08a) */}
      {rightsDialog && (
        <Modal title="My permissions" onClose={() => setRightsDialog(null)}>
          <div className="space-y-3">
            <p className="text-sm font-medium">
              {rightsDialog.name} · {rightsDialog.environment} ·{' '}
              {rightsDialog.effectiveRoles.map((r) => ROLE_LABELS[r]).join(' / ') || 'No role'}
            </p>
            <div className="max-h-[55vh] divide-y divide-[#eaf0f5] overflow-y-auto rounded-lg border border-[#dbe3ea]">
              {[
                { key: 'runtime.read', label: 'Read summaries' },
                { key: 'runtime.test', label: 'Check connection' },
                { key: 'runtime.run', label: 'Run agents and workflows' },
                { key: 'runtime.cancel.team', label: 'Cancel other members’ runs' },
                { key: 'runtime.schedule.manage', label: 'Manage schedules' },
                { key: 'runtime.queue.manage', label: 'Manage queues' },
                { key: 'secret.read', label: 'Read plaintext credentials (always denied)' },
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
                      {allowed ? 'Allowed' : 'Unauthorized'}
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
        <Modal title="Confirm workflow run" onClose={() => setRunDialog(null)}>
          <form onSubmit={submitWorkflowRun} className="space-y-4">
            <div className="rounded-lg bg-[#eff4fa] p-3 text-xs text-[#36495e]">
              Target host <strong>{runDialog.runtime.name}</strong> · Environment <strong>{runDialog.runtime.environment}</strong> · rev {runDialog.runtime.revision}
            </div>
            {runDialog.loading ? (
              <p className="text-sm text-[#5a6d82]">Loading upstream workflows…</p>
            ) : runDialog.workflows.length === 0 ? (
              <p className="text-sm text-[#5a6d82]">This AgentOS instance returned no runnable workflows.</p>
            ) : (
              <>
                <label className="block space-y-1 text-sm font-semibold">
                  <span>Select workflow</span>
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
                  <span>Run message</span>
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
                Cancel
              </button>
              <button
                type="submit"
                disabled={runDialog.loading || runDialog.submitting || !runDialog.selectedWorkflowId}
                className="rounded-md bg-[#224fc4] px-3.5 py-2 text-sm font-semibold text-white hover:bg-[#1c41a8] disabled:opacity-40"
              >
                {runDialog.submitting ? 'Submitting…' : 'Submit run'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* Disable / Remove Confirmation Dialog (MGD-06a) */}
      {confirmDialog && (
        <Modal
          title={confirmDialog.kind === 'remove' ? 'Unregister AgentOS' : confirmDialog.runtime.enabled ? 'Disable connection' : 'Reactivate connection'}
          onClose={() => setConfirmDialog(null)}
        >
          <div className="space-y-4 text-sm">
            <p>
              Target <strong>{confirmDialog.runtime.name}</strong> ({confirmDialog.runtime.environment})
            </p>
            {confirmDialog.kind === 'remove' ? (
              <p className="text-[#5a6d82]">
                This removes only the registration and its bindings. <strong>Upstream AgentOS data will be preserved</strong>.
              </p>
            ) : (
              <p className="text-[#5a6d82]">
                {confirmDialog.runtime.enabled
                  ? 'Disabling blocks new actions and marks this connection as disabled in fleet statistics.'
                  : 'Reactivating clears the last check time. Check the connection again.'}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDialog(null)}
                className="rounded-md border border-[#c7d3dd] bg-white px-3.5 py-2 text-sm font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void executeConfirm()}
                className={`rounded-md px-3.5 py-2 text-sm font-semibold text-white ${
                  confirmDialog.kind === 'remove' ? 'bg-[#b22e35] hover:bg-[#93242a]' : 'bg-[#224fc4] hover:bg-[#1c41a8]'
                }`}
              >
                {confirmDialog.kind === 'remove' ? 'Confirm removal' : 'Confirm'}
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
            aria-label="Close dialog"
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
        await onSaved(`Registered ${payload.name}`)
      } else if (runtime) {
        await cpFetch(`/runtimes/${runtime.id}`, { method: 'PATCH', body: JSON.stringify(payload) })
        await onSaved(`Updated connection settings for ${payload.name}`)
      }
    } catch (err) {
      if (err instanceof ManagedApiError) {
        if (err.status === 401 && err.source === 'platform') {
          onSessionExpired()
          return
        }
        if (err.status === 409) {
          if (err.code === 'revision_conflict') {
            setError('Version conflict (409). Close the dialog and reload.')
          } else if (err.code === 'config_managed_by_platform') {
            setError('In versioned mode, use Configuration or Tenants & Services to propose runtime changes.')
          } else if (err.code === 'config_managed_by_git') {
            setError('In GitOps mode, use the GitOps workflow to change runtime settings.')
          } else {
            setError('This name is already in use.')
          }
        } else {
          setError(`Save failed (${err.code}).`)
        }
      } else {
        setError('Could not save. Try again later.')
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal title={mode === 'create' ? 'Register AgentOS' : `Edit connection · ${runtime?.name}`} onClose={onClose}>
      {options.endpoints.length === 0 ? (
        <div className="space-y-3 text-sm text-[#5a6d82]">
          <p>No approved destinations configured (CONTROL_PLANE_RUNTIME_OPTIONS).</p>
          <p>Ask operations to configure approved destinations and credential references on the server.</p>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          <label className="block space-y-1 text-sm font-semibold">
            <span>Display name</span>
            <input
              type="text"
              required
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Factory DEV"
              className="h-9 w-full rounded-md border border-[#c7d3dd] bg-white px-3 text-sm font-normal"
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1 text-sm font-semibold">
              <span>Environment</span>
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
              <span>Owning team</span>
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
            <span>Approved server destination</span>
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
            <span>Credential mode</span>
            <select
              value={credentialMode}
              onChange={(e) => setCredentialMode(e.target.value as 'service_account' | 'per_team')}
              className="h-9 w-full rounded-md border border-[#c7d3dd] bg-white px-3 text-sm font-normal"
            >
              <option value="service_account">Service account (shared credentials)</option>
              <option value="per_team">Team credentials</option>
            </select>
          </label>
          <label className="block space-y-1 text-sm font-semibold">
            <span>{credentialMode === 'service_account' ? 'Approved credential reference' : 'Team credential reference'}</span>
            <select
              value={credentialMode === 'service_account' ? credentialId : teamCredentialId}
              onChange={(e) =>
                credentialMode === 'service_account'
                  ? setCredentialId(e.target.value)
                  : setTeamCredentialId(e.target.value)
              }
              className="h-9 w-full rounded-md border border-[#c7d3dd] bg-white px-3 text-sm font-normal"
            >
              <option value="">(No credential assigned)</option>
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
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-md bg-[#224fc4] px-3.5 py-2 text-sm font-semibold text-white hover:bg-[#1c41a8] disabled:opacity-40"
            >
              {submitting ? 'Saving…' : 'Save'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  )
}
