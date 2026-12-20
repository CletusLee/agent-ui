'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  Building2,
  CheckCircle2,
  History,
  LayoutGrid,
  PlayCircle,
  Plus,
  RefreshCw,
  ShieldAlert,
  Table2,
  Undo2,
  Users,
  Workflow
} from 'lucide-react'
import {
  cpFetch,
  ManagedApiError,
  ROLE_LABELS,
  type ManagedRole,
  type ManagedRuntime,
  type ManagedSession,
  type ManagedUser
} from './api'
import ProposalDialog, { type ProposalIntent } from './ProposalDialog'
import { ManagedTenantMembersPanel } from './ManagedTenantMembersPanel'

type CapabilityItem = {
  publicationId: string
  providerTenantId: string
  providerTenantName: string
  environment: 'DEV' | 'UAT' | 'PROD'
  ownerTeamId: string
  ownerTeamName: string
  serviceCategory: string
  component: { kind: string; id: string }
  contractVersion: string
  inputSchemaRef: string
  outputSchemaRef: string
  dataClasses: string[]
  visibility: 'private' | 'listed'
  allowedTenantIds?: string[]
  isolation: string
  revision: number
  appliedCommit: string | null
  subscriptionStatus: string
  bindingId: string | null
  bindingRevision: number | null
  consumerRuntimeId: string | null
  workflowId: string | null
  stepId: string | null
  maxConcurrentRuns: number | null
  timeoutSeconds: number | null
  expiresAt: string | null
  personalPermission: { canRun: boolean; reasonCode: string }
  pendingChange: { changeId: string; status: string; prRef: string | null; op: string; reason: string } | null
  availableActions: string[]
}

type ConsumerBindingRow = {
  bindingId: string
  consumerTenantId: string
  consumerTenantName: string
  environment: 'DEV' | 'UAT' | 'PROD'
  contractVersion: string
  actions: string[]
  maxConcurrentRuns: number
  timeoutSeconds: number
  expiresAt: string
  status: string
  appliedCommit: string
  revision: number
}

type ChangeItem = {
  changeId: string
  changeRevision?: number
  scopeType: string
  tenantId: string | null
  environment: string | null
  reason: string
  status: string
  prRef: string | null
  baseCommit: string
  appliedCommit: string | null
  isMine?: boolean
  canWithdraw?: boolean
  canReview?: boolean
  approvalRequirements?: Array<{ rule: string; role: string; tenantId?: string; description: string }>
  decisions?: Array<{ reviewerId: string; reviewerName: string; role: string; decision: string; reason: string }>
  createdAt: string
}

type RevisionItem = {
  id: string
  resourceKey: string
  kind: string
  resourceId: string
  tenantId: string | null
  environment: string | null
  revision: number
  previousRevision: number | null
  reason: string
  actorName: string
  source: string
  restoredFromRevision: number | null
  snapshot?: { spec?: { name?: string; quota?: { maxConcurrentRuns?: number } } } | null
  createdAt: string
}

type ConfigResourceRow = {
  key: string
  kind: string
  id: string
  tenantId: string | null
  environment: string | null
  revision: number
  quotaLimits?: { approvedMaxConcurrentRuns: number; hardMaxConcurrentRuns: number } | null
  applied: {
    apiVersion: string
    kind: string
    metadata: { id: string; tenantId?: string; environment?: string }
    spec: Record<string, unknown>
  }
  availableActions: string[]
}

type PreflightResponse = {
  workflowId: string
  consumerRuntimeId: string
  environment: string
  canStart: boolean
  steps: Array<{
    stepId: string
    mode: 'local' | 'remote'
    version: string | null
    status: 'ready' | 'blocked'
    reasonCode: string
    providerTenantId: string | null
    publicationId: string | null
  }>
}

const CATEGORIES = [
  { id: '', label: '全部類別' },
  { id: 'development', label: 'Development' },
  { id: 'knowledge', label: 'Knowledge' },
  { id: 'testing', label: 'Testing' },
  { id: 'evaluation', label: 'Evaluation' },
  { id: 'security', label: 'Security' },
  { id: 'operations', label: 'Operations' }
]

const STATUS_STYLE: Record<string, { label: string; tone: string; tint: string; dashed: boolean }> = {
  active: { label: '已授權', tone: '#087257', tint: '#e0f6ee', dashed: false },
  pending: { label: '待審核', tone: '#935307', tint: '#fff1d6', dashed: true },
  not_subscribed: { label: '未訂閱', tone: '#a32e39', tint: '#ffeaed', dashed: true },
  expired: { label: '已過期', tone: '#a32e39', tint: '#ffeaed', dashed: true },
  revoked: { label: '已撤銷', tone: '#a32e39', tint: '#ffeaed', dashed: true },
  emergency_suspended: { label: '緊急封鎖', tone: '#a32e39', tint: '#ffeaed', dashed: true }
}

const CHANGE_STATUS_LABELS: Record<string, string> = {
  draft: '草稿',
  in_review: '審核中',
  merged: '已核准（待套用）',
  applying: '套用中',
  applied: '已套用',
  blocked: '已核准，待移轉',
  rejected: '已退回',
  superseded: '已取代',
  failed: '套用失敗',
  withdrawn: '已撤回'
}

const PERSONAL_REASON_LABELS: Record<string, string> = {
  allowed: '可執行',
  personal_role_read_only: '單位已授權，但本人僅唯讀（無 runtime.run）',
  role_binding_conflict: '本人角色綁定衝突，已停用執行',
  not_subscribed: '單位尚未訂閱',
  expired: '單位訂閱已過期',
  emergency_suspended: '目前緊急封鎖中',
  revoked: '單位訂閱已撤銷'
}

function getToneForCap(cap: CapabilityItem) {
  if (cap.pendingChange && cap.subscriptionStatus !== 'active') return STATUS_STYLE.pending
  return STATUS_STYLE[cap.subscriptionStatus] ?? STATUS_STYLE.not_subscribed
}

function RelWires({
  items,
  selectedIndex,
  direction
}: {
  items: CapabilityItem[]
  selectedIndex: number
  direction: 'left' | 'right'
}) {
  const n = Math.max(1, items.length)
  return (
    <svg
      className="hidden h-full w-full overflow-visible lg:block"
      viewBox="0 0 100 320"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {items.map((item, idx) => {
        const tone = getToneForCap(item)
        const yNode = ((idx + 0.5) / n) * 320
        const yHub = 160
        const active = idx === selectedIndex
        const d =
          direction === 'left'
            ? `M 0 ${yHub} C 45 ${yHub}, 55 ${yNode}, 100 ${yNode}`
            : `M 0 ${yNode} C 45 ${yNode}, 55 ${yHub}, 100 ${yHub}`
        return (
          <path
            key={`${item.providerTenantId}:${item.environment}:${item.publicationId}`}
            d={d}
            fill="none"
            stroke={tone.tone}
            strokeWidth={active ? 3 : 2}
            strokeDasharray={tone.dashed ? '6 5' : undefined}
            strokeOpacity={active ? 1 : 0.45}
          />
        )
      })}
    </svg>
  )
}

