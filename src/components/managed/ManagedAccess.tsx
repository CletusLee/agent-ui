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
  platform_admin: 'Manage accounts, teams, registry entries and credential references. Runs require separate permission.',
  team_admin: 'Manage team members and delegation, start and cancel team runs, and manage schedules',
  developer: 'Test, start and cancel your own runs',
  operator: 'Test, start and cancel runs within scope, and manage schedules and queues',
  viewer: 'View redacted summaries within scope'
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
      setError('Could not load accounts and permissions.')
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
          <h1 className="text-2xl font-bold tracking-tight">Accounts & Permissions</h1>
          <p className="mt-1 text-sm text-[#5a6d82]">
            Teams determine visibility. Roles determine actions. Sensitive permissions are denied by default.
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
              Add team
            </button>
          )}
          {session.isPlatformAdmin && session.localAuthManaged && (
            <button
              type="button"
              onClick={() => setAddUserOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#224fc4] px-3.5 py-2 text-sm font-semibold text-white hover:bg-[#1c41a8]"
            >
              <Plus size={15} />
              Add account
            </button>
          )}
        </div>
      </div>

      {!session.localAuthManaged && (
        <div className="rounded-lg bg-[#eff4fa] p-3 text-xs text-[#36495e]">
          Your identity provider manages authentication. Local account creation and password resets are disabled.
        </div>
      )}
      {!directWrites && (
        <p className="rounded-lg bg-[#eff4fa] p-3 text-xs text-[#36495e]">
          Manage teams and roles in Configuration. Request access separately after creating a local account.
        </p>
      )}
      {!session.localAuthzManaged && (
        <div className="rounded-lg bg-[#eff4fa] p-3 text-xs text-[#36495e]">
          Your enterprise authorization provider manages roles. Local bindings are read-only.
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-xl border border-[#ebb7b9] bg-[#fdeceb] p-4 text-sm text-[#8c2228]">
          {error}
        </div>
      )}

      {loading ? (
        <div role="status" className="rounded-xl border border-[#dbe3ea] bg-white p-6 text-sm text-[#5a6d82]">
          Loading accounts…
        </div>
      ) : (
        <section className="divide-y divide-[#eaf0f5] rounded-xl border border-[#dbe3ea] bg-white">
          {users.length === 0 ? (
            <div className="p-5 text-sm text-[#5a6d82]">No accounts in your scope.</div>
          ) : (
            users.map((u) => {
              const isMe = u.id === session.user.id
              const roleSummary = u.bindings.length
                ? [...new Set(u.bindings.map((b) => ROLE_LABELS[b.role]))].join(' / ')
                : 'No role bindings'
              const teamSummary = u.teams.map((t) => t.name).join(', ') || 'No team'
              return (
                <div key={u.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                  <div className="min-w-0">
                    <div className="font-semibold">
                      {u.displayName} <span className="font-mono text-xs text-[#5a6d82]">({u.username})</span>
                      {isMe ? ' · You' : ''}
                    </div>
                    <p className="mt-0.5 text-xs text-[#5a6d82]">
                      {teamSummary} · {roleSummary}
                      {u.bindings.some((b) => b.runtimeId) ? ' · Connection overrides' : ''}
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
                      {u.status === 'active' ? 'Enabled' : 'Disabled'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setEditingUser(u)}
                      className="rounded-md border border-[#c7d3dd] bg-white px-3 py-1.5 text-xs font-medium hover:bg-[#f2f5f9]"
                    >
                      Manage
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
        <p role="status" className="p-4 text-sm">Team and AgentOS permissions require an available tenant.</p>
      ) : <section className="divide-y divide-[#eaf0f5] rounded-xl border border-[#dbe3ea] bg-white">
        <div className="px-5 py-4">
          <h2 className="text-sm font-semibold">Enterprise teams</h2>
          <p className="text-xs text-[#5a6d82]">Enterprise teams determine which AgentOS instances users can see. They are separate from Agno teams.</p>
        </div>
        {teams.length === 0 ? (
          <div className="px-5 py-4 text-xs text-[#5a6d82]">No teams yet.</div>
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
          <h2 className="text-sm font-semibold">Built-in roles</h2>
          <p className="text-xs text-[#5a6d82]">
            By default, all roles lack access to full prompts, private sessions, trace content and service credentials.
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
      await onSaved(`Created team ${name.trim()}`)
    } catch (err) {
      setError(err instanceof ManagedApiError ? `Creation failed (${err.code})` : 'Creation failed')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal title="Add team" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <label className="block space-y-1 text-sm font-semibold">
          <span>Team name</span>
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Engineering"
            className="h-9 w-full rounded-md border border-[#c7d3dd] px-3 text-sm font-normal"
          />
        </label>
        <label className="block space-y-1 text-sm font-semibold">
          <span>Description (optional)</span>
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
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-[#224fc4] px-3.5 py-1.5 text-sm font-semibold text-white"
          >
            Create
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
      await onSaved(`Created account ${username.trim()}`)
    } catch (err) {
      setError(err instanceof ManagedApiError ? `Creation failed (${err.code})` : 'Creation failed')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal title="Add local account" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <label className="block space-y-1 text-sm font-semibold">
          <span>Username</span>
          <input
            type="text"
            required
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="e.g. cletus"
            className="h-9 w-full rounded-md border border-[#c7d3dd] px-3 text-sm font-normal"
          />
        </label>
        <label className="block space-y-1 text-sm font-semibold">
          <span>Display name</span>
          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="e.g. Cletus"
            className="h-9 w-full rounded-md border border-[#c7d3dd] px-3 text-sm font-normal"
          />
        </label>
        <label className="block space-y-1 text-sm font-semibold">
          <span>Initial password (at least 8 characters)</span>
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
            <span>Default role</span>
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
            <span>Owning team</span>
            <select
              value={teamId}
              onChange={(e) => setTeamId(e.target.value)}
              required={role !== 'platform_admin'}
              className="h-9 w-full rounded-md border border-[#c7d3dd] bg-white px-3 text-sm font-normal"
            >
              {role === 'platform_admin' && <option value="">(Platform scope)</option>}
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
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-[#224fc4] px-3.5 py-1.5 text-sm font-semibold text-white"
          >
            Create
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

      await onSaved(`Updated permissions for ${user.displayName}`)
    } catch (err) {
      if (err instanceof ManagedApiError) {
        if (err.status === 401 && err.source === 'platform') {
          onSessionExpired()
          return
        }
        setError(`Save failed (${err.code})`)
      } else {
        setError('Could not save. Try again later.')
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
        await onSaved(nextStatus === 'disabled' ? `Disabled ${user.displayName} and revoked all sessions` : `Enabled ${user.displayName}`)
      } else if (actionConfirm === 'revoke') {
        await cpFetch(`/users/${user.id}/revoke-sessions`, { method: 'POST' })
        await onSaved(`Signed out ${user.displayName} on all devices`)
      } else if (actionConfirm === 'reset_pwd') {
        if (newPassword.length < 8) {
          setError('Use at least 8 characters for the new password.')
          setSubmitting(false)
          return
        }
        await cpFetch(`/users/${user.id}/reset-password`, {
          method: 'POST',
          body: JSON.stringify({ newPassword })
        })
        await onSaved(`Reset the password for ${user.displayName} and revoked previous sessions`)
      }
    } catch (err) {
      setError(err instanceof ManagedApiError ? `Action failed (${err.code})` : 'Action failed')
      setSubmitting(false)
    }
  }

  return (
    <Modal title={`Manage ${user.displayName}`} onClose={onClose}>
      {actionConfirm ? (
        <div className="space-y-4 text-sm">
          <div className="rounded-lg bg-[#fcf4e7] p-3 text-[#7c4a0d]">
            {actionConfirm === 'toggle_status'
              ? user.status === 'active'
                ? `Disable account ${user.username}? All sessions for this user will end immediately.`
                : `Reactivate account ${user.username}?`
              : actionConfirm === 'revoke'
                ? `Sign out ${user.username} on all devices?`
                : `Reset the password for ${user.username}? All existing sessions will end immediately.`}
          </div>
          {actionConfirm === 'reset_pwd' && (
            <label className="block space-y-1 text-sm font-semibold">
              <span>New password (at least 8 characters)</span>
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
              Cancel
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void executeLifecycleAction()}
              className="rounded-md bg-[#b22e35] px-3.5 py-1.5 text-sm font-semibold text-white"
            >
              Confirm
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSave} className="space-y-4">
          <div className="text-xs text-[#5a6d82]">
            Account <strong className="font-mono text-[#172536]">{user.username}</strong> · {user.status === 'active' ? 'Enabled' : 'Disabled'} · rev {user.revision}
          </div>

          {canEditBindings ? (
            <>
              {session.isPlatformAdmin && (
                <label className="block space-y-1 text-sm font-semibold">
                  <span>Owning team</span>
                  <select
                    value={selectedTeamId}
                    onChange={(e) => setSelectedTeamId(e.target.value)}
                    className="h-9 w-full rounded-md border border-[#c7d3dd] bg-white px-3 text-sm font-normal"
                  >
                    <option value="">(No team / platform scope)</option>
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
                  Changing teams immediately clears connection overrides and sensitive permissions from the previous team.
                </div>
              )}

              <label className="block space-y-1 text-sm font-semibold">
                <span>Default role in scope</span>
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
                  <summary className="cursor-pointer text-sm font-semibold">Connection role overrides</summary>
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
                          <option value="">Use default</option>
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
                  <summary className="cursor-pointer text-sm font-semibold">Sensitive permissions by connection</summary>
                  <p className="mt-1 text-xs text-[#5a6d82]">
                    Denied by default. Granted permissions still require upstream data isolation.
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
            <p className="text-sm text-[#5a6d82]">You cannot change this account’s role here.</p>
          )}

          {session.isPlatformAdmin && !isMe && (
            <div className="flex flex-wrap gap-2 border-t border-[#eaf0f5] pt-3">
              <button
                type="button"
                onClick={() => setActionConfirm('toggle_status')}
                className="rounded-md border border-[#c7d3dd] px-3 py-1.5 text-xs font-medium hover:bg-[#f2f5f9]"
              >
                {user.status === 'active' ? 'Disable account' : 'Enable account'}
              </button>
              <button
                type="button"
                onClick={() => setActionConfirm('revoke')}
                className="rounded-md border border-[#c7d3dd] px-3 py-1.5 text-xs font-medium hover:bg-[#f2f5f9]"
              >
                Force sign-out
              </button>
              {session.localAuthManaged && (
                <button
                  type="button"
                  onClick={() => setActionConfirm('reset_pwd')}
                  className="rounded-md border border-[#c7d3dd] px-3 py-1.5 text-xs font-medium hover:bg-[#f2f5f9]"
                >
                  Reset password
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
              Cancel
            </button>
            {canEditBindings && (
              <button
                type="submit"
                disabled={submitting}
                className="rounded-md bg-[#224fc4] px-3.5 py-2 text-sm font-semibold text-white hover:bg-[#1c41a8] disabled:opacity-40"
              >
                {submitting ? 'Saving…' : 'Save'}
              </button>
            )}
          </div>
        </form>
      )}
    </Modal>
  )
}
