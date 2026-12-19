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
  { value: 'viewer', label: 'Viewer（唯讀摘要）' },
  { value: 'developer', label: 'Developer（執行／取消本人 Run）' },
  { value: 'operator', label: 'Operator（排程／佇列操作）' },
  { value: 'tenant_admin', label: 'Tenant Admin（租戶管理，需平台審核）' }
]

const ENV_OPTIONS = ['DEV', 'UAT', 'PROD'] as const

function formatRuntimeScope(value: { runtimeIds?: string[] } | null): string {
  if (!value) return '無'
  if (value.runtimeIds === undefined) return '全部'
  return value.runtimeIds.length ? value.runtimeIds.join(', ') : '範圍異常'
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
          setError(body?.code ?? `無法載入成員清單（HTTP ${mRes.status}）`)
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
      const failures = [!cRes.ok && '無法載入候選帳號', !chRes.ok && '無法載入角色變更紀錄'].filter(Boolean)
      if (failures.length) setError(failures.join('；'))
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return
      setHistoryAvailable(false)
      setError('載入租戶成員資料失敗，請稍後重試。')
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
      setError('請先選擇成員或候選帳號。')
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
      if (!res.ok) setError('預覽未通過驗證，請確認下方錯誤項目。')
    } catch {
      setError('預覽請求失敗。')
    } finally {
      setSubmitting(false)
    }
  }

  const handleSubmitProposal = async () => {
    if (!selectedUserId || !reason.trim()) {
      setError('送審前請選擇目標帳號並填寫變更原因。')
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
        setError(data.code ?? `送審失敗（HTTP ${res.status}）`)
        return
      }
      setNotice(`已送出角色變更申請（待獨立審核）：${data.changeId}`)
      setPreview(null)
      setReason('')
      await loadAll()
    } catch {
      setError('送審請求失敗。')
    } finally {
      setSubmitting(false)
    }
  }

  const handleDecision = async (item: RoleChangeItem, decision: 'approve' | 'reject') => {
    const note = (decisionReason[item.changeId] ?? '').trim()
    if (decision === 'reject' && !note) {
      setError('退回時必須填寫原因。')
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
            reason: note || '核准角色變更',
            expectedChangeRevision: item.changeRevision
          })
        }
      )
      const data = (await res.json()) as { status?: string; code?: string }
      if (!res.ok) {
        setError(data.code ?? `審核操作失敗（HTTP ${res.status}）`)
        return
      }
      setNotice(`變更單狀態已更新為：${data.status}`)
      await loadAll()
    } catch {
      setError('審核請求失敗。')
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
    <section className="space-y-4 rounded-xl border border-border/60 bg-background/60 p-4" aria-label="租戶成員與角色（v1alpha2）">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">成員與角色（單一有效租戶綁定）</h3>
          <p className="text-xs text-muted-foreground">
            租戶：{tenantName}（{tenantId}）。每個帳號在此租戶最多一筆角色綁定，所有變更皆須經獨立審核。
          </p>
        </div>
        <button
          type="button"
          className="rounded-md border border-border px-2.5 py-1 text-xs hover:bg-muted disabled:opacity-50"
          onClick={() => void loadAll()}
          disabled={loading}
        >
          {loading ? '載入中…' : '重新整理'}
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
          僅限 Platform Admin 或獲完整委派的 Tenant Admin 查看與管理本租戶成員與角色。
        </div>
      ) : (
        <>
          <div className="overflow-x-auto rounded-lg border border-border/60">
        <table className="w-full min-w-[560px] text-left text-xs">
          <thead className="bg-muted/40 text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-medium">帳號</th>
              <th className="px-3 py-2 font-medium">角色</th>
              <th className="px-3 py-2 font-medium">作用環境</th>
              <th className="px-3 py-2 font-medium">修訂號</th>
              <th className="px-3 py-2 font-medium">狀態</th>
              <th className="px-3 py-2 text-right font-medium">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/50">
            {members.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-3 py-4 text-center text-muted-foreground">
                  {loading ? '載入成員中…' : '目前尚無可顯示的成員綁定。'}
                </td>
              </tr>
            ) : (
              members.map(member => (
                <tr key={member.bindingId}>
                  <td className="px-3 py-2 font-medium">{member.displayName}</td>
                  <td className="px-3 py-2">{member.role}</td>
                  <td className="px-3 py-2">{member.environments.join(', ')}</td>
                  <td className="px-3 py-2">v{member.revision}</td>
                  <td className="px-3 py-2">{member.scopeValid ? member.status : '範圍異常'}</td>
                  <td className="space-x-2 px-3 py-2 text-right">
                    <button
                      type="button"
                      className="rounded border border-border px-2 py-0.5 hover:bg-muted disabled:opacity-40"
                      disabled={member.userId === currentUserId}
                      onClick={() => selectMemberForEdit(member, 'update')}
                    >
                      編輯
                    </button>
                    <button
                      type="button"
                      className="rounded border border-destructive/40 px-2 py-0.5 text-destructive hover:bg-destructive/10 disabled:opacity-40"
                      disabled={member.userId === currentUserId}
                      onClick={() => selectMemberForEdit(member, 'delete')}
                    >
                      移除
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
          提出角色變更申請（{op === 'create' ? '新增成員' : op === 'update' ? '調整角色／環境' : '移除成員'}）
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-xs">
            <span className="text-muted-foreground">目標帳號</span>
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
              <option value="">請選擇既有帳號…</option>
              {candidates.map(c => (
                <option key={c.userId} value={c.userId}>
                  {c.displayName}（候選）
                </option>
              ))}
              {members
                .filter(m => m.userId !== currentUserId)
                .map(m => (
                  <option key={m.userId} value={m.userId}>
                    {m.displayName}（現有：{m.role}）
                  </option>
                ))}
            </select>
          </label>

          {op !== 'delete' && (
            <label className="space-y-1 text-xs">
              <span className="text-muted-foreground">目標角色</span>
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
            <span className="text-muted-foreground">作用環境：</span>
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
            Runtime 範圍：{runtimeIds === null ? '所有符合環境的 Runtime' : runtimeIds.join(', ') || '範圍異常'}
          </div>
        )}

        <label className="block space-y-1 text-xs">
          <span className="text-muted-foreground">變更原因（送審必填）</span>
          <input
            type="text"
            className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs"
            value={reason}
            onChange={e => setReason(e.target.value)}
            placeholder="例如：配合 UAT 專案加入開發者權限"
          />
        </label>

        {preview && (
          <div className="rounded-md border border-border/70 bg-muted/30 px-3 py-2 text-xs">
            <div>
              預覽結果：{preview.ok ? '通過驗證，可送審' : '驗證未通過'}
              {preview.requiresPlatformApproval ? '（涉及 Tenant Admin，需平台管理員獨立審核）' : ''}
            </div>
            <div className="mt-1">Runtime 範圍：{formatRuntimeScope(preview.current)} → {formatRuntimeScope(preview.next)}{preview.diff.runtimesChanged ? '（範圍變更）' : ''}</div>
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
            預覽差異
          </button>
          <button
            type="button"
            className="rounded-md bg-primary px-3 py-1.5 text-xs text-primary-foreground hover:opacity-90 disabled:opacity-50"
            disabled={submitting || !selectedUserId || !reason.trim()}
            onClick={() => void handleSubmitProposal()}
          >
            送出獨立審核
          </button>
        </div>
      </div>

      <div className="space-y-2">
        <h4 className="text-xs font-semibold">角色變更審核紀錄</h4>
        {!historyAvailable ? (
          <p className="text-xs text-muted-foreground">角色變更紀錄尚未載入。</p>
        ) : changes.length === 0 ? (
          <p className="text-xs text-muted-foreground">目前沒有待審或歷史角色變更單。</p>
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
                        placeholder="審核意見（退回必填）"
                        value={decisionReason[item.changeId] ?? ''}
                        onChange={e => setDecisionReason(prev => ({ ...prev, [item.changeId]: e.target.value }))}
                      />
                      <button
                        type="button"
                        className="rounded-md bg-emerald-600 px-2.5 py-1 text-xs text-white hover:bg-emerald-700 disabled:opacity-50"
                        disabled={submitting}
                        onClick={() => void handleDecision(item, 'approve')}
                      >
                        核准並套用
                      </button>
                      <button
                        type="button"
                        className="rounded-md border border-destructive/40 px-2.5 py-1 text-xs text-destructive hover:bg-destructive/10 disabled:opacity-50"
                        disabled={submitting}
                        onClick={() => void handleDecision(item, 'reject')}
                      >
                        退回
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
