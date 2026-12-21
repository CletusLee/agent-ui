'use client'

import { useCallback, useEffect, useState } from 'react'
import { readCsrfToken } from './api'

type TenantMember = {
  bindingId: string
  userId: string
  displayName: string
  status: string
  role: 'tenant_admin' | 'developer' | 'operator' | 'viewer'
  environments: string[]
  runtimeIds: string[] | null
  scopeValid: boolean
  revision: number
}

type MemberCandidate = {
  userId: string
  displayName: string
}

type RoleChangeItem = {
  changeId: string
  status: string
  changeRevision: number
  reason: string
  createdBy: string
  approvalRequirements: Array<{ role: string; tenantId?: string | null; reason?: string }>
  createdAt: string
}

type PreviewState = {
  ok: boolean
  errors: Array<{ path: string; code: string }>
  requiresPlatformApproval: boolean
  current: { role: string; environments: string[]; runtimeIds?: string[] } | null
  next: { role: string; environments: string[]; runtimeIds?: string[] } | null
  diff: { op: string; roleChanged: boolean; environmentsChanged: boolean; runtimesChanged: boolean }
}

const ROLE_OPTIONS: Array<{ value: TenantMember['role']; label: string }> = [
  { value: 'viewer', label: 'Viewer (read summaries)' },
  { value: 'developer', label: 'Developer (start and cancel own runs)' },
  { value: 'operator', label: 'Operator (schedules and queues)' },
  { value: 'tenant_admin', label: 'Tenant Admin (requires platform review)' }
]

const ENV_OPTIONS = ['DEV', 'UAT', 'PROD'] as const

function formatRuntimeScope(value: { runtimeIds?: string[] } | null): string {
  if (!value) return 'None'
  if (value.runtimeIds === undefined) return 'All'
  return value.runtimeIds.length ? value.runtimeIds.join(', ') : 'Invalid scope'
}

function getCsrfToken(): string {
  return readCsrfToken() ?? ''
}