export default function ManagedTenantsServices({
  tenantId,
  tenantName,
  session,
  runtimes,
  onSessionExpired
}: {
  tenantId: string
  tenantName: string
  session: ManagedSession
  runtimes: ManagedRuntime[]
  onSessionExpired: () => void
  onRequestSubscribe?: (cap: CapabilityItem) => void
}) {
  const isVersioned = session.configMode === 'versioned'
  const canProposeTenant = session.isPlatformAdmin && (isVersioned || session.configMode === 'gitops')
  const [subTab, setSubTab] = useState<'capabilities' | 'members' | 'tenant' | 'requests'>(tenantId ? 'capabilities' : 'tenant')
  const [view, setView] = useState<'shared' | 'owned'>('shared')
  const [displayMode, setDisplayMode] = useState<'graph' | 'table'>('graph')
  const [envFilter, setEnvFilter] = useState<string>('')
  const [category, setCategory] = useState<string>('')
  const [statusFilter, setStatusFilter] = useState<string>('')
  const [searchQuery, setSearchQuery] = useState<string>('')
  const [page, setPage] = useState(1)
  const pageSize = displayMode === 'graph' ? 5 : 25

  const [capabilities, setCapabilities] = useState<CapabilityItem[]>([])
  const [summary, setSummary] = useState({ total: 0, active: 0, pending: 0, notSubscribed: 0 })
  const [totalPages, setTotalPages] = useState(1)
  const [totalItems, setTotalItems] = useState(0)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [consumerBindings, setConsumerBindings] = useState<ConsumerBindingRow[]>([])
  const [consumerSearch, setConsumerSearch] = useState('')
  const [consumerPage, setConsumerPage] = useState(1)
  const [consumerTotalPages, setConsumerTotalPages] = useState(1)

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const generationRef = useRef(0)

  const [proposalIntent, setProposalIntent] = useState<ProposalIntent | null>(null)

  // Live pending review count badge on 變更中心 tab
  const [pendingBadgeCount, setPendingBadgeCount] = useState(0)

  // Change Center state
  const [changeCenterView, setChangeCenterView] = useState<'reviewable' | 'mine' | 'history'>(
    isVersioned ? 'reviewable' : 'mine'
  )
  const [requests, setRequests] = useState<ChangeItem[]>([])
  const [revisions, setRevisions] = useState<RevisionItem[]>([])
  const [requestsScope, setRequestsScope] = useState<'tenant' | 'platform'>(
    session.isPlatformAdmin ? 'platform' : 'tenant'
  )
  const [requestsLoading, setRequestsLoading] = useState(false)
  const [withdrawingId, setWithdrawingId] = useState<string | null>(null)
  const [decidingId, setDecidingId] = useState<string | null>(null)
  const [rejectReasonById, setRejectReasonById] = useState<Record<string, string>>({})

  // Members & Roles state
  const [roleBindings, setRoleBindings] = useState<ConfigResourceRow[]>([])
  const [teams, setTeams] = useState<ConfigResourceRow[]>([])
  const [users, setUsers] = useState<ManagedUser[]>([])
  const [membersLoading, setMembersLoading] = useState(false)

  // Tenant Settings inline form & history state (.rev-hero)
  const [tenantResources, setTenantResources] = useState<ConfigResourceRow[]>([])
  const [tenantRevisions, setTenantRevisions] = useState<RevisionItem[]>([])
  const [tenantLoading, setTenantLoading] = useState(false)
  const [unitNameInput, setUnitNameInput] = useState('')
  const [unitQuotaInput, setUnitQuotaInput] = useState<number>(20)
  const [unitReasonInput, setUnitReasonInput] = useState('')
  const [unitSaving, setUnitSaving] = useState(false)

  // Preflight state
  const [preflightWorkflowId, setPreflightWorkflowId] = useState('software-delivery')
  const [preflightRuntimeId, setPreflightRuntimeId] = useState(runtimes[0]?.id ?? '')
  const [preflightEnv, setPreflightEnv] = useState<'DEV' | 'UAT' | 'PROD'>(runtimes[0]?.environment ?? 'UAT')
  const [preflightResult, setPreflightResult] = useState<PreflightResponse | null>(null)
  const [preflightLoading, setPreflightLoading] = useState(false)
  const preflightGeneration = useRef(0)

  const invalidatePreflight = () => {
    preflightGeneration.current += 1
    setPreflightResult(null)
    setPreflightLoading(false)
  }

  const isAdmin = session.isPlatformAdmin || session.managedTeamIds.length > 0

  useEffect(() => {
    if (!preflightRuntimeId && runtimes[0]) {
      invalidatePreflight()
      setPreflightRuntimeId(runtimes[0].id)
      setPreflightEnv(runtimes[0].environment)
    }
  }, [runtimes, preflightRuntimeId])

  useEffect(() => {
    invalidatePreflight()
    return () => { preflightGeneration.current += 1 }
  }, [tenantId])

  const loadPendingBadge = useCallback(async () => {
    if (!isVersioned) return
    try {
      const [tRes, pRes] = await Promise.all([
        tenantId ? cpFetch<{ items: ChangeItem[] }>(`/tenants/${encodeURIComponent(tenantId)}/config/changes?reviewable=true`).catch(() => ({ items: [] })) : { items: [] },
        session.isPlatformAdmin
          ? cpFetch<{ items: ChangeItem[] }>('/platform/config/changes?reviewable=true').catch(() => ({ items: [] }))
          : Promise.resolve({ items: [] })
      ])
      const ids = new Set([...(tRes.items ?? []).map((i) => i.changeId), ...(pRes.items ?? []).map((i) => i.changeId)])
      setPendingBadgeCount(ids.size)
    } catch {
      // ignore badge fetch errors
    }
  }, [isVersioned, tenantId, session.isPlatformAdmin])

  useEffect(() => {
    void loadPendingBadge()
  }, [loadPendingBadge])

  const loadCapabilities = useCallback(async () => {
    if (!tenantId) return
    const gen = ++generationRef.current
    setLoading(true)
    setError(null)
    try {
      const params = new URLSearchParams({
        view,
        page: String(page),
        pageSize: String(pageSize)
      })
      if (envFilter) params.set('environment', envFilter)
      if (category) params.set('serviceCategory', category)
      if (statusFilter) params.set('status', statusFilter)
      if (searchQuery.trim()) params.set('q', searchQuery.trim())

      const capRes = await cpFetch<{
        summary?: { total: number; active: number; pending: number; notSubscribed: number }
        pagination?: { page: number; pageSize: number; totalItems: number; totalPages: number }
        items: CapabilityItem[]
      }>(`/tenants/${encodeURIComponent(tenantId)}/capabilities?${params}`)

      if (gen !== generationRef.current) return
      const items = capRes.items ?? []
      setCapabilities(items)
      setSummary(capRes.summary ?? { total: items.length, active: 0, pending: 0, notSubscribed: 0 })
      setTotalItems(capRes.pagination?.totalItems ?? items.length)
      setTotalPages(capRes.pagination?.totalPages ?? 1)
      if (items.length > 0 && !items.some((i) => `${i.providerTenantId}:${i.environment}:${i.publicationId}` === selectedKey)) {
        setSelectedKey(`${items[0].providerTenantId}:${items[0].environment}:${items[0].publicationId}`)
      }
    } catch (err) {
      if (gen !== generationRef.current) return
      if (err instanceof ManagedApiError && err.status === 401 && err.source === 'platform') {
        onSessionExpired()
        return
      }
      setError(err instanceof ManagedApiError ? `讀取失敗（${err.code}）` : '無法載入能力授權資料。')
    } finally {
      if (gen === generationRef.current) setLoading(false)
    }
  }, [tenantId, view, page, pageSize, envFilter, category, statusFilter, searchQuery, selectedKey, onSessionExpired])

  useEffect(() => {
    void loadCapabilities()
  }, [loadCapabilities])

  const selectedIndex = useMemo(
    () => Math.max(0, capabilities.findIndex((c) => `${c.providerTenantId}:${c.environment}:${c.publicationId}` === selectedKey)),
    [capabilities, selectedKey]
  )
  const selectedCap = useMemo(
    () => capabilities.find((c) => `${c.providerTenantId}:${c.environment}:${c.publicationId}` === selectedKey) ?? null,
    [capabilities, selectedKey]
  )

  const loadConsumerBindings = useCallback(async () => {
    if (!selectedCap || view !== 'owned' || !selectedCap.availableActions.includes('view_consumer_bindings')) {
      setConsumerBindings([])
      return
    }
    try {
      const params = new URLSearchParams({ environment: selectedCap.environment, page: String(consumerPage), pageSize: '25' })
      if (consumerSearch.trim()) params.set('q', consumerSearch.trim())
      const res = await cpFetch<{ pagination?: { totalPages: number }; items: ConsumerBindingRow[] }>(
        `/tenants/${encodeURIComponent(tenantId)}/publications/${encodeURIComponent(selectedCap.publicationId)}/bindings?${params}`
      )
      setConsumerBindings(res.items ?? [])
      setConsumerTotalPages(res.pagination?.totalPages ?? 1)
    } catch {
      setConsumerBindings([])
    }
  }, [selectedCap, view, tenantId, consumerPage, consumerSearch])

  useEffect(() => {
    void loadConsumerBindings()
  }, [loadConsumerBindings])

  const loadTenantSettings = useCallback(async () => {
    if (!tenantId) return
    setTenantLoading(true)
    setError(null)
    try {
      const path = session.isPlatformAdmin
        ? '/platform/config/resources?kind=Tenant&pageSize=100'
        : `/tenants/${encodeURIComponent(tenantId)}/config/resources?kind=Tenant&pageSize=100`
      const res = await cpFetch<{ items: ConfigResourceRow[] }>(path)
      setTenantResources(res.items ?? [])
      const current = (res.items ?? []).find((t) => t.id === tenantId)
      if (current) {
        setUnitNameInput(String(current.applied.spec.name ?? tenantName))
        const q = (current.applied.spec.quota as Record<string, unknown>) ?? {}
        setUnitQuotaInput(Number(q.maxConcurrentRuns ?? 20))
      }
      if (isVersioned && session.isPlatformAdmin) {
        const revRes = await cpFetch<{ items: RevisionItem[] }>(
          `/platform/config/revisions?kind=Tenant&id=${encodeURIComponent(tenantId)}&pageSize=20`
        ).catch(() => ({ items: [] }))
        setTenantRevisions(revRes.items ?? [])
      } else {
        setTenantRevisions([])
      }
    } catch {
      setTenantResources([])
    } finally {
      setTenantLoading(false)
    }
  }, [tenantId, tenantName, session.isPlatformAdmin, isVersioned])

  const currentTenantRow = useMemo(
    () => tenantResources.find((t) => t.id === tenantId) ?? null,
    [tenantResources, tenantId]
  )

  const loadRequests = useCallback(async () => {
    setRequestsLoading(true)
    setError(null)
    try {
      const base =
        requestsScope === 'platform' && session.isPlatformAdmin
          ? '/platform/config'
          : `/tenants/${encodeURIComponent(tenantId)}/config`
      if (changeCenterView === 'history') {
        const revRes = await cpFetch<{ items: RevisionItem[] }>(`${base}/revisions?pageSize=50`)
        setRevisions(revRes.items ?? [])
        setRequests([])
      } else {
        const query = changeCenterView === 'reviewable' ? 'reviewable=true' : 'mine=true'
        const res = await cpFetch<{ items: ChangeItem[] }>(`${base}/changes?${query}`)
        setRequests(res.items ?? [])
      }
    } catch (err) {
      if (err instanceof ManagedApiError && err.status === 401 && err.source === 'platform') {
        onSessionExpired()
        return
      }
      setError(err instanceof ManagedApiError ? `讀取變更中心失敗（${err.code}）` : '無法載入變更中心資料。')
    } finally {
      setRequestsLoading(false)
    }
  }, [tenantId, requestsScope, changeCenterView, session.isPlatformAdmin, onSessionExpired])

  const loadMembersData = useCallback(async () => {
    setMembersLoading(true)
    setError(null)
    try {
      const [rbRes, teamRes] = await Promise.all([
        cpFetch<{ items: ConfigResourceRow[] }>(`/tenants/${encodeURIComponent(tenantId)}/config/resources?kind=RoleBinding&pageSize=100`),
        cpFetch<{ items: ConfigResourceRow[] }>(`/tenants/${encodeURIComponent(tenantId)}/config/resources?kind=Team&pageSize=100`)
      ])
      setRoleBindings(rbRes.items ?? [])
      setTeams(teamRes.items ?? [])
      if (isAdmin) {
        const userRes = await cpFetch<{ items: ManagedUser[] }>('/users')
        setUsers(userRes.items ?? [])
      } else {
        setUsers([])
      }
    } catch (err) {
      if (err instanceof ManagedApiError && err.status === 401 && err.source === 'platform') {
        onSessionExpired()
        return
      }
      setError(err instanceof ManagedApiError ? `讀取成員與角色失敗（${err.code}）` : '無法載入成員與角色資料。')
    } finally {
      setMembersLoading(false)
    }
  }, [tenantId, isAdmin, onSessionExpired])

  useEffect(() => {
    if (subTab === 'requests') void loadRequests()
    if (subTab === 'members') void loadMembersData()
    if (subTab === 'tenant') void loadTenantSettings()
  }, [subTab, loadRequests, loadMembersData, loadTenantSettings])

  // Inline Tenant Direct Save or Review Submit (.rev-hero #unitForm)
  const currentQuotaVal = Number(((currentTenantRow?.applied.spec.quota as Record<string, unknown>) ?? {}).maxConcurrentRuns ?? 20)
  const currentNameVal = String(currentTenantRow?.applied.spec.name ?? tenantName)
  const approvedLimit = currentTenantRow?.quotaLimits?.approvedMaxConcurrentRuns ?? 30
  const hardLimit = currentTenantRow?.quotaLimits?.hardMaxConcurrentRuns ?? 100
  const unitDirty = unitNameInput.trim() !== currentNameVal || Number(unitQuotaInput) !== currentQuotaVal
  const unitInvalid = !unitNameInput.trim() || !Number.isInteger(Number(unitQuotaInput)) || Number(unitQuotaInput) < 1 || Number(unitQuotaInput) > hardLimit
  const unitNeedsReview = !unitInvalid && Number(unitQuotaInput) > approvedLimit

  async function handleInlineUnitSubmit(e: FormEvent) {
    e.preventDefault()
    if (!currentTenantRow || !unitDirty || unitInvalid) return
    const nextDoc = {
      apiVersion: 'agent-platform/v1alpha1',
      kind: 'Tenant',
      metadata: { id: currentTenantRow.id },
      spec: {
        orgUnitId: String(currentTenantRow.applied.spec.orgUnitId ?? currentTenantRow.id),
        name: unitNameInput.trim(),
        isolationMode: String(currentTenantRow.applied.spec.isolationMode ?? 'dedicated_schema'),
        environments: (currentTenantRow.applied.spec.environments as string[]) ?? ['DEV', 'UAT', 'PROD'],
        quota: { ...((currentTenantRow.applied.spec.quota as Record<string, unknown>) ?? {}), maxConcurrentRuns: Number(unitQuotaInput) }
      }
    }

    if (unitNeedsReview) {
      if (!unitReasonInput.trim()) {
        setError(`配額 ${unitQuotaInput} 超過核定額度 ${approvedLimit}，請先填寫變更說明再送審。`)
        return
      }
      setUnitSaving(true)
      setError(null)
      setNotice(null)
      try {
        const plan = await cpFetch<{ planId: string; digest: string; ok: boolean; decision: string; blockingReasons: Array<{ message: string }> }>(
          '/platform/config/plans',
          {
            method: 'POST',
            body: JSON.stringify({
              changes: [{ op: 'update', kind: 'Tenant', id: currentTenantRow.id, expectedRevision: currentTenantRow.revision, document: nextDoc, reason: unitReasonInput.trim() }]
            })
          }
        )
        if (!plan.ok) {
          setError(plan.blockingReasons.map((b) => b.message).join('、') || '驗證未通過。')
          return
        }
        const sub = await cpFetch<{ changeId: string; status: string }>('/platform/config/changes', {
          method: 'POST',
          headers: { 'Idempotency-Key': `unit-rev-${plan.planId.slice(0, 12)}` },
          body: JSON.stringify({ planId: plan.planId, digest: plan.digest, intent: 'submit', reason: unitReasonInput.trim() })
        })
        setNotice(`已送出超額申請（${sub.changeId.slice(0, 8)}），狀態：審核中。原生效值 v${currentTenantRow.revision} 維持不變，請由另一位平台管理員於「變更中心 → 待我審核」核准。`)
        setUnitReasonInput('')
        await Promise.all([loadTenantSettings(), loadPendingBadge()])
      } catch (err) {
        setError(err instanceof ManagedApiError ? `送審失敗（${err.code}）` : '無法送出申請。')
      } finally {
        setUnitSaving(false)
      }
      return
    }

    // Direct save path (immediate applied v+1, no modal!)
    setUnitSaving(true)
    setError(null)
    setNotice(null)
    try {
      const plan = await cpFetch<{ planId: string; digest: string; ok: boolean; decision: string; blockingReasons: Array<{ message: string }> }>(
        '/platform/config/plans',
        {
          method: 'POST',
          body: JSON.stringify({
            changes: [{ op: 'update', kind: 'Tenant', id: currentTenantRow.id, expectedRevision: currentTenantRow.revision, document: nextDoc, reason: unitReasonInput.trim() || '直接儲存租戶設定' }]
          })
        }
      )
      if (!plan.ok || plan.decision !== 'direct') {
        setError(plan.blockingReasons.map((b) => b.message).join('、') || '此變更無法直接儲存，請送審。')
        return
      }
      const saved = await cpFetch<{ status: string; results?: Array<{ revision: number }> }>('/platform/config/changes', {
        method: 'POST',
        headers: { 'Idempotency-Key': `unit-save-${plan.planId.slice(0, 12)}` },
        body: JSON.stringify({ planId: plan.planId, digest: plan.digest, intent: 'save', reason: unitReasonInput.trim() || '直接儲存租戶設定' })
      })
      const newRev = saved.results?.[0]?.revision ?? currentTenantRow.revision + 1
      setNotice(`已儲存並立即生效：v${newRev}（並行上限 ${unitQuotaInput}）。`)
      setUnitReasonInput('')
      await loadTenantSettings()
    } catch (err) {
      setError(err instanceof ManagedApiError ? `儲存失敗（${err.code}）` : '無法儲存變更。')
    } finally {
      setUnitSaving(false)
    }
  }

  async function handleWithdraw(item: ChangeItem) {
    setWithdrawingId(item.changeId)
    setError(null)
    setNotice(null)
    try {
      const path =
        item.scopeType === 'platform'
          ? `/platform/config/changes/${encodeURIComponent(item.changeId)}/withdraw`
          : `/tenants/${encodeURIComponent(tenantId)}/config/changes/${encodeURIComponent(item.changeId)}/withdraw`
      await cpFetch(path, { method: 'POST' })
      setNotice(`已撤回申請 ${item.prRef ?? item.changeId.slice(0, 8)}，已套用設定不受影響。`)
      await Promise.all([loadRequests(), loadPendingBadge()])
    } catch (err) {
      if (err instanceof ManagedApiError && err.status === 409) {
        setError('此申請狀態已變更，已為您重新載入。')
        await loadRequests()
      } else {
        setError(err instanceof ManagedApiError ? `撤回失敗（${err.code}）` : '無法撤回申請。')
      }
    } finally {
      setWithdrawingId(null)
    }
  }

  async function handleDecision(item: ChangeItem, decision: 'approve' | 'reject') {
    const rejectReason = (rejectReasonById[item.changeId] ?? '').trim()
    if (decision === 'reject' && !rejectReason) {
      setError('退回申請時必須填寫原因。')
      return
    }
    setDecidingId(item.changeId)
    setError(null)
    setNotice(null)
    try {
      const base =
        item.scopeType === 'platform'
          ? '/platform/config'
          : `/tenants/${encodeURIComponent(tenantId)}/config`
      const idemKey = `dec-${item.changeId.slice(0, 8)}-r${item.changeRevision ?? 1}-${decision}`
      const res = await cpFetch<{ status: string; changeRevision: number; missingApprovals?: Array<{ description: string }> }>(
        `${base}/changes/${encodeURIComponent(item.changeId)}/decisions`,
        {
          method: 'POST',
          headers: { 'Idempotency-Key': idemKey },
          body: JSON.stringify({
            decision,
            expectedChangeRevision: item.changeRevision ?? 1,
            reason: decision === 'reject' ? rejectReason : '核准通過'
          })
        }
      )
      if (res.status === 'applied') setNotice('已核准並完成套用！新版本已生效。')
      else if (res.status === 'in_review') setNotice(`已記錄您的核准，尚待其他必要審核方確認（${res.missingApprovals?.map((m) => m.description).join('、') ?? ''}）。`)
      else if (res.status === 'rejected') setNotice('已退回此申請，原生效值維持不變。')
      else if (res.status === 'blocked') setNotice('已核准，但因相依條件阻擋，目前標記為「已核准，待移轉」。')
      await Promise.all([loadRequests(), loadCapabilities(), loadTenantSettings(), loadPendingBadge()])
    } catch (err) {
      if (err instanceof ManagedApiError && (err.status === 409 || err.status === 412)) {
        setError(`申請狀態已更新（${err.code}），已重新載入。`)
        await loadRequests()
      } else {
        setError(err instanceof ManagedApiError ? `審核失敗（${err.code}）` : '無法送出審核決定。')
      }
    } finally {
      setDecidingId(null)
    }
  }

  async function runPreflight() {
    if (!preflightRuntimeId || !preflightWorkflowId.trim()) return
    const generation = ++preflightGeneration.current
    setPreflightResult(null)
    setPreflightLoading(true)
    setError(null)
    try {
      const res = await cpFetch<PreflightResponse>(
        `/tenants/${encodeURIComponent(tenantId)}/workflows/${encodeURIComponent(preflightWorkflowId.trim())}/preflight`,
        { method: 'POST', body: JSON.stringify({ consumerRuntimeId: preflightRuntimeId, environment: preflightEnv }) }
      )
      if (generation === preflightGeneration.current) setPreflightResult(res)
    } catch (err) {
      if (generation !== preflightGeneration.current) return
      if (err instanceof ManagedApiError && err.status === 401 && err.source === 'platform') {
        onSessionExpired()
        return
      }
      setError(err instanceof ManagedApiError ? `預檢失敗（${err.code}）` : '無法執行流程預檢。')
    } finally {
      if (generation === preflightGeneration.current) setPreflightLoading(false)
    }
  }

  // Proposal dialog builders
  function openSubscribeProposal(cap: CapabilityItem) {
    const matchingRuntimes = runtimes.filter((r) => r.environment === cap.environment)
    const defaultRt = matchingRuntimes[0]?.id ?? runtimes[0]?.id ?? ''
    setProposalIntent({
      title: `申請訂閱：${cap.publicationId}`,
      subtitle: `使用方 ${tenantName} → 提供方 ${cap.providerTenantName}（${cap.environment} · ${cap.contractVersion}）`,
      scopeType: 'tenant',
      tenantId,
      environment: cap.environment,
      op: 'create',
      kind: 'ServiceSubscription',
      resourceId: `sub-${cap.publicationId}`,
      fields: [
        { name: 'consumerRuntimeId', label: '使用方 Runtime', type: 'select', required: true, options: matchingRuntimes.map((r) => ({ value: r.id, label: `${r.name} (${r.environment})` })) },
        { name: 'workflowId', label: '綁定流程 ID', type: 'text', required: true },
        { name: 'stepId', label: '綁定步驟 ID', type: 'text', required: true },
        { name: 'maxConcurrentRuns', label: '並行上限', type: 'number', required: true, min: 1, max: 100 },
        { name: 'timeoutSeconds', label: '逾時秒數', type: 'number', required: true, min: 1, max: 3600 },
        { name: 'expiresAt', label: '到期日', type: 'date', required: true }
      ],
      initialValues: {
        consumerRuntimeId: defaultRt,
        workflowId: 'software-delivery',
        stepId: cap.serviceCategory === 'knowledge' ? 'impact' : cap.serviceCategory === 'testing' ? 'regression' : 'step',
        maxConcurrentRuns: 5,
        timeoutSeconds: 30,
        expiresAt: '2027-12-31'
      },
      buildDocument: (v) => ({
        apiVersion: 'agent-platform/v1alpha1',
        kind: 'ServiceSubscription',
        metadata: { tenantId, environment: cap.environment, id: `sub-${cap.publicationId}` },
        spec: {
          providerTenantId: cap.providerTenantId,
          publicationId: cap.publicationId,
          contractVersion: cap.contractVersion,
          consumerRuntimeId: String(v.consumerRuntimeId),
          workflowId: String(v.workflowId),
          stepId: String(v.stepId),
          actions: ['invoke'],
          maxConcurrentRuns: Number(v.maxConcurrentRuns),
          timeoutSeconds: Number(v.timeoutSeconds),
          expiresAt: `${String(v.expiresAt)}T00:00:00Z`
        }
      })
    })
  }

  function openUpdateSubscriptionProposal(cap: CapabilityItem) {
    if (!cap.bindingId) return
    setProposalIntent({
      title: `修改授權：${cap.bindingId}`,
      subtitle: `${cap.publicationId}（${cap.environment}）· 審核期間維持原有效值`,
      scopeType: 'tenant',
      tenantId,
      environment: cap.environment,
      op: 'update',
      kind: 'ServiceSubscription',
      resourceId: cap.bindingId,
      expectedRevision: cap.bindingRevision ?? undefined,
      currentDisplay: [
        { label: '並行上限', value: String(cap.maxConcurrentRuns ?? '-') },
        { label: '逾時秒數', value: `${cap.timeoutSeconds ?? '-'}s` },
        { label: '到期日', value: cap.expiresAt ? cap.expiresAt.slice(0, 10) : '-' }
      ],
      fields: [
        { name: 'maxConcurrentRuns', label: '新並行上限', type: 'number', required: true, min: 1, max: 100 },
        { name: 'timeoutSeconds', label: '新逾時秒數', type: 'number', required: true, min: 1, max: 3600 },
        { name: 'expiresAt', label: '新到期日', type: 'date', required: true }
      ],
      initialValues: {
        maxConcurrentRuns: cap.maxConcurrentRuns ?? 5,
        timeoutSeconds: cap.timeoutSeconds ?? 30,
        expiresAt: cap.expiresAt ? cap.expiresAt.slice(0, 10) : '2027-12-31'
      },
      buildDocument: (v) => ({
        apiVersion: 'agent-platform/v1alpha1',
        kind: 'ServiceSubscription',
        metadata: { tenantId, environment: cap.environment, id: cap.bindingId! },
        spec: {
          providerTenantId: cap.providerTenantId,
          publicationId: cap.publicationId,
          contractVersion: cap.contractVersion,
          consumerRuntimeId: cap.consumerRuntimeId ?? '',
          workflowId: cap.workflowId ?? 'software-delivery',
          stepId: cap.stepId ?? 'impact',
          actions: ['invoke'],
          maxConcurrentRuns: Number(v.maxConcurrentRuns),
          timeoutSeconds: Number(v.timeoutSeconds),
          expiresAt: `${String(v.expiresAt)}T00:00:00Z`
        }
      })
    })
  }

  function openRevokeSubscriptionProposal(cap: CapabilityItem) {
    if (!cap.bindingId) return
    setProposalIntent({
      title: `撤銷授權：${cap.bindingId}`,
      subtitle: `影響流程：${cap.workflowId ?? '-'} / ${cap.stepId ?? '-'}`,
      scopeType: 'tenant',
      tenantId,
      environment: cap.environment,
      op: 'delete',
      kind: 'ServiceSubscription',
      resourceId: cap.bindingId,
      expectedRevision: cap.bindingRevision ?? undefined,
      destructiveNotice: '撤銷後該流程步驟將無法呼叫此服務。送審期間原授權仍有效。',
      fields: [],
      initialValues: {},
      buildDocument: () => ({})
    })
  }

  function openUpdatePublicationProposal(cap: CapabilityItem) {
    setProposalIntent({
      title: `修改可見範圍：${cap.publicationId}`,
      subtitle: `契約版本 ${cap.contractVersion} 不可原地變更，縮小範圍須先處理相依訂閱。`,
      scopeType: 'tenant',
      tenantId,
      environment: cap.environment,
      op: 'update',
      kind: 'SharedService',
      resourceId: cap.publicationId,
      expectedRevision: cap.revision,
      currentDisplay: [
        { label: '可見範圍', value: cap.visibility },
        { label: '允許租戶', value: (cap.allowedTenantIds ?? []).join(', ') || '（無）' }
      ],
      fields: [
        { name: 'visibility', label: '可見範圍', type: 'select', required: true, options: [{ value: 'listed', label: 'listed（僅名單內租戶可探索）' }, { value: 'private', label: 'private（僅本單位私有）' }] },
        { name: 'allowedTenantIds', label: '允許探索的租戶 ID（逗號分隔）', type: 'text', placeholder: 'payment-dev, insurance' }
      ],
      initialValues: { visibility: cap.visibility, allowedTenantIds: (cap.allowedTenantIds ?? []).join(', ') },
      buildDocument: (v) => ({
        apiVersion: 'agent-platform/v1alpha1',
        kind: 'SharedService',
        metadata: { tenantId, environment: cap.environment, id: cap.publicationId },
        spec: {
          ownerTeamId: cap.ownerTeamId,
          serviceCategory: cap.serviceCategory,
          runtimeId: runtimes.find((r) => r.environment === cap.environment)?.id ?? '',
          component: cap.component,
          contractVersion: cap.contractVersion,
          inputSchemaRef: cap.inputSchemaRef,
          outputSchemaRef: cap.outputSchemaRef,
          dataClasses: cap.dataClasses,
          visibility: String(v.visibility),
          allowedTenantIds: String(v.allowedTenantIds ?? '').split(',').map((s) => s.trim()).filter(Boolean),
          isolation: cap.isolation
        }
      })
    })
  }

  function openUnpublishProposal(cap: CapabilityItem) {
    setProposalIntent({
      title: `下架共用能力：${cap.publicationId}`,
      subtitle: `${cap.environment} · 若仍有使用單位訂閱，系統將阻擋下架。`,
      scopeType: 'tenant',
      tenantId,
      environment: cap.environment,
      op: 'delete',
      kind: 'SharedService',
      resourceId: cap.publicationId,
      expectedRevision: cap.revision,
      destructiveNotice: '下架前必須確認所有相依訂閱已移轉或撤銷。',
      fields: [],
      initialValues: {},
      buildDocument: () => ({})
    })
  }

  function openProviderRevokeConsumerProposal(cap: CapabilityItem, row: ConsumerBindingRow) {
    setProposalIntent({
      title: `提供方撤銷授權：${row.consumerTenantName}`,
      subtitle: `發布 ${cap.publicationId} · 綁定 ${row.bindingId}`,
      scopeType: 'tenant',
      tenantId,
      environment: row.environment,
      op: 'delete',
      kind: 'ServiceSubscription',
      resourceId: row.bindingId,
      expectedRevision: row.revision,
      destructiveNotice: '僅撤銷指定使用單位對本項發布的訂閱。',
      fields: [],
      initialValues: { __targetTenantId: row.consumerTenantId },
      buildDocument: () => ({})
    })
  }

  function openCreateRoleBindingProposal() {
    const allowedRoles = session.isPlatformAdmin
      ? [
          { value: 'viewer', label: 'Viewer（唯讀）' },
          { value: 'developer', label: 'Developer（開發）' },
          { value: 'operator', label: 'Operator（營運）' },
          { value: 'team_admin', label: 'Team Admin（團隊管理）' }
        ]
      : [
          { value: 'viewer', label: 'Viewer（唯讀）' },
          { value: 'developer', label: 'Developer（開發）' },
          { value: 'operator', label: 'Operator（營運）' }
        ]
    const defaultId = `rb-${Date.now().toString(36)}`
    setProposalIntent({
      title: '新增角色綁定（僅選既有成員）',
      subtitle: '不建立新帳號；Team Admin 僅能委派一般角色且不可自授。',
      scopeType: 'tenant',
      tenantId,
      environment: 'UAT',
      op: 'create',
      kind: 'RoleBinding',
      resourceId: defaultId,
      fields: [
        { name: 'subjectId', label: '既有成員', type: 'select', required: true, options: users.filter((u) => u.id !== session.user.id).map((u) => ({ value: u.id, label: `${u.displayName} (${u.username})` })) },
        { name: 'teamId', label: '所屬團隊', type: 'select', required: true, options: teams.map((t) => ({ value: t.id, label: String(t.applied.spec.name ?? t.id) })) },
        { name: 'environment', label: '環境', type: 'select', required: true, options: [{ value: 'DEV', label: 'DEV' }, { value: 'UAT', label: 'UAT' }, { value: 'PROD', label: 'PROD' }] },
        { name: 'role', label: '角色', type: 'select', required: true, options: allowedRoles }
      ],
      initialValues: { subjectId: users.find((u) => u.id !== session.user.id)?.id ?? '', teamId: teams[0]?.id ?? '', environment: 'UAT', role: 'developer' },
      buildDocument: (v) => ({
        apiVersion: 'agent-platform/v1alpha1',
        kind: 'RoleBinding',
        metadata: { tenantId, environment: v.environment as 'DEV' | 'UAT' | 'PROD', id: defaultId },
        spec: { subjectType: 'user', subjectId: String(v.subjectId), teamId: String(v.teamId), role: String(v.role), sensitiveActions: [] }
      })
    })
  }

  function openCreateTenantProposal() {
    setProposalIntent({
      title: '新增租戶（Tenant）',
      subtitle: '新租戶預設零訂閱、獨立資料邊界。',
      scopeType: 'platform',
      op: 'create',
      kind: 'Tenant',
      resourceId: (values) => String(values.id).trim(),
      tenantWideImpact: true,
      fields: [
        { name: 'id', label: '租戶 ID（穩定識別碼）', type: 'text', required: true, placeholder: 'risk-unit' },
        { name: 'name', label: '顯示名稱', type: 'text', required: true },
        { name: 'orgUnitId', label: '組織單位代碼', type: 'text', required: true, placeholder: 'org-risk' },
        { name: 'isolationMode', label: '隔離方式', type: 'select', required: true, options: [{ value: 'dedicated_schema', label: 'dedicated_schema' }, { value: 'dedicated_db', label: 'dedicated_db' }, { value: 'dedicated_deployment', label: 'dedicated_deployment' }] },
        { name: 'maxConcurrentRuns', label: '並行配額上限', type: 'number', required: true, min: 1, max: 1000 }
      ],
      initialValues: { id: '', name: '', orgUnitId: '', isolationMode: 'dedicated_schema', maxConcurrentRuns: 10 },
      buildDocument: (v) => ({
        apiVersion: 'agent-platform/v1alpha1',
        kind: 'Tenant',
        metadata: { id: String(v.id).trim() },
        spec: { orgUnitId: String(v.orgUnitId).trim(), name: String(v.name).trim(), isolationMode: String(v.isolationMode), environments: ['DEV', 'UAT', 'PROD'], quota: { maxConcurrentRuns: Number(v.maxConcurrentRuns) } }
      })
    })
  }

  function openRollbackProposal(rev: RevisionItem) {
    setProposalIntent({
      title: `比較與回復：${rev.resourceId} → v${rev.revision}`,
      subtitle: '回復會建立新版本並保留既有歷史，依現行政策重新驗權與判斷風險。',
      scopeType: 'platform',
      op: 'update',
      kind: 'Tenant',
      resourceId: rev.resourceId,
      expectedRevision: currentTenantRow?.revision,
      sourceRevision: rev.revision,
      tenantWideImpact: true,
      currentDisplay: [
        { label: '目前版本', value: `v${currentTenantRow?.revision ?? '-'}` },
        { label: '目前並行上限', value: `${currentQuotaVal} 次` },
        { label: '目標版本', value: `v${rev.revision}` },
        { label: '目標並行上限', value: `${rev.snapshot?.spec?.quota?.maxConcurrentRuns ?? '-'} 次` }
      ],
      fields: [],
      initialValues: {},
      buildDocument: () => ({})
    })
  }

  return (
    <section className="grid gap-4 text-[#172536] min-w-0" aria-label="租戶與權限">
      {/* PROTOTYPE-MATCHED SCOPE HEADER & 4 TABS */}
      <div className="rounded-xl border border-[#dbe3ea] bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <h2 className="text-base font-bold text-[#172536]">租戶與權限</h2>
            <span className="rounded-md bg-[#eef4ff] px-2.5 py-0.5 text-xs font-semibold text-[#0f62fe]">
              {tenantName}
            </span>
            {isVersioned && (
              <span className="rounded-md bg-[#e0f6ee] px-2 py-0.5 text-[11px] font-semibold text-[#087257]">
                Versioned · DB 版本管理
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              if (subTab === 'capabilities') void loadCapabilities()
              if (subTab === 'members') void loadMembersData()
              if (subTab === 'tenant') void loadTenantSettings()
              if (subTab === 'requests') void loadRequests()
              void loadPendingBadge()
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[#c7d3dd] bg-white px-3 text-xs font-medium hover:bg-[#f2f5f9]"
          >
            <RefreshCw size={13} />
            重新整理
          </button>
        </div>

        <nav className="mt-3 flex flex-wrap gap-1.5 border-t border-[#eaf0f5] pt-3" role="tablist" aria-label="租戶工作區">
          {(
            [
              ['capabilities', '能力授權'],
              ['members', '成員與角色'],
              ['tenant', '租戶設定'],
              ['requests', `變更中心${pendingBadgeCount > 0 ? ` · ${pendingBadgeCount} 待審` : ''}`]
            ] as Array<[typeof subTab, string]>
          ).filter(([key]) => tenantId || key === 'tenant' || key === 'requests').map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={subTab === key}
              onClick={() => {
                setSubTab(key)
                setError(null)
                setNotice(null)
              }}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                subTab === key
                  ? 'bg-[#edf2ff] text-[#224fc4]'
                  : 'text-[#475569] hover:bg-[#f1f5f9]'
              }`}
            >
              {label}
            </button>
          ))}
        </nav>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-[#f5c2c7] bg-[#fff5f5] px-4 py-2.5 text-xs text-[#b42318]">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-lg border border-[#badbcc] bg-[#e0f6ee] px-4 py-2.5 text-xs font-medium text-[#087257]">
          {notice}
        </div>
      )}

      {/* TAB 1: CAPABILITY AUTHORIZATION (.rel + .rel-board + .rel-policy + .hy-actions) */}
      {subTab === 'capabilities' && (
        <div className="space-y-4">
          <div className="overflow-hidden rounded-xl border border-[#dbe3ea] bg-white shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            {/* Toolbar */}
            <div className="flex flex-wrap items-center gap-2 px-4 py-3">
              <div className="inline-flex rounded-md border border-[#c7d3dd] p-0.5 text-xs" role="tablist">
                <button type="button" role="tab" aria-selected={view === 'shared'} onClick={() => { setView('shared'); setPage(1) }} className={`rounded px-2.5 py-1 font-medium ${view === 'shared' ? 'bg-[#19354b] text-white' : 'text-[#3b4f66]'}`}>使用（目錄）</button>
                <button type="button" role="tab" aria-selected={view === 'owned'} onClick={() => { setView('owned'); setPage(1) }} className={`rounded px-2.5 py-1 font-medium ${view === 'owned' ? 'bg-[#19354b] text-white' : 'text-[#3b4f66]'}`}>提供（發布）</button>
              </div>
              <input
                type="search"
                aria-label="搜尋能力或提供單位"
                value={searchQuery}
                onChange={(e) => { setSearchQuery(e.target.value); setPage(1) }}
                placeholder="搜尋能力、元件或提供單位…"
                className="h-8 min-w-[165px] flex-1 rounded-md border border-[#c7d3dd] px-2.5 text-xs"
              />
              <select aria-label="環境篩選" value={envFilter} onChange={(e) => { setEnvFilter(e.target.value); setPage(1) }} className="h-8 rounded-md border border-[#c7d3dd] bg-white px-2 text-xs">
                <option value="">全部環境</option>
                <option value="DEV">DEV</option>
                <option value="UAT">UAT</option>
                <option value="PROD">PROD</option>
              </select>
              <select aria-label="服務類別篩選" value={category} onChange={(e) => { setCategory(e.target.value); setPage(1) }} className="h-8 rounded-md border border-[#c7d3dd] bg-white px-2 text-xs">
                {CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
              </select>
              <div className="inline-flex rounded-md border border-[#c7d3dd] p-0.5 text-xs">
                <button type="button" aria-label="關係圖視圖" onClick={() => { setDisplayMode('graph'); setPage(1) }} className={`inline-flex items-center gap-1 rounded px-2 py-1 ${displayMode === 'graph' ? 'bg-[#edf2ff] font-semibold text-[#224fc4]' : 'text-[#5a6d82]'}`}>
                  <LayoutGrid size={13} />
                  關係圖
                </button>
                <button type="button" aria-label="表格視圖" onClick={() => { setDisplayMode('table'); setPage(1) }} className={`inline-flex items-center gap-1 rounded px-2 py-1 ${displayMode === 'table' ? 'bg-[#edf2ff] font-semibold text-[#224fc4]' : 'text-[#5a6d82]'}`}>
                  <Table2 size={13} />
                  表格
                </button>
              </div>
            </div>

            {/* Legend & clickable counts (.rel-counts) */}
            <div className="flex flex-wrap items-center gap-2 px-4 pb-2.5 text-xs">
              {[
                { key: '', label: '全部', count: summary.total, tone: '#334155', tint: '#f1f5f9', dashed: false },
                { key: 'active', label: '已授權', count: summary.active, tone: '#087257', tint: '#e0f6ee', dashed: false },
                { key: 'pending', label: '待審核', count: summary.pending, tone: '#935307', tint: '#fff1d6', dashed: true },
                { key: 'not_subscribed', label: '未訂閱', count: summary.notSubscribed, tone: '#a32e39', tint: '#ffeaed', dashed: true }
              ].map((c) => (
                <button
                  key={c.key}
                  type="button"
                  aria-pressed={statusFilter === c.key}
                  onClick={() => { setStatusFilter(c.key); setPage(1) }}
                  style={{ color: c.tone, background: statusFilter === c.key ? c.tint : 'transparent', borderColor: statusFilter === c.key ? c.tone : 'transparent' }}
                  className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1 font-medium transition"
                >
                  <span className="inline-block w-4" style={{ borderTop: `2px ${c.dashed ? 'dashed' : 'solid'} ${c.tone}` }} />
                  {c.label}
                  <b className="tabular-nums">{c.count}</b>
                </button>
              ))}
            </div>

            {/* Relationship Graph Board (.rel-board) OR Table (.rel-table) */}
            {loading ? (
              <p className="border-y border-[#dbe3ea] p-6 text-center text-xs text-[#5a6d82]">載入能力關係中…</p>
            ) : capabilities.length === 0 ? (
              <p className="border-y border-[#dbe3ea] p-6 text-center text-xs text-[#5a6d82]">目前篩選條件下尚無相符能力。</p>
            ) : displayMode === 'graph' ? (
              <div
                className="grid grid-cols-1 items-center gap-3 border-y border-[#dbe3ea] p-4 lg:grid-cols-[minmax(0,1fr)_9%_minmax(0,1.65fr)_9%_minmax(0,1fr)] lg:p-5"
                style={{ background: 'radial-gradient(#dce4ef 0.8px, transparent 1px) 0 0/15px 15px, #f6f9fc' }}
              >
                {/* Left Source Hub (.rel-hub.source) */}
                <div className="rounded-xl border border-[#19354b] bg-[#19354b] p-4 text-center text-white shadow-[0_3px_10px_rgba(29,54,80,0.12)]">
                  <div className="mx-auto mb-1.5 grid h-9 w-9 place-items-center rounded-xl bg-[#305568] text-[#5eead4]">
                    <Building2 size={18} />
                  </div>
                  <div className="text-sm font-bold">{tenantName}</div>
                  <small className="block text-[11px] text-[#d4e4ee]">
                    {view === 'shared' ? '使用單位（Consumer）' : '提供單位（Provider）'}
                  </small>
                </div>

                {/* SVG Curved Wires Left */}
                <RelWires items={capabilities} selectedIndex={selectedIndex} direction="left" />

                {/* Center Nodes (max 5/page) */}
                <div className="grid gap-2 min-w-0">
                  {capabilities.map((cap) => {
                    const key = `${cap.providerTenantId}:${cap.environment}:${cap.publicationId}`
                    const isSelected = key === selectedKey
                    const tone = getToneForCap(cap)
                    return (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => setSelectedKey(key)}
                        className={`flex h-[58px] w-full items-center gap-2.5 rounded-lg border px-3 text-left text-xs transition ${
                          isSelected
                            ? 'border-[#224fc4] bg-[#f3f7ff] shadow-[0_0_0_2px_rgba(34,79,196,0.12)]'
                            : 'border-[#cdd8e4] bg-white hover:border-[#224fc4]/60'
                        }`}
                      >
                        <span className="hidden h-7 w-7 shrink-0 place-items-center rounded-lg bg-[#edf2ff] text-[#224fc4] sm:grid">
                          <Workflow size={14} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <b className="block truncate text-[#172536]">{cap.publicationId}</b>
                          <small className="block truncate text-[11px] text-[#5a6d82]">
                            {cap.serviceCategory} · {cap.environment} · {cap.contractVersion}
                          </small>
                        </span>
                        <span
                          className="shrink-0 rounded px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap"
                          style={{ color: tone.tone, background: tone.tint }}
                        >
                          {cap.pendingChange ? '審核中' : tone.label}
                        </span>
                      </button>
                    )
                  })}
                </div>

                {/* SVG Curved Wires Right */}
                <RelWires items={capabilities} selectedIndex={selectedIndex} direction="right" />

                {/* Right Target Hub (.rel-hub) */}
                <div className="rounded-xl border border-[#c1cfe0] bg-white p-4 text-center shadow-[0_3px_10px_rgba(29,54,80,0.08)]">
                  <div className="mx-auto mb-1.5 grid h-9 w-9 place-items-center rounded-xl bg-[#edf2ff] text-[#224fc4]">
                    <Building2 size={18} />
                  </div>
                  <div className="text-sm font-bold text-[#172536]">
                    {selectedCap ? (view === 'shared' ? selectedCap.providerTenantName : `${consumerBindings.length} 個使用單位`) : '請選取節點'}
                  </div>
                  <small className="block text-[11px] text-[#5a6d82]">
                    {selectedCap ? `${selectedCap.environment} · ${selectedCap.ownerTeamName}` : '—'}
                  </small>
                </div>
              </div>
            ) : (
              <div className="overflow-x-auto border-y border-[#dbe3ea]">
                <table className="w-full min-w-[600px] text-left text-xs">
                  <thead className="bg-[#f8fafc] text-[#5a6d82]">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">發布 ID / 版本</th>
                      <th className="px-3 py-2.5 font-medium">環境 / 類別</th>
                      <th className="px-3 py-2.5 font-medium">提供單位</th>
                      <th className="px-3 py-2.5 font-medium">單位授權</th>
                      <th className="px-4 py-2.5 font-medium">本人執行權</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#eaf0f5]">
                    {capabilities.map((cap) => {
                      const key = `${cap.providerTenantId}:${cap.environment}:${cap.publicationId}`
                      const isSelected = key === selectedKey
                      const tone = getToneForCap(cap)
                      return (
                        <tr key={key} onClick={() => setSelectedKey(key)} className={`cursor-pointer ${isSelected ? 'bg-[#edf2ff]' : 'hover:bg-[#f8fafc]'}`}>
                          <td className="px-4 py-2.5 font-semibold text-[#224fc4]">{cap.publicationId} ({cap.contractVersion})</td>
                          <td className="px-3 py-2.5">{cap.environment} · {cap.serviceCategory}</td>
                          <td className="px-3 py-2.5">{cap.providerTenantName}</td>
                          <td className="px-3 py-2.5">
                            <span className="rounded px-2 py-0.5 text-[11px] font-semibold" style={{ color: tone.tone, background: tone.tint }}>
                              {cap.pendingChange ? '審核中' : tone.label}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-[11px]">{cap.personalPermission.canRun ? '可執行' : '唯讀／受限'}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* Pager (.rel-pager) */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-xs text-[#5a6d82]">
              <span>共 {totalItems} 筆 · 第 {page} / {totalPages} 頁（關係圖每頁最多 5 筆）</span>
              <div className="flex gap-1.5">
                <button type="button" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))} className="rounded border border-[#c7d3dd] px-2.5 py-0.5 disabled:opacity-40">上一頁</button>
                <button type="button" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))} className="rounded border border-[#c7d3dd] px-2.5 py-0.5 disabled:opacity-40">下一頁</button>
              </div>
            </div>

            {/* Selected Relation Action Bar (.hy-actions) & 4-Column Policy Strip (.rel-policy) */}
            {selectedCap && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3 border-y border-[#eaf0f5] bg-[#f4f7fc] px-4 py-3 text-xs">
                  <div>
                    <b className="text-sm text-[#172536]">{tenantName} → {selectedCap.publicationId}</b>
                    <small className="block text-[11px] text-[#5a6d82]">
                      {selectedCap.pendingChange
                        ? '有一筆審核中申請；核准套用前維持原有效權限。'
                        : selectedCap.subscriptionStatus === 'active'
                          ? '已授權使用；調整或撤銷須經獨立審核。'
                          : '尚未取得呼叫權；跨租戶申請須經雙方核准。'}
                    </small>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {selectedCap.availableActions.includes('propose_subscribe') && (
                      <button type="button" onClick={() => openSubscribeProposal(selectedCap)} className="rounded-md bg-[#0f62fe] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0353e9]">
                        ＋ 申請授權
                      </button>
                    )}
                    {selectedCap.availableActions.includes('propose_update_subscription') && (
                      <button type="button" onClick={() => openUpdateSubscriptionProposal(selectedCap)} className="rounded-md bg-[#0f62fe] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0353e9]">
                        修改授權
                      </button>
                    )}
                    {selectedCap.availableActions.includes('propose_revoke_subscription') && (
                      <button type="button" onClick={() => openRevokeSubscriptionProposal(selectedCap)} className="rounded-md border border-[#b42318] bg-white px-3 py-1.5 text-xs font-semibold text-[#b42318] hover:bg-[#fff5f5]">
                        撤銷授權
                      </button>
                    )}
                    {selectedCap.availableActions.includes('propose_update_publication') && (
                      <button type="button" onClick={() => openUpdatePublicationProposal(selectedCap)} className="rounded-md border border-[#0f62fe] bg-white px-3 py-1.5 text-xs font-semibold text-[#0f62fe] hover:bg-[#eef4ff]">
                        修改可見範圍
                      </button>
                    )}
                    {selectedCap.availableActions.includes('propose_unpublish') && (
                      <button type="button" onClick={() => openUnpublishProposal(selectedCap)} className="rounded-md border border-[#b42318] bg-white px-3 py-1.5 text-xs font-semibold text-[#b42318] hover:bg-[#fff5f5]">
                        下架共用能力
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 px-4 py-3.5 text-xs sm:grid-cols-2 lg:grid-cols-4">
                  <div className="border-l-2 border-[#dbe3ea] pl-3">
                    <b className="block text-[#5a6d82]">單位訂閱狀態</b>
                    <span className="font-semibold text-[#172536]">
                      {(STATUS_STYLE[selectedCap.subscriptionStatus]?.label ?? selectedCap.subscriptionStatus)}
                      {selectedCap.maxConcurrentRuns ? ` · 並行 ${selectedCap.maxConcurrentRuns}` : ''}
                    </span>
                  </div>
                  <div className="border-l-2 border-[#dbe3ea] pl-3">
                    <b className="block text-[#5a6d82]">本人執行權</b>
                    <span className={selectedCap.personalPermission.canRun ? 'font-semibold text-[#087257]' : 'font-medium text-[#935307]'}>
                      {PERSONAL_REASON_LABELS[selectedCap.personalPermission.reasonCode] ?? selectedCap.personalPermission.reasonCode}
                    </span>
                  </div>
                  <div className="border-l-2 border-[#dbe3ea] pl-3">
                    <b className="block text-[#5a6d82]">資料範圍與隔離</b>
                    <span>{selectedCap.isolation} · {(selectedCap.dataClasses ?? []).join(', ') || '未標註'}</span>
                  </div>
                  <div className="border-l-2 border-[#dbe3ea] pl-3">
                    <b className="block text-[#5a6d82]">申請狀態（獨立於生效值）</b>
                    <span>
                      {selectedCap.pendingChange
                        ? `${selectedCap.pendingChange.prRef ?? ''} · ${CHANGE_STATUS_LABELS[selectedCap.pendingChange.status] ?? selectedCap.pendingChange.status}`
                        : '無待審變更'}
                    </span>
                  </div>
                </div>

                {/* Provider Consumer Comparison */}
                {view === 'owned' && selectedCap.availableActions.includes('view_consumer_bindings') && (
                  <div className="border-t border-[#eaf0f5] px-4 py-3 text-xs space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <b>使用單位授權比較（{consumerBindings.length}）</b>
                      <input type="search" value={consumerSearch} onChange={(e) => { setConsumerSearch(e.target.value); setConsumerPage(1) }} placeholder="搜尋使用單位…" className="h-7 rounded border border-[#c7d3dd] px-2 text-xs" />
                    </div>
                    {consumerBindings.length === 0 ? (
                      <p className="text-[#5a6d82]">尚無已授權的使用單位。</p>
                    ) : (
                      <div className="divide-y divide-[#eaf0f5]">
                        {consumerBindings.map((row) => (
                          <div key={row.bindingId} className="flex flex-wrap items-center justify-between gap-2 py-2">
                            <div>
                              <b>{row.consumerTenantName}</b>
                              <small className="block text-[11px] text-[#5a6d82]">{row.status} · 並行 {row.maxConcurrentRuns} · {row.environment}</small>
                            </div>
                            {row.status === 'active' && (
                              <button type="button" onClick={() => openProviderRevokeConsumerProposal(selectedCap, row)} className="rounded border border-[#b42318] px-2.5 py-1 text-[11px] font-medium text-[#b42318] hover:bg-[#fff5f5]">
                                撤銷授權
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                    {consumerTotalPages > 1 && (
                      <div className="flex items-center justify-between text-[11px] text-[#5a6d82]">
                        <span>第 {consumerPage} / {consumerTotalPages} 頁</span>
                        <div className="flex gap-1">
                          <button type="button" disabled={consumerPage <= 1} onClick={() => setConsumerPage((p) => p - 1)} className="rounded border px-2 py-0.5 disabled:opacity-40">上頁</button>
                          <button type="button" disabled={consumerPage >= consumerTotalPages} onClick={() => setConsumerPage((p) => p + 1)} className="rounded border px-2 py-0.5 disabled:opacity-40">下頁</button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          {/* HYB-03 Workflow Preflight */}
          <div className="rounded-xl border border-[#dbe3ea] bg-white p-4">
            <h3 className="text-sm font-semibold">交付流程預檢（HYB-03 Preflight）</h3>
            <p className="mt-0.5 text-xs text-[#5a6d82]">啟動前核對所有遠端步驟的已套用授權、契約版本、到期日、配額與緊急封鎖狀態（不啟動 Run）。</p>
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <label className="flex flex-col gap-1 text-xs">
                <span className="text-[#5a6d82]">Workflow ID</span>
                <input type="text" value={preflightWorkflowId} onChange={(e) => { invalidatePreflight(); setPreflightWorkflowId(e.target.value) }} className="h-8 w-44 rounded-md border border-[#c7d3dd] px-2 text-xs" />
              </label>
              <label className="flex flex-col gap-1 text-xs">
                <span className="text-[#5a6d82]">Consumer Runtime</span>
                <select value={preflightRuntimeId} onChange={(e) => { invalidatePreflight(); setPreflightRuntimeId(e.target.value); const f = runtimes.find((r) => r.id === e.target.value); if (f) setPreflightEnv(f.environment) }} className="h-8 max-w-[220px] rounded-md border border-[#c7d3dd] bg-white px-2 text-xs">
                  {runtimes.length === 0 && <option value="">無可用 Runtime</option>}
                  {runtimes.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.environment})</option>)}
                </select>
              </label>
              <button type="button" disabled={preflightLoading || !preflightRuntimeId} onClick={() => void runPreflight()} className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[#0f62fe] px-3 text-xs font-medium text-white hover:bg-[#0353e9] disabled:opacity-50">
                <PlayCircle size={13} />
                {preflightLoading ? '預檢中…' : '執行預檢'}
              </button>
            </div>
            {preflightResult && (
              <div className="mt-3 rounded-lg border border-[#dbe3ea] bg-[#f8fafc] p-3 text-xs">
                <div>Workflow：{preflightResult.workflowId}；Runtime：{preflightResult.consumerRuntimeId}；環境：{preflightResult.environment}</div>
                <div className="font-semibold">
                  預檢結果：<span className={preflightResult.canStart ? 'text-[#087257]' : 'text-[#b42318]'}>{preflightResult.canStart ? '可啟動（canStart = true）' : '已阻擋（canStart = false）'}</span>
                </div>
                <ul className="mt-2 space-y-1">
                  {preflightResult.steps.map((s) => (
                    <li key={s.stepId} className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-medium">{s.stepId}</span>
                      <span className="rounded bg-white px-1.5 py-0.5 text-[11px]">{s.mode}</span>
                      <span className={`inline-flex items-center gap-1 ${s.status === 'ready' ? 'text-[#087257]' : 'text-[#b42318]'}`}>
                        {s.status === 'ready' ? <CheckCircle2 size={12} /> : <ShieldAlert size={12} />}
                        {s.status} ({s.reasonCode})
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: MEMBERS & ROLES (.hy-ledger) */}
      {subTab === 'members' && (
        <section className="rounded-xl border border-[#dbe3ea] bg-white p-5 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Users size={16} className="text-[#224fc4]" />
              <h3 className="text-sm font-bold">{tenantName} · 成員與角色</h3>
            </div>
            {isAdmin && users.length > 0 && teams.length > 0 && (
              <button type="button" onClick={openCreateRoleBindingProposal} className="inline-flex items-center gap-1 rounded-md bg-[#0f62fe] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0353e9]">
                <Plus size={13} />
                新增角色綁定
              </button>
            )}
          </div>
          <div className="rounded border-l-3 border-[#224fc4] bg-[#f0f5ff] px-3 py-2">
            <b>我 · {session.user.displayName}</b>
            <span className="ml-2 rounded bg-[#edf2ff] px-2 py-0.5 font-semibold text-[#244d9d]">
              {session.isPlatformAdmin ? 'Platform Admin' : session.managedTeamIds.length > 0 ? 'Team Admin' : '成員'}
            </span>
            <small className="mt-0.5 block text-[11px] text-[#5a6d82]">
              {session.isPlatformAdmin ? '可管理設定，未另授執行角色。' : isAdmin ? '僅可委派本組一般角色（Viewer / Developer / Operator），不能自授。' : '其他成員的角色僅限獲委派的管理員查看。'}
            </small>
          </div>
          {membersLoading ? (
            <p className="text-[#5a6d82]">載入中…</p>
          ) : (
            <div className="divide-y divide-[#eaf0f5]">
              {roleBindings
                .filter((r) => isAdmin || String(r.applied.spec.subjectId) === session.user.id)
                .map((r) => {
                  const role = String(r.applied.spec.role) as ManagedRole
                  const canDelete = r.availableActions.includes('propose_delete')
                  return (
                    <div key={r.key} className="flex flex-wrap items-center justify-between gap-2 py-3">
                      <div>
                        <b className="font-mono">{r.id}</b>
                        <span className="ml-2 rounded bg-[#edf2ff] px-2 py-0.5 text-[11px] font-semibold text-[#244d9d]">{ROLE_LABELS[role] ?? role}</span>
                        <small className="block text-[11px] text-[#5a6d82]">{String(r.applied.spec.subjectType)}: {String(r.applied.spec.subjectId).slice(0, 12)} · {r.environment ?? '全域'}</small>
                      </div>
                      {canDelete ? (
                        <button
                          type="button"
                          onClick={() =>
                            setProposalIntent({
                              title: `移除角色綁定：${r.id}`,
                              subtitle: '僅移除此範圍角色，保留帳號。',
                              scopeType: 'tenant',
                              tenantId,
                              environment: (r.environment as 'DEV' | 'UAT' | 'PROD') ?? undefined,
                              op: 'delete',
                              kind: 'RoleBinding',
                              resourceId: r.id,
                              expectedRevision: r.revision,
                              destructiveNotice: '移除綁定不會刪除使用者帳號。',
                              fields: [],
                              initialValues: {},
                              buildDocument: () => ({})
                            })
                          }
                          className="rounded border border-[#b42318] px-2.5 py-1 text-[11px] font-medium text-[#b42318] hover:bg-[#fff5f5]"
                        >
                          移除綁定
                        </button>
                      ) : (
                        <span className="text-[11px] text-[#8a99ad]">管理角色受保護</span>
                      )}
                    </div>
                  )
                })}
            </div>
          )}
          <div className="pt-2">
            <ManagedTenantMembersPanel
              tenantId={tenantId}
              tenantName={tenantName}
              currentUserId={session.user.id}
              isPlatformAdmin={session.isPlatformAdmin}
            />
          </div>
        </section>
      )}

      {/* TAB 3: TENANT SETTINGS — PROTOTYPE .rev-hero TWO-COLUMN LAYOUT */}
      {subTab === 'tenant' && (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
          {/* LEFT: Dark Navy Banner + Inline Direct-Save Form */}
          <section className="rounded-xl border border-[#dbe3ea] bg-white p-5 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold">租戶設定</h3>
              <span className="text-[11px] text-[#5a6d82]">影響全租戶</span>
            </div>

            {!tenantId ? (
              <p>目前未加入任何租戶。可在平台層提出建立申請，核准後須另行指派成員。</p>
            ) : tenantLoading ? (
              <p className="text-[#5a6d82]">載入中…</p>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#173349] p-4 text-white">
                  <div>
                    <div className="text-base font-bold">{currentNameVal}</div>
                    <small className="block text-[12px] text-[#c8e1ee]">
                      生效中 · v{currentTenantRow?.revision ?? 1} · {String(currentTenantRow?.applied.spec.isolationMode ?? 'dedicated_schema')}
                    </small>
                  </div>
                  <div className="text-right">
                    <strong className="text-3xl font-bold leading-none text-[#5eead4]">{currentQuotaVal}</strong>
                    <span className="ml-1.5 text-xs text-[#c8e1ee]">次並行</span>
                  </div>
                </div>

                {isVersioned && session.isPlatformAdmin && currentTenantRow ? (
                  <form className="space-y-3" onSubmit={(e) => void handleInlineUnitSubmit(e)}>
                    <label className="grid gap-1 font-semibold">
                      顯示名稱
                      <input
                        type="text"
                        value={unitNameInput}
                        onChange={(e) => setUnitNameInput(e.target.value)}
                        maxLength={40}
                        required
                        className="h-9 rounded-md border border-[#c7d3dd] bg-white px-3 text-sm font-normal"
                      />
                    </label>
                    <label className="grid gap-1 font-semibold">
                      同時執行上限
                      <input
                        type="number"
                        value={unitQuotaInput}
                        onChange={(e) => setUnitQuotaInput(Number(e.target.value))}
                        min={1}
                        max={hardLimit}
                        required
                        className="h-9 rounded-md border border-[#c7d3dd] bg-white px-3 text-sm font-normal"
                      />
                      <small className="font-normal text-[11px] text-[#5a6d82]">
                        核定額度為 {approvedLimit} 次（硬上限 {hardLimit} 次）。超過核定額度會自動改為送審。
                      </small>
                    </label>
                    <label className="grid gap-1 font-semibold">
                      變更說明（{unitNeedsReview ? '送審必填' : '選填'}）
                      <input
                        type="text"
                        value={unitReasonInput}
                        onChange={(e) => setUnitReasonInput(e.target.value)}
                        maxLength={120}
                        placeholder="例如：增加整合測試容量"
                        className="h-9 rounded-md border border-[#c7d3dd] bg-white px-3 text-sm font-normal"
                      />
                    </label>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <span
                        className={`rounded-md px-2.5 py-1 text-xs font-semibold ${
                          unitInvalid
                            ? 'bg-[#ffeaed] text-[#a32e39]'
                            : unitNeedsReview
                              ? 'bg-[#fff1d6] text-[#935307]'
                              : 'bg-[#e1f5eb] text-[#146245]'
                        }`}
                      >
                        {unitInvalid
                          ? `須為 1～${hardLimit} 的正整數`
                          : unitNeedsReview
                            ? '超過核定額度，將送交獨立審核'
                            : '儲存後立即生效'}
                      </span>
                      <button
                        type="submit"
                        disabled={!unitDirty || unitInvalid || unitSaving}
                        className="rounded-md bg-[#0f62fe] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#0353e9] disabled:opacity-45"
                      >
                        {unitSaving ? '處理中…' : unitNeedsReview ? '送出審核' : '儲存變更'}
                      </button>
                    </div>
                  </form>
                ) : (
                  <p className="text-[#5a6d82]">{!session.isPlatformAdmin ? '調整配額請聯絡平台管理員。' : session.configMode === 'gitops' ? '請透過 GitOps 變更租戶設定。' : '目前使用 legacy 模式。新增租戶與站內審核需啟用 versioned 模式。'}</p>
                )}
              </>
            )}
                {canProposeTenant && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#eaf0f5] pt-3">
                    <button type="button" onClick={openCreateTenantProposal} className="rounded-md border border-[#c7d3dd] bg-white px-3 py-1.5 text-xs font-medium hover:bg-[#f2f5f9]">
                      ＋ 新增租戶
                    </button>
                    {currentTenantRow && (
                      <button
                        type="button"
                        onClick={() =>
                          setProposalIntent({
                            title: `提出租戶移除計畫：${currentTenantRow.id}`,
                            subtitle: '移除前須核對相依與保留計畫，不連帶刪除主機或業務資料。',
                            scopeType: 'platform',
                            op: 'delete',
                            kind: 'Tenant',
                            resourceId: currentTenantRow.id,
                            expectedRevision: currentTenantRow.revision,
                            tenantWideImpact: true,
                            destructiveNotice: '不會自動級聯刪除業務資料。',
                            fields: [
                              { name: 'dependencyList', label: '相依資源核對清單', type: 'textarea', required: true },
                              { name: 'retentionPlan', label: '資料保留計畫', type: 'textarea', required: true }
                            ],
                            initialValues: { dependencyList: '', retentionPlan: '' },
                            buildDocument: () => ({})
                          })
                        }
                        className="rounded-md border border-[#b42318] bg-white px-3 py-1.5 text-xs font-medium text-[#b42318] hover:bg-[#fff5f5]"
                      >
                        移除租戶
                      </button>
                    )}
                  </div>
                )}
          </section>

          {/* RIGHT: Version History Card */}
          {isVersioned && tenantId && <section className="rounded-xl border border-[#dbe3ea] bg-white p-5 space-y-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold">版本歷史</h3>
              <History size={16} className="text-[#5a6d82]" />
            </div>
            <p className="text-[11px] text-[#5a6d82]">每次儲存都會留下紀錄。回復時會建立新版本，保留原有歷史。</p>
            <div className="divide-y divide-[#eaf0f5]">
              {tenantRevisions.length === 0 ? (
                <p className="py-3 text-[#5a6d82]">尚無歷史版本紀錄。</p>
              ) : (
                tenantRevisions.slice(0, 5).map((rev) => {
                  const isCurrent = rev.revision === currentTenantRow?.revision
                  return (
                    <div key={rev.id} className="flex items-center justify-between gap-2 py-2.5">
                      <div className="min-w-0">
                        <b className="font-mono text-[#172536]">
                          v{rev.revision}　並行 {rev.snapshot?.spec?.quota?.maxConcurrentRuns ?? '-'}
                        </b>
                        <small className="block truncate text-[11px] text-[#5a6d82]">
                          {rev.actorName || 'system'} · {rev.createdAt.slice(0, 16).replace('T', ' ')} · {rev.reason}
                        </small>
                      </div>
                      {isCurrent ? (
                        <span className="shrink-0 rounded-md bg-[#e1f5eb] px-2 py-0.5 text-[11px] font-semibold text-[#146245]">目前版本</span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => openRollbackProposal(rev)}
                          className="shrink-0 rounded border border-[#c7d3dd] bg-white px-2.5 py-1 text-[11px] font-medium hover:bg-[#f2f5f9]"
                        >
                          比較與回復
                        </button>
                      )}
                    </div>
                  )
                })
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                setSubTab('requests')
                setChangeCenterView('history')
                if (session.isPlatformAdmin) setRequestsScope('platform')
              }}
              className="w-full rounded-md border border-[#c7d3dd] bg-white py-1.5 text-xs font-medium hover:bg-[#f2f5f9]"
            >
              查看完整歷史
            </button>
          </section>}
        </div>
      )}

      {/* TAB 4: CHANGE CENTER (.rev-box + .rev-tab + .rev-item) */}
      {subTab === 'requests' && (
        <section className="rounded-xl border border-[#dbe3ea] bg-white p-5 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold">{isVersioned ? '變更中心' : '我的申請'}</h3>
            {session.isPlatformAdmin && tenantId && (
              <div className="inline-flex rounded-md border border-[#c7d3dd] p-0.5">
                <button type="button" onClick={() => setRequestsScope('tenant')} className={`rounded px-2.5 py-1 ${requestsScope === 'tenant' ? 'bg-[#19354b] text-white' : 'text-[#3b4f66]'}`}>本租戶</button>
                <button type="button" onClick={() => setRequestsScope('platform')} className={`rounded px-2.5 py-1 ${requestsScope === 'platform' ? 'bg-[#19354b] text-white' : 'text-[#3b4f66]'}`}>平台層</button>
              </div>
            )}
          </div>

          {isVersioned && (
            <div className="flex flex-wrap gap-1.5" role="tablist">
              {(
                [
                  ['reviewable', '待我審核'],
                  ['mine', '我的申請'],
                  ['history', '變更歷史']
                ] as Array<[typeof changeCenterView, string]>
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={changeCenterView === k}
                  onClick={() => setChangeCenterView(k)}
                  className={`rounded-md border px-3 py-1 font-semibold transition ${
                    changeCenterView === k
                      ? 'border-[#224fc4] bg-[#edf2ff] text-[#224fc4]'
                      : 'border-[#c7d3dd] bg-white text-[#475569] hover:bg-[#f2f5f9]'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          )}

          {requestsLoading ? (
            <p className="py-4 text-[#5a6d82]">載入中…</p>
          ) : changeCenterView === 'history' ? (
            revisions.length === 0 ? (
              <div className="rounded border-l-3 border-[#224fc4] bg-[#f0f5ff] p-3">此範圍尚無已提交版本歷史。</div>
            ) : (
              <div className="divide-y divide-[#eaf0f5]">
                {revisions.map((rev) => (
                  <div key={rev.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                    <div className="min-w-0">
                      <b className="font-mono">v{rev.revision}　{rev.kind}:{rev.resourceId}</b>
                      <small className="block text-[11px] text-[#5a6d82]">
                        {rev.actorName || 'system'} · {rev.source}{rev.restoredFromRevision ? ` (回復自 v${rev.restoredFromRevision})` : ''} · {rev.reason}
                      </small>
                    </div>
                    {rev.kind === 'Tenant' && rev.resourceId === tenantId && currentTenantRow && session.isPlatformAdmin && (
                      <button type="button" onClick={() => openRollbackProposal(rev)} className="rounded border border-[#c7d3dd] bg-white px-2.5 py-1 text-[11px] font-medium hover:bg-[#f2f5f9]">
                        比較與回復
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )
          ) : requests.length === 0 ? (
            <div className="rounded border-l-3 border-[#224fc4] bg-[#f0f5ff] p-3">
              {changeCenterView === 'reviewable' ? '目前沒有待您審核的申請。' : '目前沒有紀錄。可從「能力授權」或「租戶設定」開始。'}
            </div>
          ) : (
            <div className="divide-y divide-[#eaf0f5]">
              {requests.map((item) => (
                <div key={item.changeId} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <b>#{item.prRef ?? item.changeId.slice(0, 8)}　{item.reason}</b>
                    <small className="block text-[11px] text-[#5a6d82]">
                      {item.environment ?? '全域'} · r{item.changeRevision ?? 1} · {item.decisions?.length ?? 0} 票 · {item.createdAt.slice(0, 16).replace('T', ' ')}
                    </small>
                  </div>
                  <span className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                    item.status === 'applied'
                      ? 'bg-[#e1f5eb] text-[#146245]'
                      : item.status === 'in_review'
                        ? 'bg-[#fff1d6] text-[#935307]'
                        : item.status === 'blocked'
                          ? 'bg-[#ffeaed] text-[#a32e39]'
                          : 'bg-[#f1f5f9] text-[#5a6d82]'
                  }`}>
                    {CHANGE_STATUS_LABELS[item.status] ?? item.status}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {item.canReview && (
                      <>
                        <button type="button" disabled={decidingId === item.changeId} onClick={() => void handleDecision(item, 'approve')} className="rounded bg-[#087257] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#065f46] disabled:opacity-50">
                          核准
                        </button>
                        <input type="text" aria-label="退回原因" placeholder="退回原因" value={rejectReasonById[item.changeId] ?? ''} onChange={(e) => setRejectReasonById((p) => ({ ...p, [item.changeId]: e.target.value }))} className="h-7 w-24 rounded border border-[#c7d3dd] px-2 text-[11px]" />
                        <button type="button" disabled={decidingId === item.changeId} onClick={() => void handleDecision(item, 'reject')} className="rounded border border-[#b42318] px-2.5 py-1 text-[11px] font-semibold text-[#b42318] hover:bg-[#fff5f5] disabled:opacity-50">
                          退回
                        </button>
                      </>
                    )}
                    {item.canWithdraw && (
                      <button type="button" disabled={withdrawingId === item.changeId} onClick={() => void handleWithdraw(item)} className="inline-flex items-center gap-1 rounded border border-[#b42318] px-2.5 py-1 text-[11px] font-semibold text-[#b42318] hover:bg-[#fff5f5] disabled:opacity-50">
                        <Undo2 size={11} />
                        {withdrawingId === item.changeId ? '撤回中…' : '撤回申請'}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {proposalIntent && (
        <ProposalDialog
          intent={{ ...proposalIntent, configMode: session.configMode }}
          onClose={() => setProposalIntent(null)}
          onSubmitted={(res) => {
            setNotice(
              res.status === 'applied'
                ? `已直接儲存並生效（編號 ${res.prRef}）。`
                : `已送出申請 ${res.prRef}（狀態：${CHANGE_STATUS_LABELS[res.status] ?? res.status}）。`
            )
            void Promise.all([loadCapabilities(), loadTenantSettings(), loadPendingBadge()])
            if (subTab === 'requests') void loadRequests()
          }}
          onSessionExpired={onSessionExpired}
        />
      )}
    </section>
  )
}
