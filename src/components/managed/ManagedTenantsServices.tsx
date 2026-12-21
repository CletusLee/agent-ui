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
  { id: '', label: 'All categories' },
  { id: 'development', label: 'Development' },
  { id: 'knowledge', label: 'Knowledge' },
  { id: 'testing', label: 'Testing' },
  { id: 'evaluation', label: 'Evaluation' },
  { id: 'security', label: 'Security' },
  { id: 'operations', label: 'Operations' }
]

const STATUS_STYLE: Record<string, { label: string; tone: string; tint: string; dashed: boolean }> = {
  active: { label: 'Authorized', tone: '#087257', tint: '#e0f6ee', dashed: false },
  pending: { label: 'Pending review', tone: '#935307', tint: '#fff1d6', dashed: true },
  not_subscribed: { label: 'No subscription', tone: '#a32e39', tint: '#ffeaed', dashed: true },
  expired: { label: 'Expired', tone: '#a32e39', tint: '#ffeaed', dashed: true },
  revoked: { label: 'Revoked', tone: '#a32e39', tint: '#ffeaed', dashed: true },
  emergency_suspended: { label: 'Emergency block', tone: '#a32e39', tint: '#ffeaed', dashed: true }
}

const CHANGE_STATUS_LABELS: Record<string, string> = {
  draft: 'Draft',
  in_review: 'In review',
  merged: 'Approved, awaiting application',
  applying: 'Applying',
  applied: 'Applied',
  blocked: 'Approved, awaiting migration',
  rejected: 'Returned',
  superseded: 'Superseded',
  failed: 'Application failed',
  withdrawn: 'Withdrawn'
}