function makeKey(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * TR-04 Phase 2 tenant member and role change panel.
 * Connects strictly to server-authorized v1alpha2 endpoints with no YAML editor
 * and no Team filters. Resets drafts and selections whenever tenantId changes.
 */
export function ManagedTenantMembersPanel({
  tenantId,
  tenantName,
  currentUserId,
  isPlatformAdmin
}: {
  tenantId: string
  tenantName: string
  currentUserId: string
  isPlatformAdmin: boolean
}) {
  const [members, setMembers] = useState<TenantMember[]>([])
  const [candidates, setCandidates] = useState<MemberCandidate[]>([])
  const [changes, setChanges] = useState<RoleChangeItem[]>([])
  const [historyAvailable, setHistoryAvailable] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [forbidden, setForbidden] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const [selectedUserId, setSelectedUserId] = useState('')
  const [op, setOp] = useState<'create' | 'update' | 'delete'>('create')
  const [expectedRevision, setExpectedRevision] = useState<number | undefined>(undefined)
  const [bindingId, setBindingId] = useState('')
  const [role, setRole] = useState<TenantMember['role']>('viewer')
  const [environments, setEnvironments] = useState<string[]>(['UAT'])
  const [runtimeIds, setRuntimeIds] = useState<string[] | null>(null)
  const [reason, setReason] = useState('')
  const [preview, setPreview] = useState<PreviewState | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [decisionReason, setDecisionReason] = useState<Record<string, string>>({})

  const loadAll = useCallback(async (signal?: AbortSignal) => {
    if (!tenantId) return
    setLoading(true)
    setError(null)
    const headers = { 'X-Tenant-Id': tenantId }
    try {
      const [mRes, cRes, chRes] = await Promise.all([
        fetch(`/api/control-plane/v1/tenants/${encodeURIComponent(tenantId)}/members?limit=100`, { headers, signal }),
        fetch(`/api/control-plane/v1/tenants/${encodeURIComponent(tenantId)}/member-candidates?limit=100`, { headers, signal }),
        fetch(`/api/control-plane/v1/tenants/${encodeURIComponent(tenantId)}/members/changes?limit=50`, { headers, signal })
      ])
      if (!mRes.ok) {
        const body = (await mRes.json().catch(() => null)) as { code?: string } | null
        if (mRes.status === 403 && body?.code === 'tenant_members_forbidden') {
          setForbidden(true)
          setError(null)
        } else {
          setForbidden(false)
          setError(body?.code ?? `Could not load members (HTTP ${mRes.status})`)
        }
        setMembers([])
        setCandidates([])
        setChanges([])
        setHistoryAvailable(false)
        return
      }
      setForbidden(false)
      const mData = (await mRes.json()) as { items?: TenantMember[] }
      const cData = cRes.ok ? ((await cRes.json()) as { items?: MemberCandidate[] }) : { items: [] }
      const chData = chRes.ok ? ((await chRes.json()) as { items?: RoleChangeItem[] }) : { items: [] }
      setMembers(mData.items ?? [])
      setCandidates(cData.items ?? [])
      setChanges(chData.items ?? [])
      setHistoryAvailable(chRes.ok)
      const failures = [!cRes.ok && 'Could not load eligible accounts', !chRes.ok && 'Could not load role change history'].filter(Boolean)
      if (failures.length) setError(failures.join(';'))
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return
      setHistoryAvailable(false)
      setError('Could not load tenant members. Try again later.')
    } finally {
      setLoading(false)
    }
  }, [tenantId])

  useEffect(() => {
    // Isolate state strictly on tenant switch (TR-04)
    setSelectedUserId('')
    setOp('create')
    setExpectedRevision(undefined)
    setBindingId('')
    setRole('viewer')
    setEnvironments(['UAT'])
    setRuntimeIds(null)
    setReason('')
    setPreview(null)
    setNotice(null)
    setError(null)
    setForbidden(false)
    setDecisionReason({})
    setHistoryAvailable(false)
    const controller = new AbortController()
    void loadAll(controller.signal)
    return () => controller.abort()
  }, [tenantId, loadAll])

  const buildPayload = () => ({
    op,
    targetUserId: selectedUserId,
    expectedRevision: op === 'create' ? undefined : expectedRevision,
    document:
      op === 'delete'
        ? undefined
        : {
            apiVersion: 'agent-platform/v1alpha2',
            kind: 'RoleBinding',
            metadata: {
              id: bindingId.trim() || `rb-${tenantId}-${selectedUserId.slice(0, 8)}`,
              tenantId
            },
            spec: {
              userId: selectedUserId,
              role,
              environments,
              ...(op === 'update' && runtimeIds !== null ? { runtimeIds } : {})
            }
          }
  })

  const handlePreview = async () => {
    if (!selectedUserId) {
      setError('Select a member or eligible account first.')
      return
    }
    setSubmitting(true)
    setError(null)
    setNotice(null)
    try {
      const res = await fetch(`/api/control-plane/v1/tenants/${encodeURIComponent(tenantId)}/members/preview`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Tenant-Id': tenantId,
          'X-CSRF-Token': getCsrfToken()
        },
        body: JSON.stringify(buildPayload())
      })
      const data = (await res.json()) as PreviewState
      setPreview(data)
      if (!res.ok) setError('Preview validation failed. Review the issues below.')
    } catch {
      setError('Preview request failed.')
    } finally {
      setSubmitting(false)
    }
  }

  const handleSubmitProposal = async () => {
    if (!selectedUserId || !reason.trim()) {
      setError('Select an account and enter a reason before submitting.')
      return
    }
    setSubmitting(true)
    setError(null)
    setNotice(null)
    try {
      const res = await fetch(`/api/control-plane/v1/tenants/${encodeURIComponent(tenantId)}/members/proposals`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Tenant-Id': tenantId,
          'X-CSRF-Token': getCsrfToken(),
          'Idempotency-Key': makeKey('role-prop')
        },
        body: JSON.stringify({ ...buildPayload(), reason: reason.trim() })
      })
      const data = (await res.json()) as { changeId?: string; code?: string }
      if (!res.ok) {
        setError(data.code ?? `Submission failed (HTTP ${res.status})`)
        return
      }
      setNotice(`Role change submitted for independent review · ${data.changeId}`)
      setPreview(null)
      setReason('')
      await loadAll()
    } catch {
      setError('Submission request failed.')
    } finally {
      setSubmitting(false)
    }
  }

  const handleDecision = async (item: RoleChangeItem, decision: 'approve' | 'reject') => {
    const note = (decisionReason[item.changeId] ?? '').trim()
    if (decision === 'reject' && !note) {
      setError('Enter a reason for returning this request.')
      return
    }
    setSubmitting(true)
    setError(null)
    setNotice(null)
    try {
      const res = await fetch(
        `/api/control-plane/v1/tenants/${encodeURIComponent(tenantId)}/members/changes/${encodeURIComponent(item.changeId)}/decisions`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Tenant-Id': tenantId,
            'X-CSRF-Token': getCsrfToken(),
            'Idempotency-Key': makeKey('role-dec')
          },
          body: JSON.stringify({
            decision,
            reason: note || 'Approve role change',
            expectedChangeRevision: item.changeRevision
          })
        }
      )
      const data = (await res.json()) as { status?: string; code?: string }
      if (!res.ok) {
        setError(data.code ?? `Review failed (HTTP ${res.status})`)
        return
      }
      setNotice(`Change status updated to ${data.status}`)
      await loadAll()
    } catch {
      setError('Review request failed.')
    } finally {
      setSubmitting(false)
    }
  }

  const toggleEnv = (env: string) => {
    setPreview(null)
    setEnvironments(prev => (prev.includes(env) ? prev.filter(e => e !== env) : [...prev, env]))
  }

  const selectMemberForEdit = (member: TenantMember, nextOp: 'update' | 'delete') => {
    setOp(nextOp)
    setSelectedUserId(member.userId)
    setBindingId(member.bindingId)
    setExpectedRevision(member.revision)
    setRole(member.role)
    setEnvironments(member.environments)
    setRuntimeIds(member.runtimeIds === null ? null : [...member.runtimeIds])
    setPreview(null)
  }

  return (
    <section className="space-y-4 rounded-xl border border-border/60 bg-background/60 p-4" aria-label="Tenant members and roles (v1alpha2)">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">Members & Roles (one active binding per tenant)</h3>
          <p className="text-xs text-muted-foreground">
            Tenant {tenantName} ({tenantId}). Each account can have one role binding in this tenant. All changes require independent review.
          </p>
        </div>
        <button
          type="button"
          className="rounded-md border border-border px-2.5 py-1 text-xs hover:bg-muted disabled:opacity-50"
          onClick={() => void loadAll()}
          disabled={loading}
        >
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>

      {error && (
        <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      )}

      {forbidden ? (
        <div className="rounded-md border border-border/70 bg-muted/30 px-3 py-3 text-xs text-muted-foreground">
          Only Platform Admins and fully delegated Tenant Admins can view and manage members and roles.
        </div>
      ) : (
        <>
          <div className="overflow-x-auto rounded-lg border border-border/60">
        <table className="w-full min-w-[560px] text-left text-xs">
          <thead className="bg-muted/40 text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-medium">Username</th>
              <th className="px-3 py-2 font-medium">Role</th>
              <th className="px-3 py-2 font-medium">Environments</th>
              <th className="px-3 py-2 font-medium">Revision</th>
              <th className="px-3 py-2 font-medium">Status</th>
              <th className="px-3 py-2 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/50">
            {members.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-3 py-4 text-center text-muted-foreground">
                  {loading ? 'Loading members…' : 'No member bindings to display.'}
                </td>
              </tr>
            ) : (
              members.map(member => (
                <tr key={member.bindingId}>
                  <td className="px-3 py-2 font-medium">{member.displayName}</td>
                  <td className="px-3 py-2">{member.role}</td>
                  <td className="px-3 py-2">{member.environments.join(', ')}</td>
                  <td className="px-3 py-2">v{member.revision}</td>
                  <td className="px-3 py-2">{member.scopeValid ? member.status : 'Invalid scope'}</td>
                  <td className="space-x-2 px-3 py-2 text-right">
                    <button
                      type="button"
                      className="rounded border border-border px-2 py-0.5 hover:bg-muted disabled:opacity-40"
                      disabled={member.userId === currentUserId}
                      onClick={() => selectMemberForEdit(member, 'update')}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="rounded border border-destructive/40 px-2 py-0.5 text-destructive hover:bg-destructive/10 disabled:opacity-40"
                      disabled={member.userId === currentUserId}
                      onClick={() => selectMemberForEdit(member, 'delete')}
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="space-y-3 rounded-lg border border-border/60 p-3">
        <div className="text-xs font-medium">
          Request role change ({op === 'create' ? 'Add member' : op === 'update' ? 'Change role or environments' : 'Remove member'})
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-xs">
            <span className="text-muted-foreground">Target account</span>
            <select
              className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs"
              value={selectedUserId}
              onChange={e => {
                setSelectedUserId(e.target.value)
                setOp('create')
                setExpectedRevision(undefined)
                setBindingId('')
                setRuntimeIds(null)
                setPreview(null)
              }}
            >
              <option value="">Select an existing account…</option>
              {candidates.map(c => (
                <option key={c.userId} value={c.userId}>
                  {c.displayName} (eligible)
                </option>
              ))}
              {members
                .filter(m => m.userId !== currentUserId)
                .map(m => (
                  <option key={m.userId} value={m.userId}>
                    {m.displayName} (current role {m.role})
                  </option>
                ))}
            </select>
          </label>

          {op !== 'delete' && (
            <label className="space-y-1 text-xs">
              <span className="text-muted-foreground">Target role</span>
              <select
                className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs"
                value={role}
                onChange={e => {
                  setRole(e.target.value as TenantMember['role'])
                  setPreview(null)
                }}
              >
                {ROLE_OPTIONS.filter(opt => isPlatformAdmin || (opt.value !== 'tenant_admin' && opt.value !== 'operator')).map(opt => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        {op !== 'delete' && (
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <span className="text-muted-foreground">Environments</span>
            {ENV_OPTIONS.map(env => (
              <label key={env} className="flex items-center gap-1.5">
                <input type="checkbox" checked={environments.includes(env)} onChange={() => toggleEnv(env)} />
                <span>{env}</span>
              </label>
            ))}
          </div>
        )}

        {op === 'update' && (
          <div className="text-xs text-muted-foreground">
            Runtime scope {runtimeIds === null ? 'All runtimes in selected environments' : runtimeIds.join(', ') || 'Invalid scope'}
          </div>
        )}

        <label className="block space-y-1 text-xs">
          <span className="text-muted-foreground">Reason (required for review)</span>
          <input
            type="text"
            className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs"
            value={reason}
            onChange={e => setReason(e.target.value)}
            placeholder="e.g. Grant Developer access for the UAT project"
          />
        </label>

        {preview && (
          <div className="rounded-md border border-border/70 bg-muted/30 px-3 py-2 text-xs">
            <div>
              Preview {preview.ok ? 'Validated, ready for review' : 'Validation failed'}
              {preview.requiresPlatformApproval ? '(Tenant Admin changes require independent platform review)' : ''}
            </div>
            <div className="mt-1">Runtime scope {formatRuntimeScope(preview.current)} → {formatRuntimeScope(preview.next)}{preview.diff.runtimesChanged ? '(scope change)' : ''}</div>
            {preview.errors.length > 0 && (
              <ul className="mt-1 list-inside list-disc text-destructive">
                {preview.errors.map((err, idx) => (
                  <li key={`${err.code}-${idx}`}>
                    {err.path}: {err.code}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-50"
            disabled={submitting || !selectedUserId}
            onClick={() => void handlePreview()}
          >
            Preview changes
          </button>
          <button
            type="button"
            className="rounded-md bg-primary px-3 py-1.5 text-xs text-primary-foreground hover:opacity-90 disabled:opacity-50"
            disabled={submitting || !selectedUserId || !reason.trim()}
            onClick={() => void handleSubmitProposal()}
          >
            Submit for independent review
          </button>
        </div>
      </div>

      <div className="space-y-2">
        <h4 className="text-xs font-semibold">Role change history</h4>
        {!historyAvailable ? (
          <p className="text-xs text-muted-foreground">Role history has not loaded yet.</p>
        ) : changes.length === 0 ? (
          <p className="text-xs text-muted-foreground">No pending or previous role changes.</p>
        ) : (
          <ul className="space-y-2">
            {changes.map(item => {
              const canReview = item.status === 'in_review' && item.createdBy !== currentUserId
              return (
                <li key={item.changeId} className="space-y-2 rounded-lg border border-border/60 p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">
                      {item.status} · v{item.changeRevision}
                    </span>
                    <span className="text-muted-foreground">{item.reason}</span>
                  </div>
                  {canReview && (
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        className="min-w-[180px] flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs"
                        placeholder="Review comment (required to return)"
                        value={decisionReason[item.changeId] ?? ''}
                        onChange={e => setDecisionReason(prev => ({ ...prev, [item.changeId]: e.target.value }))}
                      />
                      <button
                        type="button"
                        className="rounded-md bg-emerald-600 px-2.5 py-1 text-xs text-white hover:bg-emerald-700 disabled:opacity-50"
                        disabled={submitting}
                        onClick={() => void handleDecision(item, 'approve')}
                      >
                        Approve and apply
                      </button>
                      <button
                        type="button"
                        className="rounded-md border border-destructive/40 px-2.5 py-1 text-xs text-destructive hover:bg-destructive/10 disabled:opacity-50"
                        disabled={submitting}
                        onClick={() => void handleDecision(item, 'reject')}
                      >
                        Return
                      </button>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </div>
        </>
      )}
    </section>
  )
}
