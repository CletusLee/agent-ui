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
      setError(err instanceof ManagedApiError ? `Load failed (${err.code})` : 'Could not load configuration.')
    } finally {
      setLoading(false)
    }
  }, [basePath, onSessionExpired])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  async function handlePreviewPlan() {
    if (!proposalId.trim()) {
      setError('Enter the target resource ID.')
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
      setError(err instanceof ManagedApiError ? `Preview failed (${err.code})` : 'Could not preview the plan.')
    } finally {
      setBusy(false)
    }
  }

  async function handleSubmitChange() {
    if (!planResult || !planResult.ok || !proposalReason.trim()) {
      setError('Resolve all preview issues and enter a reason for the change.')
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
          ? `Submitted change request ${res.prRef} (status ${res.status}). Awaiting review, merge and sync.`
          : res.status === 'applied' ? 'Changes saved and applied.' : `Submitted change request (status ${res.status}). Awaiting independent review.`
      )
      setPlanResult(null)
      setSubTab('changes')
      await loadAll()
    } catch (err) {
      if (err instanceof ManagedApiError && err.status === 401 && err.source === 'platform') {
        onSessionExpired()
        return
      }
      setError(err instanceof ManagedApiError ? `Submission failed (${err.code})` : 'Could not submit the change request.')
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
      setNotice('Requested a sync check against the protected branch. Browser edits are never applied directly.')
    } catch (err) {
      setError(err instanceof ManagedApiError ? `Reconciliation failed (${err.code})` : 'Could not start reconciliation.')
    } finally {
      setBusy(false)
    }
  }

  async function handleSuspend() {
    if (!tenantId || !suspTargetId.trim() || !suspTicket.trim() || !suspReason.trim()) {
      setError('Enter a target ID, ticket number and reason for the emergency block.')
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
      setNotice('Emergency block saved independently. It remains active after syncs and restarts.')
      setSuspTargetId('')
      setSuspTicket('')
      setSuspReason('')
      await loadAll()
    } catch (err) {
      setError(err instanceof ManagedApiError ? `Block failed (${err.code})` : 'Could not create the emergency block.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="space-y-4 text-[#172536]" aria-label="Configuration">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#dbe3ea] bg-white p-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <FileCode2 size={18} className="text-[#0f62fe]" />
            <h2 className="text-base font-bold">Configuration as code</h2>
            <span className="rounded-full bg-[#eef4ff] px-2.5 py-0.5 text-xs font-medium text-[#0f62fe]">
              {tenantName}
            </span>
          </div>
          <p className="mt-1 text-xs text-[#5a6d82]">
            {session.configMode === 'gitops'
              ? 'Git stores the desired configuration. PostgreSQL stores the applied version. Every change requires a preview, review, merge and controlled sync.'
              : versioned
                ? 'PostgreSQL stores the applied configuration, immutable revisions and review history. Save within approved limits. Sensitive changes and limit increases require independent review.'
                : 'Legacy mode is active. In-app version reviews are disabled.'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[#c7d3dd] bg-white px-3 text-xs font-medium hover:bg-[#f2f5f9]"
        >
          <RefreshCw size={13} />
          Refresh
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
      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Configuration tabs">
        {(
          [
            ['resources', `Applied resources (${resources.length})`],
            ['changes', `Change requests (${changes.length})`],
            ...(canPropose ? [['propose', 'Propose change (form or YAML)']] : []),
            ...(session.configMode === 'gitops' ? [['sync', `Sync and drift (${syncData?.syncState ?? 'Unknown'})`]] : [])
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
            Applied version <span className="font-mono text-[#172536]">{syncData?.appliedCommit ?? (session.configMode === 'gitops' ? 'Never synced' : 'Pending application')}</span>
          </div>
          {loading ? (
            <p className="p-4 text-xs text-[#5a6d82]">Loading…</p>
          ) : resources.length === 0 ? (
            <p className="p-4 text-xs text-[#5a6d82]">No applied resources in this scope.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[540px] text-left text-xs">
                <thead className="border-b border-[#eaf0f5] bg-[#f8fafc] text-[#5a6d82]">
                  <tr>
                    <th className="px-4 py-2 font-medium">Kind</th>
                    <th className="px-3 py-2 font-medium">Resource ID</th>
                    <th className="px-3 py-2 font-medium">Environment</th>
                    <th className="px-3 py-2 font-medium">Revision</th>
                    <th className="px-4 py-2 font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#eaf0f5]">
                  {resources.map((r) => (
                    <tr key={r.key}>
                      <td className="px-4 py-2 font-medium">{r.kind}</td>
                      <td className="px-3 py-2 font-mono">{r.id}</td>
                      <td className="px-3 py-2">{r.environment ?? 'Global'}</td>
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
                            Propose change
                          </button>
                        ) : (
                          <span className="text-[#8a99ad]">Read-only</span>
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
            <p className="p-4 text-xs text-[#5a6d82]">No change requests yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[600px] text-left text-xs">
                <thead className="border-b border-[#eaf0f5] bg-[#f8fafc] text-[#5a6d82]">
                  <tr>
                    <th className="px-4 py-2 font-medium">{session.configMode === 'gitops' ? 'PR reference' : 'Change ID'}</th>
                    <th className="px-3 py-2 font-medium">Status</th>
                    <th className="px-3 py-2 font-medium">Reason</th>
                    <th className="px-3 py-2 font-medium">Base → Applied version</th>
                    <th className="px-4 py-2 font-medium">Time</th>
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
                        {c.baseCommit.slice(0, 8)} → {c.appliedCommit ? c.appliedCommit.slice(0, 8) : 'Pending application'}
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
              <span className="text-[#5a6d82]">Action</span>
              <select
                value={proposalOp}
                onChange={(e) => setProposalOp(e.target.value as typeof proposalOp)}
                className="h-8 rounded-md border border-[#c7d3dd] bg-white px-2 text-xs"
              >
                <option value="create">Create</option>
                <option value="update">Update</option>
                <option value="delete">Delete</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="text-[#5a6d82]">Resource kind</span>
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
              <span className="text-[#5a6d82]">Environment</span>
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
              <span className="text-[#5a6d82]">Resource ID</span>
              <input
                type="text"
                value={proposalId}
                onChange={(e) => setProposalId(e.target.value)}
                placeholder="e.g. delivery-impact"
                className="h-8 rounded-md border border-[#c7d3dd] px-2 text-xs"
              />
            </label>
          </div>

          {proposalOp !== 'delete' && (
            <label className="flex flex-col gap-1 text-xs">
              <span className="text-[#5a6d82]">Configuration YAML (apiVersion: agent-platform/v1alpha1)</span>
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
            <span className="text-[#5a6d82]">Reason for change</span>
            <input
              type="text"
              value={proposalReason}
              onChange={(e) => setProposalReason(e.target.value)}
              placeholder="Describe the purpose and impact of this change"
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
              Preview changes and review requirements
            </button>
            <button
              type="button"
              disabled={busy || !planResult?.ok}
              onClick={() => void handleSubmitChange()}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#0f62fe] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0353e9] disabled:opacity-50"
            >
              {session.configMode === 'gitops' ? <GitPullRequest size={13} /> : <FileCode2 size={13} />}
              {session.configMode === 'gitops' ? 'Submit change request (open PR)' : directSave ? 'Save and apply' : 'Submit change request'}
            </button>
          </div>

          {planResult && (
            <div className="rounded-lg border border-[#dbe3ea] bg-[#f8fafc] p-3 text-xs space-y-2">
              <div className="font-semibold">
                Plan summary · <span className="font-mono">{planResult.digest.slice(0, 12)}</span> ·{' '}
                <span className={planResult.ok ? 'text-[#146c43]' : 'text-[#b42318]'}>
                  {planResult.ok ? (directSave ? 'Validated, ready to save' : 'Validated, ready for review') : 'Blocked'}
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
                  <div className="font-medium text-[#3b4f66]">Required approvals</div>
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
              <h3 className="text-sm font-semibold">Sync status and drift</h3>
              {canPropose && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleReconcile()}
                  className="rounded-md border border-[#c7d3dd] px-3 py-1 text-xs font-medium hover:bg-[#f2f5f9]"
                >
                  Request reconciliation
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <div className="rounded-lg bg-[#f8fafc] p-2.5">
                <div className="text-[#5a6d82]">Sync status</div>
                <div className="mt-0.5 font-semibold">{syncData?.syncState ?? 'Unknown'}</div>
              </div>
              <div className="rounded-lg bg-[#f8fafc] p-2.5">
                <div className="text-[#5a6d82]">Desired / applied commit</div>
                <div className="mt-0.5 font-mono">
                  {syncData?.desiredCommit?.slice(0, 10) ?? '—'} / {syncData?.appliedCommit?.slice(0, 10) ?? '—'}
                </div>
              </div>
              <div className="rounded-lg bg-[#f8fafc] p-2.5">
                <div className="text-[#5a6d82]">Last checked</div>
                <div className="mt-0.5">{syncData?.lastCheckedAt ?? 'Never checked'}</div>
              </div>
            </div>
          </div>

          {/* Emergency Suspensions */}
          <div className="rounded-xl border border-[#dbe3ea] bg-white p-4 text-xs space-y-3">
            <div className="flex items-center gap-1.5">
              <ShieldBan size={15} className="text-[#b42318]" />
              <h3 className="text-sm font-semibold">
                {session.configMode === 'gitops' ? 'Emergency blocks (independent of Git sync and host health)' : 'Emergency blocks (independent of host health)'}
              </h3>
            </div>
            {syncData?.activeSuspensions?.length ? (
              <ul className="space-y-1.5">
                {syncData.activeSuspensions.map((s) => (
                  <li key={s.suspensionId} className="rounded-lg border border-[#f5c2c7] bg-[#fff5f5] p-2.5">
                    <span className="font-semibold text-[#b42318]">
                      [{s.targetKind}] {s.targetId} ({s.environment})
                    </span>{' '}
                    · Ticket {s.ticketId} · {s.reason}
                    {s.reviewOverdue && <span className="ml-2 font-bold text-[#b42318]">(review overdue)</span>}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[#5a6d82]">No active emergency blocks.</p>
            )}

            {canPropose && tenantId && (
              <div className="grid grid-cols-1 gap-2 border-t border-[#eaf0f5] pt-3 sm:grid-cols-5">
                <select
                  aria-label="Target type"
                  value={suspTargetKind}
                  onChange={(e) => setSuspTargetKind(e.target.value as typeof suspTargetKind)}
                  className="h-8 rounded-md border border-[#c7d3dd] bg-white px-2 text-xs"
                >
                  <option value="ServiceSubscription">ServiceSubscription</option>
                  {session.isPlatformAdmin && <option value="Runtime">Runtime</option>}
                </select>
                <input
                  type="text"
                  placeholder="Target ID"
                  value={suspTargetId}
                  onChange={(e) => setSuspTargetId(e.target.value)}
                  className="h-8 rounded-md border border-[#c7d3dd] px-2 text-xs"
                />
                <input
                  type="text"
                  placeholder="Ticket number (e.g. INC-101)"
                  value={suspTicket}
                  onChange={(e) => setSuspTicket(e.target.value)}
                  className="h-8 rounded-md border border-[#c7d3dd] px-2 text-xs"
                />
                <input
                  type="text"
                  placeholder="Reason for emergency block"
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
                  Block now
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