const PERSONAL_REASON_LABELS: Record<string, string> = {
  allowed: 'Can run',
  personal_role_read_only: 'Tenant authorized. Your role lacks runtime.run.',
  role_binding_conflict: 'Conflicting role bindings block runs',
  not_subscribed: 'Tenant has no subscription',
  expired: 'Tenant subscription expired',
  emergency_suspended: 'Emergency block active',
  revoked: 'Tenant subscription revoked'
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

  // Live pending review count badge on Change Center tab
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
      setError(err instanceof ManagedApiError ? `Load failed (${err.code})` : 'Could not load capability access.')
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
      setError(err instanceof ManagedApiError ? `Could not load Change Center (${err.code})` : 'Could not load Change Center.')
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
      setError(err instanceof ManagedApiError ? `Could not load members and roles (${err.code})` : 'Could not load members and roles.')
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
        setError(`Quota ${unitQuotaInput} exceeds the approved limit of ${approvedLimit}. Enter a reason and submit for review.`)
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
          setError(plan.blockingReasons.map((b) => b.message).join('、') || 'Validation failed.')
          return
        }
        const sub = await cpFetch<{ changeId: string; status: string }>('/platform/config/changes', {
          method: 'POST',
          headers: { 'Idempotency-Key': `unit-rev-${plan.planId.slice(0, 12)}` },
          body: JSON.stringify({ planId: plan.planId, digest: plan.digest, intent: 'submit', reason: unitReasonInput.trim() })
        })
        setNotice(`Submitted quota increase (${sub.changeId.slice(0, 8)}) for review. Version ${currentTenantRow.revision} remains active. Another platform administrator must approve it in Change Center → Awaiting my review.`)
        setUnitReasonInput('')
        await Promise.all([loadTenantSettings(), loadPendingBadge()])
      } catch (err) {
        setError(err instanceof ManagedApiError ? `Submission failed (${err.code})` : 'Could not submit request.')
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
            changes: [{ op: 'update', kind: 'Tenant', id: currentTenantRow.id, expectedRevision: currentTenantRow.revision, document: nextDoc, reason: unitReasonInput.trim() || 'Save tenant settings directly' }]
          })
        }
      )
      if (!plan.ok || plan.decision !== 'direct') {
        setError(plan.blockingReasons.map((b) => b.message).join('、') || 'This change requires review before it can be saved.')
        return
      }
      const saved = await cpFetch<{ status: string; results?: Array<{ revision: number }> }>('/platform/config/changes', {
        method: 'POST',
        headers: { 'Idempotency-Key': `unit-save-${plan.planId.slice(0, 12)}` },
        body: JSON.stringify({ planId: plan.planId, digest: plan.digest, intent: 'save', reason: unitReasonInput.trim() || 'Save tenant settings directly' })
      })
      const newRev = saved.results?.[0]?.revision ?? currentTenantRow.revision + 1
      setNotice(`Saved and applied version ${newRev} (concurrency limit ${unitQuotaInput}).`)
      setUnitReasonInput('')
      await loadTenantSettings()
    } catch (err) {
      setError(err instanceof ManagedApiError ? `Save failed (${err.code})` : 'Could not save changes.')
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
      setNotice(`Withdrew request ${item.prRef ?? item.changeId.slice(0, 8)}. Active settings are unchanged.`)
      await Promise.all([loadRequests(), loadPendingBadge()])
    } catch (err) {
      if (err instanceof ManagedApiError && err.status === 409) {
        setError('The request changed. Loaded the latest status.')
        await loadRequests()
      } else {
        setError(err instanceof ManagedApiError ? `Withdrawal failed (${err.code})` : 'Could not withdraw request.')
      }
    } finally {
      setWithdrawingId(null)
    }
  }

  async function handleDecision(item: ChangeItem, decision: 'approve' | 'reject') {
    const rejectReason = (rejectReasonById[item.changeId] ?? '').trim()
    if (decision === 'reject' && !rejectReason) {
      setError('Enter a reason to return this request.')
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
            reason: decision === 'reject' ? rejectReason : 'Approved'
          })
        }
      )
      if (res.status === 'applied') setNotice('Approved and applied. The new version is active.')
      else if (res.status === 'in_review') setNotice(`Approval recorded. Waiting for other reviewers (${res.missingApprovals?.map((m) => m.description).join('、') ?? ''}).`)
      else if (res.status === 'rejected') setNotice('Request returned. Active settings are unchanged.')
      else if (res.status === 'blocked') setNotice('Approved, awaiting migration due to unresolved dependencies.')
      await Promise.all([loadRequests(), loadCapabilities(), loadTenantSettings(), loadPendingBadge()])
    } catch (err) {
      if (err instanceof ManagedApiError && (err.status === 409 || err.status === 412)) {
        setError(`Request status changed (${err.code}). Loaded the latest status.`)
        await loadRequests()
      } else {
        setError(err instanceof ManagedApiError ? `Review failed (${err.code})` : 'Could not submit review.')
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
      setError(err instanceof ManagedApiError ? `Preflight failed (${err.code})` : 'Could not run workflow preflight.')
    } finally {
      if (generation === preflightGeneration.current) setPreflightLoading(false)
    }
  }

  // Proposal dialog builders
  function openSubscribeProposal(cap: CapabilityItem) {
    const matchingRuntimes = runtimes.filter((r) => r.environment === cap.environment)
    const defaultRt = matchingRuntimes[0]?.id ?? runtimes[0]?.id ?? ''
    setProposalIntent({
      title: `Request subscription to ${cap.publicationId}`,
      subtitle: `Consumer ${tenantName} → Provider ${cap.providerTenantName} (${cap.environment} · ${cap.contractVersion})`,
      scopeType: 'tenant',
      tenantId,
      environment: cap.environment,
      op: 'create',
      kind: 'ServiceSubscription',
      resourceId: `sub-${cap.publicationId}`,
      fields: [
        { name: 'consumerRuntimeId', label: 'Consumer runtime', type: 'select', required: true, options: matchingRuntimes.map((r) => ({ value: r.id, label: `${r.name} (${r.environment})` })) },
        { name: 'workflowId', label: 'Workflow ID', type: 'text', required: true },
        { name: 'stepId', label: 'Step ID', type: 'text', required: true },
        { name: 'maxConcurrentRuns', label: 'Concurrency limit', type: 'number', required: true, min: 1, max: 100 },
        { name: 'timeoutSeconds', label: 'Timeout (seconds)', type: 'number', required: true, min: 1, max: 3600 },
        { name: 'expiresAt', label: 'Expiration date', type: 'date', required: true }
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
      title: `Edit access for ${cap.bindingId}`,
      subtitle: `${cap.publicationId} (${cap.environment}) · Current access remains active during review`,
      scopeType: 'tenant',
      tenantId,
      environment: cap.environment,
      op: 'update',
      kind: 'ServiceSubscription',
      resourceId: cap.bindingId,
      expectedRevision: cap.bindingRevision ?? undefined,
      currentDisplay: [
        { label: 'Concurrency limit', value: String(cap.maxConcurrentRuns ?? '-') },
        { label: 'Timeout (seconds)', value: `${cap.timeoutSeconds ?? '-'}s` },
        { label: 'Expiration date', value: cap.expiresAt ? cap.expiresAt.slice(0, 10) : '-' }
      ],
      fields: [
        { name: 'maxConcurrentRuns', label: 'New concurrency limit', type: 'number', required: true, min: 1, max: 100 },
        { name: 'timeoutSeconds', label: 'New timeout (seconds)', type: 'number', required: true, min: 1, max: 3600 },
        { name: 'expiresAt', label: 'New expiration date', type: 'date', required: true }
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
      title: `Revoke access to ${cap.bindingId}`,
      subtitle: `Affected workflow · ${cap.workflowId ?? '-'} / ${cap.stepId ?? '-'}`,
      scopeType: 'tenant',
      tenantId,
      environment: cap.environment,
      op: 'delete',
      kind: 'ServiceSubscription',
      resourceId: cap.bindingId,
      expectedRevision: cap.bindingRevision ?? undefined,
      destructiveNotice: 'Revocation prevents this step from calling the service. Access remains active during review.',
      fields: [],
      initialValues: {},
      buildDocument: () => ({})
    })
  }

  function openUpdatePublicationProposal(cap: CapabilityItem) {
    setProposalIntent({
      title: `Edit visibility for ${cap.publicationId}`,
      subtitle: `Contract version ${cap.contractVersion} is immutable. Resolve dependent subscriptions before narrowing access.`,
      scopeType: 'tenant',
      tenantId,
      environment: cap.environment,
      op: 'update',
      kind: 'SharedService',
      resourceId: cap.publicationId,
      expectedRevision: cap.revision,
      currentDisplay: [
        { label: 'Visibility', value: cap.visibility },
        { label: 'Allowed tenants', value: (cap.allowedTenantIds ?? []).join(', ') || '(none)' }
      ],
      fields: [
        { name: 'visibility', label: 'Visibility', type: 'select', required: true, options: [{ value: 'listed', label: 'Listed (selected tenants only)' }, { value: 'private', label: 'Private (this tenant only)' }] },
        { name: 'allowedTenantIds', label: 'Allowed tenant IDs (comma-separated)', type: 'text', placeholder: 'payment-dev, insurance' }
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
      title: `Unpublish ${cap.publicationId}`,
      subtitle: `${cap.environment} · Active subscriptions prevent removal.`,
      scopeType: 'tenant',
      tenantId,
      environment: cap.environment,
      op: 'delete',
      kind: 'SharedService',
      resourceId: cap.publicationId,
      expectedRevision: cap.revision,
      destructiveNotice: 'Migrate or revoke all dependent subscriptions before unpublishing.',
      fields: [],
      initialValues: {},
      buildDocument: () => ({})
    })
  }

  function openProviderRevokeConsumerProposal(cap: CapabilityItem, row: ConsumerBindingRow) {
    setProposalIntent({
      title: `Revoke consumer access to ${row.consumerTenantName}`,
      subtitle: `Publication ${cap.publicationId} · Binding ${row.bindingId}`,
      scopeType: 'tenant',
      tenantId,
      environment: row.environment,
      op: 'delete',
      kind: 'ServiceSubscription',
      resourceId: row.bindingId,
      expectedRevision: row.revision,
      destructiveNotice: 'Only this consumer’s subscription to this publication will be revoked.',
      fields: [],
      initialValues: { __targetTenantId: row.consumerTenantId },
      buildDocument: () => ({})
    })
  }

  function openCreateRoleBindingProposal() {
    const allowedRoles = session.isPlatformAdmin
      ? [
          { value: 'viewer', label: 'Viewer' },
          { value: 'developer', label: 'Developer' },
          { value: 'operator', label: 'Operator' },
          { value: 'team_admin', label: 'Team Admin' }
        ]
      : [
          { value: 'viewer', label: 'Viewer' },
          { value: 'developer', label: 'Developer' },
          { value: 'operator', label: 'Operator' }
        ]
    const defaultId = `rb-${Date.now().toString(36)}`
    setProposalIntent({
      title: 'Add role binding for an existing member',
      subtitle: 'This does not create an account. Team Admins can assign standard roles to other members only.',
      scopeType: 'tenant',
      tenantId,
      environment: 'UAT',
      op: 'create',
      kind: 'RoleBinding',
      resourceId: defaultId,
      fields: [
        { name: 'subjectId', label: 'Existing member', type: 'select', required: true, options: users.filter((u) => u.id !== session.user.id).map((u) => ({ value: u.id, label: `${u.displayName} (${u.username})` })) },
        { name: 'teamId', label: 'Owning team', type: 'select', required: true, options: teams.map((t) => ({ value: t.id, label: String(t.applied.spec.name ?? t.id) })) },
        { name: 'environment', label: 'Environment', type: 'select', required: true, options: [{ value: 'DEV', label: 'DEV' }, { value: 'UAT', label: 'UAT' }, { value: 'PROD', label: 'PROD' }] },
        { name: 'role', label: 'Role', type: 'select', required: true, options: allowedRoles }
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
      title: 'Add tenant',
      subtitle: 'New tenants start with no subscriptions and a separate data boundary.',
      scopeType: 'platform',
      op: 'create',
      kind: 'Tenant',
      resourceId: (values) => String(values.id).trim(),
      tenantWideImpact: true,
      fields: [
        { name: 'id', label: 'Tenant ID (stable identifier)', type: 'text', required: true, placeholder: 'risk-unit' },
        { name: 'name', label: 'Display name', type: 'text', required: true },
        { name: 'orgUnitId', label: 'Org unit code', type: 'text', required: true, placeholder: 'org-risk' },
        { name: 'isolationMode', label: 'Isolation mode', type: 'select', required: true, options: [{ value: 'dedicated_schema', label: 'dedicated_schema' }, { value: 'dedicated_db', label: 'dedicated_db' }, { value: 'dedicated_deployment', label: 'dedicated_deployment' }] },
        { name: 'maxConcurrentRuns', label: 'Concurrency quota', type: 'number', required: true, min: 1, max: 1000 }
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
      title: `Compare and restore ${rev.resourceId} → v${rev.revision}`,
      subtitle: 'Restoring creates a new version and preserves history. Current permission and risk policies apply.',
      scopeType: 'platform',
      op: 'update',
      kind: 'Tenant',
      resourceId: rev.resourceId,
      expectedRevision: currentTenantRow?.revision,
      sourceRevision: rev.revision,
      tenantWideImpact: true,
      currentDisplay: [
        { label: 'Current version', value: `v${currentTenantRow?.revision ?? '-'}` },
        { label: 'Current concurrency limit', value: `${currentQuotaVal} runs` },
        { label: 'Target version', value: `v${rev.revision}` },
        { label: 'Target concurrency limit', value: `${rev.snapshot?.spec?.quota?.maxConcurrentRuns ?? '-'} runs` }
      ],
      fields: [],
      initialValues: {},
      buildDocument: () => ({})
    })
  }

  return (
    <section className="grid gap-4 text-[#172536] min-w-0" aria-label="Tenants & Services">
      {/* PROTOTYPE-MATCHED SCOPE HEADER & 4 TABS */}
      <div className="rounded-xl border border-[#dbe3ea] bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <h2 className="text-base font-bold text-[#172536]">Tenants & Services</h2>
            <span className="rounded-md bg-[#eef4ff] px-2.5 py-0.5 text-xs font-semibold text-[#0f62fe]">
              {tenantName}
            </span>
            {isVersioned && (
              <span className="rounded-md bg-[#e0f6ee] px-2 py-0.5 text-[11px] font-semibold text-[#087257]">
                Versioned · Database revisions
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
            Refresh
          </button>
        </div>

        <nav className="mt-3 flex flex-wrap gap-1.5 border-t border-[#eaf0f5] pt-3" role="tablist" aria-label="Tenant workspace">
          {(
            [
              ['capabilities', 'Capability Access'],
              ['members', 'Members & Roles'],
              ['tenant', 'Tenant Settings'],
              ['requests', `Change Center${pendingBadgeCount > 0 ? ` · ${pendingBadgeCount} Pending review` : ''}`]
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
                <button type="button" role="tab" aria-selected={view === 'shared'} onClick={() => { setView('shared'); setPage(1) }} className={`rounded px-2.5 py-1 font-medium ${view === 'shared' ? 'bg-[#19354b] text-white' : 'text-[#3b4f66]'}`}>Use (Catalog)</button>
                <button type="button" role="tab" aria-selected={view === 'owned'} onClick={() => { setView('owned'); setPage(1) }} className={`rounded px-2.5 py-1 font-medium ${view === 'owned' ? 'bg-[#19354b] text-white' : 'text-[#3b4f66]'}`}>Provide (Publications)</button>
              </div>
              <input
                type="search"
                aria-label="Search capabilities or providers"
                value={searchQuery}
                onChange={(e) => { setSearchQuery(e.target.value); setPage(1) }}
                placeholder="Search capabilities, components or providers…"
                className="h-8 min-w-[165px] flex-1 rounded-md border border-[#c7d3dd] px-2.5 text-xs"
              />
              <select aria-label="Filter by environment" value={envFilter} onChange={(e) => { setEnvFilter(e.target.value); setPage(1) }} className="h-8 rounded-md border border-[#c7d3dd] bg-white px-2 text-xs">
                <option value="">All environments</option>
                <option value="DEV">DEV</option>
                <option value="UAT">UAT</option>
                <option value="PROD">PROD</option>
              </select>
              <select aria-label="Filter by service category" value={category} onChange={(e) => { setCategory(e.target.value); setPage(1) }} className="h-8 rounded-md border border-[#c7d3dd] bg-white px-2 text-xs">
                {CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
              </select>
              <div className="inline-flex rounded-md border border-[#c7d3dd] p-0.5 text-xs">
                <button type="button" aria-label="Graph view" onClick={() => { setDisplayMode('graph'); setPage(1) }} className={`inline-flex items-center gap-1 rounded px-2 py-1 ${displayMode === 'graph' ? 'bg-[#edf2ff] font-semibold text-[#224fc4]' : 'text-[#5a6d82]'}`}>
                  <LayoutGrid size={13} />
                  Graph
                </button>
                <button type="button" aria-label="Table view" onClick={() => { setDisplayMode('table'); setPage(1) }} className={`inline-flex items-center gap-1 rounded px-2 py-1 ${displayMode === 'table' ? 'bg-[#edf2ff] font-semibold text-[#224fc4]' : 'text-[#5a6d82]'}`}>
                  <Table2 size={13} />
                  Table
                </button>
              </div>
            </div>

            {/* Legend & clickable counts (.rel-counts) */}
            <div className="flex flex-wrap items-center gap-2 px-4 pb-2.5 text-xs">
              {[
                { key: '', label: 'All', count: summary.total, tone: '#334155', tint: '#f1f5f9', dashed: false },
                { key: 'active', label: 'Authorized', count: summary.active, tone: '#087257', tint: '#e0f6ee', dashed: false },
                { key: 'pending', label: 'Pending review', count: summary.pending, tone: '#935307', tint: '#fff1d6', dashed: true },
                { key: 'not_subscribed', label: 'No subscription', count: summary.notSubscribed, tone: '#a32e39', tint: '#ffeaed', dashed: true }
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
              <p className="border-y border-[#dbe3ea] p-6 text-center text-xs text-[#5a6d82]">Loading capability relationships…</p>
            ) : capabilities.length === 0 ? (
              <p className="border-y border-[#dbe3ea] p-6 text-center text-xs text-[#5a6d82]">No capabilities match these filters.</p>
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
                    {view === 'shared' ? 'Consumer' : 'Provider'}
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
                          {cap.pendingChange ? 'In review' : tone.label}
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
                    {selectedCap ? (view === 'shared' ? selectedCap.providerTenantName : `${consumerBindings.length} consumers`) : 'Select a node'}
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
                      <th className="px-4 py-2.5 font-medium">Publication ID / Version</th>
                      <th className="px-3 py-2.5 font-medium">Environment / Category</th>
                      <th className="px-3 py-2.5 font-medium">Provider</th>
                      <th className="px-3 py-2.5 font-medium">Tenant access</th>
                      <th className="px-4 py-2.5 font-medium">My run access</th>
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
                              {cap.pendingChange ? 'In review' : tone.label}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-[11px]">{cap.personalPermission.canRun ? 'Can run' : 'Read-only / Restricted'}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* Pager (.rel-pager) */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-xs text-[#5a6d82]">
              <span>Total {totalItems} results · Page {page} / {totalPages} (up to 5 per graph page)</span>
              <div className="flex gap-1.5">
                <button type="button" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))} className="rounded border border-[#c7d3dd] px-2.5 py-0.5 disabled:opacity-40">Previous</button>
                <button type="button" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))} className="rounded border border-[#c7d3dd] px-2.5 py-0.5 disabled:opacity-40">Next</button>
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
                        ? 'One request is under review. Existing permissions remain active until approval and application.'
                        : selectedCap.subscriptionStatus === 'active'
                          ? 'Access granted. Changes and revocation require independent review.'
                          : 'No permission to invoke. Both tenants must approve cross-tenant requests.'}
                    </small>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {selectedCap.availableActions.includes('propose_subscribe') && (
                      <button type="button" onClick={() => openSubscribeProposal(selectedCap)} className="rounded-md bg-[#0f62fe] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0353e9]">
                        + Request access
                      </button>
                    )}
                    {selectedCap.availableActions.includes('propose_update_subscription') && (
                      <button type="button" onClick={() => openUpdateSubscriptionProposal(selectedCap)} className="rounded-md bg-[#0f62fe] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0353e9]">
                        Edit access
                      </button>
                    )}
                    {selectedCap.availableActions.includes('propose_revoke_subscription') && (
                      <button type="button" onClick={() => openRevokeSubscriptionProposal(selectedCap)} className="rounded-md border border-[#b42318] bg-white px-3 py-1.5 text-xs font-semibold text-[#b42318] hover:bg-[#fff5f5]">
                        Revoke access
                      </button>
                    )}
                    {selectedCap.availableActions.includes('propose_update_publication') && (
                      <button type="button" onClick={() => openUpdatePublicationProposal(selectedCap)} className="rounded-md border border-[#0f62fe] bg-white px-3 py-1.5 text-xs font-semibold text-[#0f62fe] hover:bg-[#eef4ff]">
                        Edit visibility
                      </button>
                    )}
                    {selectedCap.availableActions.includes('propose_unpublish') && (
                      <button type="button" onClick={() => openUnpublishProposal(selectedCap)} className="rounded-md border border-[#b42318] bg-white px-3 py-1.5 text-xs font-semibold text-[#b42318] hover:bg-[#fff5f5]">
                        Unpublish
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 px-4 py-3.5 text-xs sm:grid-cols-2 lg:grid-cols-4">
                  <div className="border-l-2 border-[#dbe3ea] pl-3">
                    <b className="block text-[#5a6d82]">Tenant subscription</b>
                    <span className="font-semibold text-[#172536]">
                      {(STATUS_STYLE[selectedCap.subscriptionStatus]?.label ?? selectedCap.subscriptionStatus)}
                      {selectedCap.maxConcurrentRuns ? ` · Concurrency ${selectedCap.maxConcurrentRuns}` : ''}
                    </span>
                  </div>
                  <div className="border-l-2 border-[#dbe3ea] pl-3">
                    <b className="block text-[#5a6d82]">My run access</b>
                    <span className={selectedCap.personalPermission.canRun ? 'font-semibold text-[#087257]' : 'font-medium text-[#935307]'}>
                      {PERSONAL_REASON_LABELS[selectedCap.personalPermission.reasonCode] ?? selectedCap.personalPermission.reasonCode}
                    </span>
                  </div>
                  <div className="border-l-2 border-[#dbe3ea] pl-3">
                    <b className="block text-[#5a6d82]">Data scope and isolation</b>
                    <span>{selectedCap.isolation} · {(selectedCap.dataClasses ?? []).join(', ') || 'Unspecified'}</span>
                  </div>
                  <div className="border-l-2 border-[#dbe3ea] pl-3">
                    <b className="block text-[#5a6d82]">Request status (separate from active settings)</b>
                    <span>
                      {selectedCap.pendingChange
                        ? `${selectedCap.pendingChange.prRef ?? ''} · ${CHANGE_STATUS_LABELS[selectedCap.pendingChange.status] ?? selectedCap.pendingChange.status}`
                        : 'No pending changes'}
                    </span>
                  </div>
                </div>

                {/* Provider Consumer Comparison */}
                {view === 'owned' && selectedCap.availableActions.includes('view_consumer_bindings') && (
                  <div className="border-t border-[#eaf0f5] px-4 py-3 text-xs space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <b>Compare consumer access ({consumerBindings.length})</b>
                      <input type="search" value={consumerSearch} onChange={(e) => { setConsumerSearch(e.target.value); setConsumerPage(1) }} placeholder="Search consumers…" className="h-7 rounded border border-[#c7d3dd] px-2 text-xs" />
                    </div>
                    {consumerBindings.length === 0 ? (
                      <p className="text-[#5a6d82]">No authorized consumers yet.</p>
                    ) : (
                      <div className="divide-y divide-[#eaf0f5]">
                        {consumerBindings.map((row) => (
                          <div key={row.bindingId} className="flex flex-wrap items-center justify-between gap-2 py-2">
                            <div>
                              <b>{row.consumerTenantName}</b>
                              <small className="block text-[11px] text-[#5a6d82]">{row.status} · Concurrency {row.maxConcurrentRuns} · {row.environment}</small>
                            </div>
                            {row.status === 'active' && (
                              <button type="button" onClick={() => openProviderRevokeConsumerProposal(selectedCap, row)} className="rounded border border-[#b42318] px-2.5 py-1 text-[11px] font-medium text-[#b42318] hover:bg-[#fff5f5]">
                                Revoke access
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                    {consumerTotalPages > 1 && (
                      <div className="flex items-center justify-between text-[11px] text-[#5a6d82]">
                        <span>Page {consumerPage} / {consumerTotalPages}</span>
                        <div className="flex gap-1">
                          <button type="button" disabled={consumerPage <= 1} onClick={() => setConsumerPage((p) => p - 1)} className="rounded border px-2 py-0.5 disabled:opacity-40">Previous</button>
                          <button type="button" disabled={consumerPage >= consumerTotalPages} onClick={() => setConsumerPage((p) => p + 1)} className="rounded border px-2 py-0.5 disabled:opacity-40">Next</button>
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
            <h3 className="text-sm font-semibold">Delivery workflow preflight</h3>
            <p className="mt-0.5 text-xs text-[#5a6d82]">Check active permissions, contract versions, expiry dates, quotas and emergency blocks for remote steps without starting a run.</p>
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <label className="flex flex-col gap-1 text-xs">
                <span className="text-[#5a6d82]">Workflow ID</span>
                <input type="text" value={preflightWorkflowId} onChange={(e) => { invalidatePreflight(); setPreflightWorkflowId(e.target.value) }} className="h-8 w-44 rounded-md border border-[#c7d3dd] px-2 text-xs" />
              </label>
              <label className="flex flex-col gap-1 text-xs">
                <span className="text-[#5a6d82]">Consumer Runtime</span>
                <select value={preflightRuntimeId} onChange={(e) => { invalidatePreflight(); setPreflightRuntimeId(e.target.value); const f = runtimes.find((r) => r.id === e.target.value); if (f) setPreflightEnv(f.environment) }} className="h-8 max-w-[220px] rounded-md border border-[#c7d3dd] bg-white px-2 text-xs">
                  {runtimes.length === 0 && <option value="">No runtime available</option>}
                  {runtimes.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.environment})</option>)}
                </select>
              </label>
              <button type="button" disabled={preflightLoading || !preflightRuntimeId} onClick={() => void runPreflight()} className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[#0f62fe] px-3 text-xs font-medium text-white hover:bg-[#0353e9] disabled:opacity-50">
                <PlayCircle size={13} />
                {preflightLoading ? 'Checking…' : 'Run preflight'}
              </button>
            </div>
            {preflightResult && (
              <div className="mt-3 rounded-lg border border-[#dbe3ea] bg-[#f8fafc] p-3 text-xs">
                <div>Workflow {preflightResult.workflowId} · Runtime {preflightResult.consumerRuntimeId} · Environment {preflightResult.environment}</div>
                <div className="font-semibold">
                  Preflight result · <span className={preflightResult.canStart ? 'text-[#087257]' : 'text-[#b42318]'}>{preflightResult.canStart ? 'Ready (canStart = true)' : 'Blocked (canStart = false)'}</span>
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
              <h3 className="text-sm font-bold">{tenantName} · Members & Roles</h3>
            </div>
            {isAdmin && users.length > 0 && teams.length > 0 && (
              <button type="button" onClick={openCreateRoleBindingProposal} className="inline-flex items-center gap-1 rounded-md bg-[#0f62fe] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0353e9]">
                <Plus size={13} />
                Add role binding
              </button>
            )}
          </div>
          <div className="rounded border-l-3 border-[#224fc4] bg-[#f0f5ff] px-3 py-2">
            <b>You · {session.user.displayName}</b>
            <span className="ml-2 rounded bg-[#edf2ff] px-2 py-0.5 font-semibold text-[#244d9d]">
              {session.isPlatformAdmin ? 'Platform Admin' : session.managedTeamIds.length > 0 ? 'Team Admin' : 'Member'}
            </span>
            <small className="mt-0.5 block text-[11px] text-[#5a6d82]">
              {session.isPlatformAdmin ? 'Can manage settings. No run role assigned.' : isAdmin ? 'Assign Viewer, Developer or Operator only to other members of your team.' : 'Only delegated administrators can see other members’ roles.'}
            </small>
          </div>
          {membersLoading ? (
            <p className="text-[#5a6d82]">Loading…</p>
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
                        <small className="block text-[11px] text-[#5a6d82]">{String(r.applied.spec.subjectType)}: {String(r.applied.spec.subjectId).slice(0, 12)} · {r.environment ?? 'Global'}</small>
                      </div>
                      {canDelete ? (
                        <button
                          type="button"
                          onClick={() =>
                            setProposalIntent({
                              title: `Remove role binding for ${r.id}`,
                              subtitle: 'Remove this role in this scope and keep the account.',
                              scopeType: 'tenant',
                              tenantId,
                              environment: (r.environment as 'DEV' | 'UAT' | 'PROD') ?? undefined,
                              op: 'delete',
                              kind: 'RoleBinding',
                              resourceId: r.id,
                              expectedRevision: r.revision,
                              destructiveNotice: 'Removing this binding preserves the user account.',
                              fields: [],
                              initialValues: {},
                              buildDocument: () => ({})
                            })
                          }
                          className="rounded border border-[#b42318] px-2.5 py-1 text-[11px] font-medium text-[#b42318] hover:bg-[#fff5f5]"
                        >
                          Remove binding
                        </button>
                      ) : (
                        <span className="text-[11px] text-[#8a99ad]">Protected admin role</span>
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
              <h3 className="text-sm font-bold">Tenant Settings</h3>
              <span className="text-[11px] text-[#5a6d82]">Tenant-wide impact</span>
            </div>

            {!tenantId ? (
              <p>You have no tenant memberships. Request a tenant at platform scope and assign members after approval.</p>
            ) : tenantLoading ? (
              <p className="text-[#5a6d82]">Loading…</p>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#173349] p-4 text-white">
                  <div>
                    <div className="text-base font-bold">{currentNameVal}</div>
                    <small className="block text-[12px] text-[#c8e1ee]">
                      Active · v{currentTenantRow?.revision ?? 1} · {String(currentTenantRow?.applied.spec.isolationMode ?? 'dedicated_schema')}
                    </small>
                  </div>
                  <div className="text-right">
                    <strong className="text-3xl font-bold leading-none text-[#5eead4]">{currentQuotaVal}</strong>
                    <span className="ml-1.5 text-xs text-[#c8e1ee]"> concurrent runs</span>
                  </div>
                </div>

                {isVersioned && session.isPlatformAdmin && currentTenantRow ? (
                  <form className="space-y-3" onSubmit={(e) => void handleInlineUnitSubmit(e)}>
                    <label className="grid gap-1 font-semibold">
                      Display name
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
                      Max concurrent runs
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
                        Approved limit {approvedLimit} (hard limit {hardLimit}). Higher requests automatically go to review.
                      </small>
                    </label>
                    <label className="grid gap-1 font-semibold">
                      Reason ({unitNeedsReview ? 'required for review' : 'optional'})
                      <input
                        type="text"
                        value={unitReasonInput}
                        onChange={(e) => setUnitReasonInput(e.target.value)}
                        maxLength={120}
                        placeholder="e.g. Increase integration test capacity"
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
                          ? `Enter an integer from 1 to ${hardLimit}.`
                          : unitNeedsReview
                            ? 'Above the approved limit. Independent review required.'
                            : 'Effective immediately after saving'}
                      </span>
                      <button
                        type="submit"
                        disabled={!unitDirty || unitInvalid || unitSaving}
                        className="rounded-md bg-[#0f62fe] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#0353e9] disabled:opacity-45"
                      >
                        {unitSaving ? 'Processing…' : unitNeedsReview ? 'Submit for review' : 'Save changes'}
                      </button>
                    </div>
                  </form>
                ) : (
                  <p className="text-[#5a6d82]">{!session.isPlatformAdmin ? 'Contact a platform administrator to adjust quotas.' : session.configMode === 'gitops' ? 'Use GitOps to change tenant settings.' : 'Legacy mode is active. Enable versioned mode to create tenants and review requests here.'}</p>
                )}
              </>
            )}
                {canProposeTenant && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#eaf0f5] pt-3">
                    <button type="button" onClick={openCreateTenantProposal} className="rounded-md border border-[#c7d3dd] bg-white px-3 py-1.5 text-xs font-medium hover:bg-[#f2f5f9]">
                      + Add tenant
                    </button>
                    {currentTenantRow && (
                      <button
                        type="button"
                        onClick={() =>
                          setProposalIntent({
                            title: `Propose removal of ${currentTenantRow.id}`,
                            subtitle: 'Review dependencies and retention before removal. Hosts and business data are preserved.',
                            scopeType: 'platform',
                            op: 'delete',
                            kind: 'Tenant',
                            resourceId: currentTenantRow.id,
                            expectedRevision: currentTenantRow.revision,
                            tenantWideImpact: true,
                            destructiveNotice: 'Removing a tenant does not automatically delete business data.',
                            fields: [
                              { name: 'dependencyList', label: 'Dependency checklist', type: 'textarea', required: true },
                              { name: 'retentionPlan', label: 'Data retention plan', type: 'textarea', required: true }
                            ],
                            initialValues: { dependencyList: '', retentionPlan: '' },
                            buildDocument: () => ({})
                          })
                        }
                        className="rounded-md border border-[#b42318] bg-white px-3 py-1.5 text-xs font-medium text-[#b42318] hover:bg-[#fff5f5]"
                      >
                        Remove tenant
                      </button>
                    )}
                  </div>
                )}
          </section>

          {/* RIGHT: Version History Card */}
          {isVersioned && tenantId && <section className="rounded-xl border border-[#dbe3ea] bg-white p-5 space-y-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold">Version history</h3>
              <History size={16} className="text-[#5a6d82]" />
            </div>
            <p className="text-[11px] text-[#5a6d82]">Every save is recorded. Restoring creates a new version and preserves previous revisions.</p>
            <div className="divide-y divide-[#eaf0f5]">
              {tenantRevisions.length === 0 ? (
                <p className="py-3 text-[#5a6d82]">No previous versions.</p>
              ) : (
                tenantRevisions.slice(0, 5).map((rev) => {
                  const isCurrent = rev.revision === currentTenantRow?.revision
                  return (
                    <div key={rev.id} className="flex items-center justify-between gap-2 py-2.5">
                      <div className="min-w-0">
                        <b className="font-mono text-[#172536]">
                          v{rev.revision} · Concurrency {rev.snapshot?.spec?.quota?.maxConcurrentRuns ?? '-'}
                        </b>
                        <small className="block truncate text-[11px] text-[#5a6d82]">
                          {rev.actorName || 'system'} · {rev.createdAt.slice(0, 16).replace('T', ' ')} · {rev.reason}
                        </small>
                      </div>
                      {isCurrent ? (
                        <span className="shrink-0 rounded-md bg-[#e1f5eb] px-2 py-0.5 text-[11px] font-semibold text-[#146245]">Current version</span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => openRollbackProposal(rev)}
                          className="shrink-0 rounded border border-[#c7d3dd] bg-white px-2.5 py-1 text-[11px] font-medium hover:bg-[#f2f5f9]"
                        >
                          Compare and restore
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
              View full history
            </button>
          </section>}
        </div>
      )}

      {/* TAB 4: CHANGE CENTER (.rev-box + .rev-tab + .rev-item) */}
      {subTab === 'requests' && (
        <section className="rounded-xl border border-[#dbe3ea] bg-white p-5 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold">{isVersioned ? 'Change Center' : 'My requests'}</h3>
            {session.isPlatformAdmin && tenantId && (
              <div className="inline-flex rounded-md border border-[#c7d3dd] p-0.5">
                <button type="button" onClick={() => setRequestsScope('tenant')} className={`rounded px-2.5 py-1 ${requestsScope === 'tenant' ? 'bg-[#19354b] text-white' : 'text-[#3b4f66]'}`}>This tenant</button>
                <button type="button" onClick={() => setRequestsScope('platform')} className={`rounded px-2.5 py-1 ${requestsScope === 'platform' ? 'bg-[#19354b] text-white' : 'text-[#3b4f66]'}`}>Platform</button>
              </div>
            )}
          </div>

          {isVersioned && (
            <div className="flex flex-wrap gap-1.5" role="tablist">
              {(
                [
                  ['reviewable', 'Awaiting my review'],
                  ['mine', 'My requests'],
                  ['history', 'Change history']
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
            <p className="py-4 text-[#5a6d82]">Loading…</p>
          ) : changeCenterView === 'history' ? (
            revisions.length === 0 ? (
              <div className="rounded border-l-3 border-[#224fc4] bg-[#f0f5ff] p-3">No committed versions in this scope.</div>
            ) : (
              <div className="divide-y divide-[#eaf0f5]">
                {revisions.map((rev) => (
                  <div key={rev.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                    <div className="min-w-0">
                      <b className="font-mono">v{rev.revision} · {rev.kind}:{rev.resourceId}</b>
                      <small className="block text-[11px] text-[#5a6d82]">
                        {rev.actorName || 'system'} · {rev.source}{rev.restoredFromRevision ? ` (restored from v${rev.restoredFromRevision})` : ''} · {rev.reason}
                      </small>
                    </div>
                    {rev.kind === 'Tenant' && rev.resourceId === tenantId && currentTenantRow && session.isPlatformAdmin && (
                      <button type="button" onClick={() => openRollbackProposal(rev)} className="rounded border border-[#c7d3dd] bg-white px-2.5 py-1 text-[11px] font-medium hover:bg-[#f2f5f9]">
                        Compare and restore
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )
          ) : requests.length === 0 ? (
            <div className="rounded border-l-3 border-[#224fc4] bg-[#f0f5ff] p-3">
              {changeCenterView === 'reviewable' ? 'No requests awaiting your review.' : 'No records yet. Start in Capability Access or Tenant Settings.'}
            </div>
          ) : (
            <div className="divide-y divide-[#eaf0f5]">
              {requests.map((item) => (
                <div key={item.changeId} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <b>#{item.prRef ?? item.changeId.slice(0, 8)} · {item.reason}</b>
                    <small className="block text-[11px] text-[#5a6d82]">
                      {item.environment ?? 'Global'} · r{item.changeRevision ?? 1} · {item.decisions?.length ?? 0} votes · {item.createdAt.slice(0, 16).replace('T', ' ')}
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
                          Approve
                        </button>
                        <input type="text" aria-label="Reason for return" placeholder="Reason for return" value={rejectReasonById[item.changeId] ?? ''} onChange={(e) => setRejectReasonById((p) => ({ ...p, [item.changeId]: e.target.value }))} className="h-7 w-24 rounded border border-[#c7d3dd] px-2 text-[11px]" />
                        <button type="button" disabled={decidingId === item.changeId} onClick={() => void handleDecision(item, 'reject')} className="rounded border border-[#b42318] px-2.5 py-1 text-[11px] font-semibold text-[#b42318] hover:bg-[#fff5f5] disabled:opacity-50">
                          Return
                        </button>
                      </>
                    )}
                    {item.canWithdraw && (
                      <button type="button" disabled={withdrawingId === item.changeId} onClick={() => void handleWithdraw(item)} className="inline-flex items-center gap-1 rounded border border-[#b42318] px-2.5 py-1 text-[11px] font-semibold text-[#b42318] hover:bg-[#fff5f5] disabled:opacity-50">
                        <Undo2 size={11} />
                        {withdrawingId === item.changeId ? 'Withdrawing…' : 'Withdraw request'}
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
                ? `Saved and applied (ID ${res.prRef}).`
                : `Request submitted ${res.prRef} (status ${CHANGE_STATUS_LABELS[res.status] ?? res.status}).`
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
