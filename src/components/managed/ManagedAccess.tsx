'use client'

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Plus, X } from 'lucide-react'
import {
  cpFetch,
  ManagedApiError,
  ROLE_LABELS,
  SENSITIVE_ACTION_LABELS,
  type ManagedRole,
  type ManagedRuntime,
  type ManagedRuntimeListResponse,
  type ManagedSession,
  type ManagedTeam,
  type ManagedUser
} from './api'

type Props = {
  session: ManagedSession
  onSessionExpired: () => void
}

const ALL_ROLES: ManagedRole[] = ['platform_admin', 'team_admin', 'developer', 'operator', 'viewer']
const DELEGABLE_ROLES: ManagedRole[] = ['developer', 'operator', 'viewer']

const ROLE_DESCRIPTIONS: Record<ManagedRole, string> = {
  platform_admin: '帳號、團隊、Registry 及憑證參照。執行需另授權。',
  team_admin: '團隊成員、委派、執行、取消團隊 Run 及排程',
  developer: '測試、執行、取消本人的 Run',
  operator: '測試、執行、取消範圍內 Run、排程與 Queue',
  viewer: '僅可讀取授權範圍內的去敏摘要'
}

export default function ManagedAccess({ session, onSessionExpired }: Props) {
  const noTenant = Boolean(session.multiTenantEnabled && !session.tenants?.length)
  const directWrites = (session.configMode ?? 'legacy') === 'legacy'
  const [users, setUsers] = useState<ManagedUser[]>([])
  const [teams, setTeams] = useState<ManagedTeam[]>([])
  const [runtimes, setRuntimes] = useState<ManagedRuntime[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)

  const [addUserOpen, setAddUserOpen] = useState(false)
  const [addTeamOpen, setAddTeamOpen] = useState(false)
  const [editingUser, setEditingUser] = useState<ManagedUser | null>(null)

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3500)
  }, [])

  const loadAll = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [uRes, tRes, rRes] = await Promise.all([
        cpFetch<{ items: ManagedUser[] }>('/users'),
        noTenant ? { items: [] } : cpFetch<{ items: ManagedTeam[] }>('/teams'),
        noTenant ? { items: [] } : cpFetch<ManagedRuntimeListResponse>('/runtimes')
      ])
      setUsers(uRes.items)
      setTeams(tRes.items)
      setRuntimes(rRes.items)
    } catch (err) {
      if (err instanceof ManagedApiError && err.status === 401 && err.source === 'platform') {
        onSessionExpired()
        return
      }
      setError('無法載入帳號與權限資料。')
    } finally {
      setLoading(false)
    }
  }, [onSessionExpired, noTenant])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">帳號與權限</h1>
          <p className="mt-1 text-sm text-[#5a6d82]">
            團隊決定可見範圍，角色決定可執行的操作，敏感權限預設全拒。
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {session.isPlatformAdmin && !noTenant && directWrites && (
            <button
              type="button"
              onClick={() => setAddTeamOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#c7d3dd] bg-white px-3 py-2 text-sm font-medium hover:bg-[#f2f5f9]"
            >
              <Plus size={14} />
              新增團隊
            </button>
          )}
          {session.isPlatformAdmin && session.localAuthManaged && (
            <button
              type="button"
              onClick={() => setAddUserOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#224fc4] px-3.5 py-2 text-sm font-semibold text-white hover:bg-[#1c41a8]"
            >
              <Plus size={15} />
              新增帳號
            </button>
          )}
        </div>
      </div>

      {!session.localAuthManaged && (
        <div className="rounded-lg bg-[#eff4fa] p-3 text-xs text-[#36495e]">
          認證由企業身分提供者接管，本機帳號建立與密碼重設為唯讀停用。
        </div>
      )}
      {!directWrites && (
        <p className="rounded-lg bg-[#eff4fa] p-3 text-xs text-[#36495e]">
          團隊與角色由「設定管理」控管。建立本機帳號後，請另行申請授權。
        </p>
      )}
      {!session.localAuthzManaged && (
        <div className="rounded-lg bg-[#eff4fa] p-3 text-xs text-[#36495e]">
          授權由企業授權模組管理，本機角色綁定為唯讀。
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-xl border border-[#ebb7b9] bg-[#fdeceb] p-4 text-sm text-[#8c2228]">
          {error}
        </div>
      )}

      {loading ? (
        <div role="status" className="rounded-xl border border-[#dbe3ea] bg-white p-6 text-sm text-[#5a6d82]">
          載入帳號清單中…
        </div>
      ) : (
        <section className="divide-y divide-[#eaf0f5] rounded-xl border border-[#dbe3ea] bg-white">
          {users.length === 0 ? (
            <div className="p-5 text-sm text-[#5a6d82]">目前授權範圍內尚無帳號。</div>
          ) : (
            users.map((u) => {
              const isMe = u.id === session.user.id
              const roleSummary = u.bindings.length
                ? [...new Set(u.bindings.map((b) => ROLE_LABELS[b.role]))].join(' / ')
                : '尚無角色綁定'
              const teamSummary = u.teams.map((t) => t.name).join(', ') || '未歸屬團隊'
              return (
                <div key={u.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                  <div className="min-w-0">
                    <div className="font-semibold">
                      {u.displayName} <span className="font-mono text-xs text-[#5a6d82]">({u.username})</span>
                      {isMe ? ' · 我' : ''}
                    </div>
                    <p className="mt-0.5 text-xs text-[#5a6d82]">
                      {teamSummary} · {roleSummary}
                      {u.bindings.some((b) => b.runtimeId) ? ' · 含指定連線覆寫' : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded-md px-2.5 py-1 text-xs font-semibold ${
                        u.status === 'active'
                          ? 'bg-[#e8f5f3] text-[#0f766e]'
                          : 'bg-[#ecf1f5] text-[#5a6d82]'
                      }`}
                    >
                      {u.status === 'active' ? '啟用' : '停用'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setEditingUser(u)}
                      className="rounded-md border border-[#c7d3dd] bg-white px-3 py-1.5 text-xs font-medium hover:bg-[#f2f5f9]"
                    >
                      管理
                    </button>
                  </div>
                </div>
              )
            })
          )}
        </section>
      )}

      {/* Teams Summary */}
      {noTenant ? (
        <p role="status" className="p-4 text-sm">目前沒有可用的租戶，暫時無法管理團隊與 AgentOS 授權。</p>
      ) : <section className="divide-y divide-[#eaf0f5] rounded-xl border border-[#dbe3ea] bg-white">
        <div className="px-5 py-4">
          <h2 className="text-sm font-semibold">企業團隊</h2>
          <p className="text-xs text-[#5a6d82]">與 Agno Team 分開管理，決定人員可見的 AgentOS 範圍。</p>
        </div>
        {teams.length === 0 ? (
          <div className="px-5 py-4 text-xs text-[#5a6d82]">尚無團隊。</div>
        ) : (
          teams.map((t) => (
            <div key={t.id} className="flex items-center justify-between px-5 py-3 text-sm">
              <div>
                <span className="font-semibold">{t.name}</span>{' '}
                <span className="font-mono text-xs text-[#5a6d82]">({t.slug})</span>
              </div>
              <span className="text-xs text-[#5a6d82]">{t.description || '—'}</span>
            </div>
          ))
        )}
      </section>}

      {/* Fixed 5-role reference */}
      <section className="divide-y divide-[#eaf0f5] rounded-xl border border-[#dbe3ea] bg-white">
        <div className="px-5 py-4">
          <h2 className="text-sm font-semibold">固定角色</h2>
          <p className="text-xs text-[#5a6d82]">
            所有角色預設無權讀取完整 Prompt、私人 Session、Trace 內容及服務憑證。
          </p>
        </div>
        {ALL_ROLES.map((role) => (
          <div key={role} className="px-5 py-3 text-sm">
            <div className="font-semibold">{ROLE_LABELS[role]}</div>
            <p className="text-xs text-[#5a6d82]">{ROLE_DESCRIPTIONS[role]}</p>
          </div>
        ))}
      </section>

      {addTeamOpen && (
        <AddTeamModal
          onClose={() => setAddTeamOpen(false)}
          onSaved={async (msg) => {
            setAddTeamOpen(false)
            showToast(msg)
            await loadAll()
          }}
        />
      )}

      {addUserOpen && (
        <AddUserModal
          directWrites={directWrites}
          teams={teams}
          onClose={() => setAddUserOpen(false)}
          onSaved={async (msg) => {
            setAddUserOpen(false)
            showToast(msg)
            await loadAll()
          }}
        />
      )}

      {editingUser && (
        <EditUserModal
          user={editingUser}
          session={session}
          teams={teams}
          runtimes={runtimes}
          onClose={() => setEditingUser(null)}
          onSaved={async (msg) => {
            setEditingUser(null)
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
      <div className="max-h-[88vh] w-full max-w-lg overflow-y-auto rounded-xl border border-[#dbe3ea] bg-white shadow-xl">
        <div className="sticky top-0 flex items-center justify-between border-b border-[#eaf0f5] bg-white px-5 py-3.5">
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

function AddTeamModal({
  onClose,
  onSaved
}: {
  onClose: () => void
  onSaved: (msg: string) => Promise<void>
}) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setSubmitting(true)
    try {
      await cpFetch('/teams', {
        method: 'POST',
        body: JSON.stringify({ name: name.trim(), description: description.trim() })
      })
      await onSaved(`已建立團隊 ${name.trim()}`)
    } catch (err) {
      setError(err instanceof ManagedApiError ? `建立失敗（${err.code}）` : '建立失敗')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal title="新增團隊" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <label className="block space-y-1 text-sm font-semibold">
          <span>團隊名稱</span>
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如 Engineering"
            className="h-9 w-full rounded-md border border-[#c7d3dd] px-3 text-sm font-normal"
          />
        </label>
        <label className="block space-y-1 text-sm font-semibold">
          <span>說明（選填）</span>
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="h-9 w-full rounded-md border border-[#c7d3dd] px-3 text-sm font-normal"
          />
        </label>
        {error && <div role="alert" className="text-xs text-[#b22e35]">{error}</div>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-md border border-[#c7d3dd] px-3 py-1.5 text-sm">
            取消
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-[#224fc4] px-3.5 py-1.5 text-sm font-semibold text-white"
          >
            建立
          </button>
        </div>
      </form>
    </Modal>
  )
}

function AddUserModal({
  directWrites,
  teams,
  onClose,
  onSaved
}: {
  directWrites: boolean
  teams: ManagedTeam[]
  onClose: () => void
  onSaved: (msg: string) => Promise<void>
}) {
  const [username, setUsername] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [password, setPassword] = useState('')
  const [teamId, setTeamId] = useState(teams[0]?.id ?? '')
  const [role, setRole] = useState<ManagedRole>('viewer')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setSubmitting(true)
    try {
      await cpFetch('/users', {
        method: 'POST',
        body: JSON.stringify({
          username: username.trim(),
          displayName: displayName.trim() || username.trim(),
          password,
          ...(directWrites ? { teamId: role === 'platform_admin' ? teamId || null : teamId, role } : {})
        })
      })
      await onSaved(`已建立帳號 ${username.trim()}`)
    } catch (err) {
      setError(err instanceof ManagedApiError ? `建立失敗（${err.code}）` : '建立失敗')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal title="新增本機帳號" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <label className="block space-y-1 text-sm font-semibold">
          <span>帳號名稱</span>
          <input
            type="text"
            required
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="例如 cletus"
            className="h-9 w-full rounded-md border border-[#c7d3dd] px-3 text-sm font-normal"
          />
        </label>
        <label className="block space-y-1 text-sm font-semibold">
          <span>顯示名稱</span>
          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="例如 Cletus"
            className="h-9 w-full rounded-md border border-[#c7d3dd] px-3 text-sm font-normal"
          />
        </label>
        <label className="block space-y-1 text-sm font-semibold">
          <span>初始密碼（至少 8 碼）</span>
          <input
            type="password"
            required
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="h-9 w-full rounded-md border border-[#c7d3dd] px-3 text-sm font-normal"
          />
        </label>
        {directWrites && <div className="grid grid-cols-2 gap-3">
          <label className="block space-y-1 text-sm font-semibold">
            <span>預設角色</span>
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as ManagedRole)}
              className="h-9 w-full rounded-md border border-[#c7d3dd] bg-white px-3 text-sm font-normal"
            >
              {ALL_ROLES.map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABELS[r]}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1 text-sm font-semibold">
            <span>所屬團隊</span>
            <select
              value={teamId}
              onChange={(e) => setTeamId(e.target.value)}
              required={role !== 'platform_admin'}
              className="h-9 w-full rounded-md border border-[#c7d3dd] bg-white px-3 text-sm font-normal"
            >
              {role === 'platform_admin' && <option value="">（平台範圍）</option>}
              {teams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
        </div>}
        {error && <div role="alert" className="text-xs text-[#b22e35]">{error}</div>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-md border border-[#c7d3dd] px-3 py-1.5 text-sm">
            取消
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-[#224fc4] px-3.5 py-1.5 text-sm font-semibold text-white"
          >
            建立
          </button>
        </div>
      </form>
    </Modal>
  )
}

function EditUserModal({
  user,
  session,
  teams,
  runtimes,
  onClose,
  onSaved,
  onSessionExpired
}: {
  user: ManagedUser
  session: ManagedSession
  teams: ManagedTeam[]
  runtimes: ManagedRuntime[]
  onClose: () => void
  onSaved: (msg: string) => Promise<void>
  onSessionExpired: () => void
}) {
  const isMe = user.id === session.user.id
  const canEditBindings = (session.configMode ?? 'legacy') === 'legacy' &&
    session.localAuthzManaged && (session.isPlatformAdmin || !isMe)
  const initialTeamId = user.teams[0]?.id ?? ''
  const [selectedTeamId, setSelectedTeamId] = useState(initialTeamId)

  const defaultBinding = user.bindings.find((b) => b.runtimeId === null && b.environment === null)
  const [defaultRole, setDefaultRole] = useState<ManagedRole>(defaultBinding?.role ?? 'viewer')

  const [runtimeOverrides, setRuntimeOverrides] = useState<Record<string, ManagedRole | ''>>(() => {
    const map: Record<string, ManagedRole | ''> = {}
    for (const b of user.bindings) {
      if (b.runtimeId) map[b.runtimeId] = b.role
    }
    return map
  })

  const [sensitiveMap, setSensitiveMap] = useState<Record<string, string[]>>(() => {
    const map: Record<string, string[]> = {}
    for (const b of user.bindings) {
      if (b.runtimeId && b.sensitiveActions.length) {
        map[b.runtimeId] = [...b.sensitiveActions]
      }
    }
    return map
  })

  const [actionConfirm, setActionConfirm] = useState<'toggle_status' | 'revoke' | 'reset_pwd' | null>(null)
  const [newPassword, setNewPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const teamChanged = selectedTeamId !== initialTeamId
  const teamRuntimes = runtimes.filter((r) => r.teamId === selectedTeamId)
  const roleChoices = session.isPlatformAdmin ? ALL_ROLES : DELEGABLE_ROLES

  function toggleSensitive(runtimeId: string, actionKey: string) {
    setSensitiveMap((prev) => {
      const list = new Set(prev[runtimeId] ?? [])
      if (list.has(actionKey)) list.delete(actionKey)
      else list.add(actionKey)
      return { ...prev, [runtimeId]: [...list] }
    })
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault()
    if (!canEditBindings || submitting) return
    setError(null)
    setSubmitting(true)
    try {
      // 1. Update team membership if Platform Admin changed team
      if (session.isPlatformAdmin && teamChanged) {
        await cpFetch(`/users/${user.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            teamIds: selectedTeamId ? [selectedTeamId] : [],
            expectedRevision: user.revision
          })
        })
      }

      // 2. Build bindings payload
      const bindingsPayload: {
        teamId: string | null
        environment: null
        runtimeId: string | null
        role: ManagedRole
        sensitiveActions: string[]
      }[] = []

      if (defaultRole === 'platform_admin' && session.isPlatformAdmin) {
        bindingsPayload.push({
          teamId: null,
          environment: null,
          runtimeId: null,
          role: 'platform_admin',
          sensitiveActions: []
        })
      } else if (selectedTeamId) {
        bindingsPayload.push({
          teamId: selectedTeamId,
          environment: null,
          runtimeId: null,
          role: defaultRole,
          sensitiveActions: []
        })
      }

      if (!teamChanged && selectedTeamId) {
        for (const rt of teamRuntimes) {
          const ov = runtimeOverrides[rt.id]
          const sens = session.isPlatformAdmin ? (sensitiveMap[rt.id] ?? []) : []
          if (ov || sens.length > 0) {
            bindingsPayload.push({
              teamId: selectedTeamId,
              environment: null,
              runtimeId: rt.id,
              role: ov || defaultRole,
              sensitiveActions: sens
            })
          }
        }
      }

      if (session.isPlatformAdmin) {
        await cpFetch('/role-bindings', {
          method: 'PUT',
          body: JSON.stringify({
            subjectType: 'user',
            subjectId: user.id,
            bindings: bindingsPayload
          })
        })
      } else if (selectedTeamId) {
        await cpFetch(`/teams/${selectedTeamId}/role-bindings`, {
          method: 'PUT',
          body: JSON.stringify({
            subjectType: 'user',
            subjectId: user.id,
            bindings: bindingsPayload.map((b) => ({
              environment: b.environment,
              runtimeId: b.runtimeId,
              role: b.role,
              sensitiveActions: []
            }))
          })
        })
      }

      await onSaved(`已更新 ${user.displayName} 的權限設定`)
    } catch (err) {
      if (err instanceof ManagedApiError) {
        if (err.status === 401 && err.source === 'platform') {
          onSessionExpired()
          return
        }
        setError(`儲存失敗（${err.code}）`)
      } else {
        setError('儲存失敗，請稍後重試。')
      }
    } finally {
      setSubmitting(false)
    }
  }

  async function executeLifecycleAction() {
    if (!actionConfirm) return
    setError(null)
    setSubmitting(true)
    try {
      if (actionConfirm === 'toggle_status') {
        const nextStatus = user.status === 'active' ? 'disabled' : 'active'
        await cpFetch(`/users/${user.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: nextStatus, expectedRevision: user.revision })
        })
        await onSaved(nextStatus === 'disabled' ? `已停用 ${user.displayName} 並撤銷所有工作階段` : `已啟用 ${user.displayName}`)
      } else if (actionConfirm === 'revoke') {
        await cpFetch(`/users/${user.id}/revoke-sessions`, { method: 'POST' })
        await onSaved(`已強制登出 ${user.displayName} 的所有工作階段`)
      } else if (actionConfirm === 'reset_pwd') {
        if (newPassword.length < 8) {
          setError('新密碼至少需要 8 碼。')
          setSubmitting(false)
          return
        }
        await cpFetch(`/users/${user.id}/reset-password`, {
          method: 'POST',
          body: JSON.stringify({ newPassword })
        })
        await onSaved(`已重設 ${user.displayName} 的密碼並撤銷舊工作階段`)
      }
    } catch (err) {
      setError(err instanceof ManagedApiError ? `操作失敗（${err.code}）` : '操作失敗')
      setSubmitting(false)
    }
  }

  return (
    <Modal title={`管理 ${user.displayName}`} onClose={onClose}>
      {actionConfirm ? (
        <div className="space-y-4 text-sm">
          <div className="rounded-lg bg-[#fcf4e7] p-3 text-[#7c4a0d]">
            {actionConfirm === 'toggle_status'
              ? user.status === 'active'
                ? `確定要停用帳號 ${user.username}？這將立即撤銷該使用者的所有工作階段。`
                : `確定要重新啟用帳號 ${user.username}？`
              : actionConfirm === 'revoke'
                ? `確定要強制登出 ${user.username} 的所有工作階段？`
                : `確定要重設 ${user.username} 的密碼？重設後所有既有工作階段將立即失效。`}
          </div>
          {actionConfirm === 'reset_pwd' && (
            <label className="block space-y-1 text-sm font-semibold">
              <span>新密碼（至少 8 碼）</span>
              <input
                type="password"
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="h-9 w-full rounded-md border border-[#c7d3dd] px-3 text-sm font-normal"
              />
            </label>
          )}
          {error && <div role="alert" className="text-xs text-[#b22e35]">{error}</div>}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setActionConfirm(null)
                setError(null)
              }}
              className="rounded-md border border-[#c7d3dd] px-3 py-1.5 text-sm"
            >
              取消
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void executeLifecycleAction()}
              className="rounded-md bg-[#b22e35] px-3.5 py-1.5 text-sm font-semibold text-white"
            >
              確認執行
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSave} className="space-y-4">
          <div className="text-xs text-[#5a6d82]">
            帳號：<strong className="font-mono text-[#172536]">{user.username}</strong> · 狀態：
            {user.status === 'active' ? '啟用' : '停用'} · rev {user.revision}
          </div>

          {canEditBindings ? (
            <>
              {session.isPlatformAdmin && (
                <label className="block space-y-1 text-sm font-semibold">
                  <span>所屬團隊</span>
                  <select
                    value={selectedTeamId}
                    onChange={(e) => setSelectedTeamId(e.target.value)}
                    className="h-9 w-full rounded-md border border-[#c7d3dd] bg-white px-3 text-sm font-normal"
                  >
                    <option value="">（無團隊 / 平台範圍）</option>
                    {teams.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {teamChanged && (
                <div className="rounded-lg bg-[#fcf4e7] p-3 text-xs text-[#7c4a0d]">
                  變更團隊後，原團隊的指定連線覆寫與敏感權限將立即清除，不會帶入新團隊。
                </div>
              )}

              <label className="block space-y-1 text-sm font-semibold">
                <span>範圍內預設角色</span>
                <select
                  value={defaultRole}
                  onChange={(e) => setDefaultRole(e.target.value as ManagedRole)}
                  className="h-9 w-full rounded-md border border-[#c7d3dd] bg-white px-3 text-sm font-normal"
                >
                  {roleChoices.map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABELS[r]}
                    </option>
                  ))}
                </select>
              </label>

              {!teamChanged && teamRuntimes.length > 0 && (
                <details className="rounded-lg border border-[#dbe3ea] p-3">
                  <summary className="cursor-pointer text-sm font-semibold">指定連線角色覆寫</summary>
                  <div className="mt-3 space-y-3">
                    {teamRuntimes.map((rt) => (
                      <label key={rt.id} className="block space-y-1 text-xs font-semibold">
                        <span>
                          {rt.name} ({rt.environment})
                        </span>
                        <select
                          value={runtimeOverrides[rt.id] ?? ''}
                          onChange={(e) =>
                            setRuntimeOverrides((prev) => ({
                              ...prev,
                              [rt.id]: e.target.value as ManagedRole | ''
                            }))
                          }
                          className="h-8 w-full rounded-md border border-[#c7d3dd] bg-white px-2.5 text-xs font-normal"
                        >
                          <option value="">沿用預設</option>
                          {DELEGABLE_ROLES.map((r) => (
                            <option key={r} value={r}>
                              {ROLE_LABELS[r]}
                            </option>
                          ))}
                        </select>
                      </label>
                    ))}
                  </div>
                </details>
              )}

              {!teamChanged && session.isPlatformAdmin && teamRuntimes.length > 0 && (
                <details className="rounded-lg border border-[#dbe3ea] p-3">
                  <summary className="cursor-pointer text-sm font-semibold">敏感權限 · 依連線另授</summary>
                  <p className="mt-1 text-xs text-[#5a6d82]">
                    預設全拒。即使獲授，仍須上游支援資料隔離。
                  </p>
                  <div className="mt-3 space-y-3">
                    {teamRuntimes.map((rt) => (
                      <details key={rt.id} className="border-t border-[#eaf0f5] pt-2">
                        <summary className="cursor-pointer text-xs font-semibold">
                          {rt.name} ({rt.environment})
                        </summary>
                        <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                          {SENSITIVE_ACTION_LABELS.map((sa) => (
                            <label key={sa.key} className="flex items-center gap-2 text-xs font-normal">
                              <input
                                type="checkbox"
                                checked={(sensitiveMap[rt.id] ?? []).includes(sa.key)}
                                onChange={() => toggleSensitive(rt.id, sa.key)}
                              />
                              <span>{sa.label}</span>
                            </label>
                          ))}
                        </div>
                      </details>
                    ))}
                  </div>
                </details>
              )}
            </>
          ) : (
            <p className="text-sm text-[#5a6d82]">此身分的角色無法在此變更。</p>
          )}

          {session.isPlatformAdmin && !isMe && (
            <div className="flex flex-wrap gap-2 border-t border-[#eaf0f5] pt-3">
              <button
                type="button"
                onClick={() => setActionConfirm('toggle_status')}
                className="rounded-md border border-[#c7d3dd] px-3 py-1.5 text-xs font-medium hover:bg-[#f2f5f9]"
              >
                {user.status === 'active' ? '停用帳號' : '啟用帳號'}
              </button>
              <button
                type="button"
                onClick={() => setActionConfirm('revoke')}
                className="rounded-md border border-[#c7d3dd] px-3 py-1.5 text-xs font-medium hover:bg-[#f2f5f9]"
              >
                強制登出
              </button>
              {session.localAuthManaged && (
                <button
                  type="button"
                  onClick={() => setActionConfirm('reset_pwd')}
                  className="rounded-md border border-[#c7d3dd] px-3 py-1.5 text-xs font-medium hover:bg-[#f2f5f9]"
                >
                  重設密碼
                </button>
              )}
            </div>
          )}

          {error && <div role="alert" className="text-xs text-[#b22e35]">{error}</div>}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-[#c7d3dd] px-3.5 py-2 text-sm font-medium"
            >
              取消
            </button>
            {canEditBindings && (
              <button
                type="submit"
                disabled={submitting}
                className="rounded-md bg-[#224fc4] px-3.5 py-2 text-sm font-semibold text-white hover:bg-[#1c41a8] disabled:opacity-40"
              >
                {submitting ? '儲存中…' : '儲存'}
              </button>
            )}
          </div>
        </form>
      )}
    </Modal>
  )
}
