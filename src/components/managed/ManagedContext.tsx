'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode
} from 'react'
import { KeyRound, LogOut, X } from 'lucide-react'
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger
} from '@/components/ui/dialog'
import { CheckRunner, withChecks } from '@/control/checks'
import {
  clearManagedFleetPrefs,
  loadFleetPrefs,
  recordRecentId,
  saveFleetPrefs
} from '@/control/fleetPrefs'
import type { Capability, EvidenceMap } from '@/control/capabilities'
import type { Connection } from '@/control/connections'
import { commitConnections, useStore } from '@/store'
import {
  broadcastAuthTermination,
  cpFetch,
  ManagedApiError,
  setActiveTenantId,
  setCsrfToken,
  subscribeAuthTermination,
  type LoginConfig,
  type ManagedRuntime,
  type ManagedRuntimeListResponse,
  type ManagedSession,
  type TenantOption
} from './api'
import ManagedLogin from './ManagedLogin'

type ManagedContextValue = {
  mode: 'direct' | 'managed'
  session: ManagedSession | null
  activeTenantId: string | null
  activeTenant: TenantOption | null
  selectTenant: (tenantId: string) => void
  runtimes: ManagedRuntime[]
  activeRuntimeId: string | null
  selectRuntime: (rt: ManagedRuntime | null) => void
  refreshRuntimes: () => Promise<void>
  logout: () => Promise<void>
  onSessionExpired: () => void
  openChangePassword: () => void
}

const ManagedContext = createContext<ManagedContextValue>({
  mode: 'direct',
  session: null,
  activeTenantId: null,
  activeTenant: null,
  selectTenant: () => {},
  runtimes: [],
  activeRuntimeId: null,
  selectRuntime: () => {},
  refreshRuntimes: async () => {},
  logout: async () => {},
  onSessionExpired: () => {},
  openChangePassword: () => {}
})

export const useManaged = () => useContext(ManagedContext)

function buildManagedRbacEvidence(rt: ManagedRuntime): EvidenceMap {
  const allowed = new Set(rt.allowedActions)
  const now = Date.now()
  const out: EvidenceMap = {}
  const restrict = (keys: Capability[], reason: string) => {
    for (const key of keys) {
      out[key] = {
        status: 'restricted',
        source: 'Managed RBAC',
        reason,
        time: now
      }
    }
  }
  const hasSessionRead =
    allowed.has('session.read.own') ||
    allowed.has('session.read.team') ||
    allowed.has('session.read.all')
  if (!hasSessionRead) {
    restrict(
      ['sessions', 'history', 'previews', 'runDetail', 'compactions'],
      'Permission denied. Reading sessions requires session.read. Request access under Control Plane → Accounts & Permissions.'
    )
  }
  if (!allowed.has('trace.read')) {
    restrict(
      ['traces', 'traceStats', 'traceDetail'],
      'Permission denied. Reading traces requires trace.read.'
    )
  }
  if (!allowed.has('knowledge.read')) {
    restrict(
      ['knowledge', 'knowledgeContent', 'knowledgeSearch'],
      'Permission denied. Reading knowledge requires knowledge.read.'
    )
  }
  if (!allowed.has('memory.read')) {
    restrict(
      ['memories', 'learnings'],
      'Permission denied. Reading memory requires memory.read.'
    )
  }
  if (!allowed.has('runtime.run')) {
    restrict(
      ['agentRun', 'teamRun', 'workflowRun'],
      'Roles such as Platform Admin and Viewer cannot start runs by default. Request the Developer or Operator role.'
    )
  }
  return out
}

function projectManagedConnections(runtimes: ManagedRuntime[]): Connection[] {
  const origin = typeof window !== 'undefined' ? window.location.origin : ''
  const existing = useStore.getState().connections
  return runtimes
    .filter((rt) => rt.enabled)
    .map((rt) => {
      const baseUrl = `${origin}/api/control-plane/v1/runtimes/${rt.id}/agentos`
      const prev = existing.find((c) => c.id === rt.id && c.baseUrl === baseUrl)
      return {
        id: rt.id,
        name: rt.name,
        environment: rt.environment,
        baseUrl,
        anonymous: true,
        managed: true,
        tenantId: rt.tenantId ?? undefined,
        token: '',
        revision: rt.revision,
        checks: prev && prev.revision === rt.revision ? prev.checks : {}
      }
    })
}

export function ManagedProvider({
  mode,
  children
}: {
  mode: 'direct' | 'managed'
  children: ReactNode
}) {
  const [status, setStatus] = useState<'loading' | 'unauthenticated' | 'unavailable' | 'authenticated'>(
    mode === 'direct' ? 'authenticated' : 'loading'
  )
  const [loginConfig, setLoginConfig] = useState<LoginConfig | null>(null)
  const [session, setSession] = useState<ManagedSession | null>(null)
  const [activeTenantId, setActiveTenantIdState] = useState<string | null>(null)
  const [runtimes, setRuntimes] = useState<ManagedRuntime[]>([])
  const [activeRuntimeId, setActiveRuntimeId] = useState<string | null>(null)
  const [pwdOpen, setPwdOpen] = useState(false)
  const [runtimeError, setRuntimeError] = useState(false)
  const runnerRef = useRef<CheckRunner | null>(null)
  const tenantGenRef = useRef(0)
  const sessionRef = useRef<ManagedSession | null>(null)
  sessionRef.current = session

  const clearProtectedState = useCallback(() => {
    tenantGenRef.current += 1
    runnerRef.current?.dispose()
    clearManagedFleetPrefs(sessionRef.current?.user?.id)
    setActiveTenantId(null)
    sessionRef.current = null
    setSession(null)
    setActiveTenantIdState(null)
    setRuntimes([])
    setActiveRuntimeId(null)
    setPwdOpen(false)
    // The URL can contain another user's session, run and component IDs.
    history.replaceState({}, '', location.pathname)
    commitConnections([], null, null, true)
    useStore.setState({ hydrated: true })
    setStatus('unauthenticated')
  }, [])

  const activateRuntimeInStore = useCallback(async (rt: ManagedRuntime | null, all: ManagedRuntime[]) => {
    runnerRef.current?.dispose()
    const projected = projectManagedConnections(all)
    if (!rt || !rt.enabled) {
      setActiveRuntimeId(rt?.id ?? null)
      commitConnections(projected, null, rt?.id ?? projected[0]?.id ?? null, true)
      useStore.setState({ hydrated: true })
      return
    }
    setActiveRuntimeId(rt.id)
    const target = projected.find((c) => c.id === rt.id)
    if (!target) {
      commitConnections(projected, null, null, true)
      useStore.setState({ hydrated: true })
      return
    }

    // If already checked and readable for this revision, activate immediately.
    if (target.checks.config?.ok) {
      commitConnections(projected, target.id, target.id, true)
      useStore.setState((s) => ({
        hydrated: true,
        evidence: { ...s.evidence, ...buildManagedRbacEvidence(rt) }
      }))
      return
    }

    commitConnections(projected, target.id, target.id, true)
    useStore.setState({ hydrated: true })

    // Run live /health, /info, /config through the Managed RBAC proxy so all 9 Factory workspaces work immediately!
    const runner = new CheckRunner()
    runnerRef.current = runner
    const checks = await runner.run(target, () => {})
    if (runnerRef.current !== runner) return
    const tested = withChecks(target, checks)
    const currentRows = useStore.getState().connections
    const updatedRows = currentRows.map((c) => (c.id === target.id ? tested : c))
    commitConnections(updatedRows, target.id, target.id, true)
    useStore.setState((s) => ({
      evidence: { ...s.evidence, ...buildManagedRbacEvidence(rt) }
    }))
  }, [])

  const refreshRuntimes = useCallback(async () => {
    if (mode !== 'managed') return
    const gen = tenantGenRef.current
    setRuntimeError(false)
    try {
      const res = await cpFetch<ManagedRuntimeListResponse>('/runtimes?page=1&pageSize=100')
      if (tenantGenRef.current !== gen) return
      setRuntimes(res.items)
      const currentId = useStore.getState().activeId
      const pick =
        res.items.find((r) => r.id === currentId && r.enabled) ??
        res.items.find((r) => r.enabled && r.health === 'available') ??
        res.items.find((r) => r.enabled) ??
        res.items[0] ??
        null
      await activateRuntimeInStore(pick, res.items)
    } catch (err) {
      if (tenantGenRef.current !== gen) return
      if (err instanceof ManagedApiError && err.status === 401 && err.source === 'platform') {
        broadcastAuthTermination()
        clearProtectedState()
        return
      }
      setRuntimes([])
      await activateRuntimeInStore(null, [])
      setRuntimeError(true)
    }
  }, [mode, activateRuntimeInStore, clearProtectedState])

  const loadSession = useCallback(async () => {
    if (mode !== 'managed') return
    try {
      const me = await cpFetch<ManagedSession>('/auth/me')
      setSession(me)
      if (me.multiTenantEnabled && me.tenants && me.tenants.length > 0) {
        const firstTenant = me.tenants[0].id
        setActiveTenantId(firstTenant)
        setActiveTenantIdState(firstTenant)
      } else {
        setActiveTenantId(null)
        setActiveTenantIdState(null)
      }
      setStatus('authenticated')
      if (me.multiTenantEnabled && !me.tenants?.length) {
        tenantGenRef.current += 1
        setRuntimeError(false)
        setRuntimes([])
        await activateRuntimeInStore(null, [])
        return
      }
      await refreshRuntimes()
    } catch (err) {
      if (err instanceof ManagedApiError) {
        if (err.status === 401) {
          setLoginConfig(err.loginConfig ?? null)
          clearProtectedState()
          return
        }
        if (err.status === 503) {
          setSession(null)
          setStatus('unavailable')
          return
        }
      }
      setStatus('unavailable')
    }
  }, [mode, refreshRuntimes, clearProtectedState, activateRuntimeInStore])

  useEffect(() => {
    if (mode !== 'managed') return
    void loadSession()
  }, [mode, loadSession])

  useEffect(() => {
    if (mode !== 'managed') return
    return subscribeAuthTermination(() => {
      clearProtectedState()
    })
  }, [mode, clearProtectedState])

  const onSessionExpired = useCallback(() => {
    broadcastAuthTermination()
    clearProtectedState()
  }, [clearProtectedState])

  const logout = useCallback(async () => {
    try {
      await cpFetch('/auth/logout', { method: 'POST' })
    } catch {
      // ignore
    }
    broadcastAuthTermination()
    clearProtectedState()
  }, [clearProtectedState])

  const selectRuntime = useCallback(
    (rt: ManagedRuntime | null) => {
      if (rt && sessionRef.current?.user?.id) {
        const scope = `managed:${sessionRef.current.user.id}` as const
        const prefs = loadFleetPrefs(scope)
        saveFleetPrefs(scope, { ...prefs, recentIds: recordRecentId(prefs.recentIds, rt.id) })
      }
      void activateRuntimeInStore(rt, runtimes)
    },
    [activateRuntimeInStore, runtimes]
  )

  const selectTenant = useCallback(
    (nextTenantId: string) => {
      if (!nextTenantId || nextTenantId === activeTenantId) return
      // HYB-01: Stop in-flight probes, discard stale responses, clear runtime selection & drafts, never cancel remote runs
      tenantGenRef.current += 1
      runnerRef.current?.dispose()
      setActiveTenantId(nextTenantId)
      setActiveTenantIdState(nextTenantId)
      setRuntimes([])
      setActiveRuntimeId(null)
      commitConnections([], null, null, true)
      void refreshRuntimes()
    },
    [activeTenantId, refreshRuntimes]
  )

  const activeTenant = session?.tenants?.find((t) => t.id === activeTenantId) ?? null

  if (mode === 'direct') {
    return (
      <ManagedContext.Provider
        value={{
          mode: 'direct',
          session: null,
          activeTenantId: null,
          activeTenant: null,
          selectTenant: () => {},
          runtimes: [],
          activeRuntimeId: null,
          selectRuntime: () => {},
          refreshRuntimes: async () => {},
          logout: async () => {},
          onSessionExpired: () => {},
          openChangePassword: () => {}
        }}
      >
        {children}
      </ManagedContext.Provider>
    )
  }

  if (status === 'loading') {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#f5f7fa] p-6 text-sm text-[#5a6d82]">
        <p role="status">Verifying managed workspace access…</p>
      </main>
    )
  }

  if (status === 'unauthenticated' || status === 'unavailable' || !session) {
    return (
      <ManagedLogin
        loginConfig={loginConfig}
        serviceUnavailable={status === 'unavailable'}
        onRetryCheck={() => void loadSession()}
        onLoggedIn={() => void loadSession()}
      />
    )
  }

  return (
    <ManagedContext.Provider
      value={{
        mode: 'managed',
        session,
        activeTenantId,
        activeTenant,
        selectTenant,
        runtimes,
        activeRuntimeId,
        selectRuntime,
        refreshRuntimes,
        logout,
        onSessionExpired,
        openChangePassword: () => setPwdOpen(true)
      }}
    >
      {runtimeError && (
        <div role="alert" className="cp-warning">
          Could not load AgentOS instances.{' '}
          <button type="button" className="underline" onClick={() => void refreshRuntimes()}>Reload</button>
        </div>
      )}
      {children}
      {pwdOpen && (
        <ChangePasswordDialog
          onClose={() => setPwdOpen(false)}
          onSessionExpired={onSessionExpired}
        />
      )}
    </ManagedContext.Provider>
  )
}

export function ManagedTenantSelector({ fleet = false }: { fleet?: boolean }) {
  const { session, activeTenantId, selectTenant } = useManaged()
  if (!session?.multiTenantEnabled) return null
  const tenants = session.tenants ?? []
  if (!tenants.length) return null
  if (tenants.length === 1) {
    return (
      <span className="max-w-[160px] truncate text-xs text-[#3b4f66]" title={tenants[0].name}>
        {tenants[0].name}
      </span>
    )
  }
  return (
    <select
      aria-label="Switch tenant"
      value={activeTenantId ?? ''}
      onChange={(e) => selectTenant(e.target.value)}
      className={`max-w-[180px] rounded-md border border-[#c7d3dd] bg-white px-2 text-[#172536] ${fleet ? 'h-9 text-sm' : 'h-8 text-xs'}`}
    >
      {tenants.map((t) => (
        <option key={t.id} value={t.id}>{t.name}</option>
      ))}
    </select>
  )
}

export function ManagedHeaderControls({ inFleet = false }: { inFleet?: boolean }) {
  const { mode, session, logout, openChangePassword } = useManaged()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  if (mode !== 'managed' || !session) return null
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {!inFleet && <ManagedTenantSelector />}
      {session.localAuthManaged && (
        <button
          type="button"
          onClick={openChangePassword}
          className="inline-flex h-8 items-center gap-1 rounded-md border border-[#c7d3dd] bg-white px-2 text-xs font-medium text-[#172536] hover:bg-[#f2f5f9]"
          title="Change password"
        >
          <KeyRound size={13} />
          <span className="hidden xl:inline">Change password</span>
        </button>
      )}
      <Dialog open={confirmOpen} onOpenChange={(next) => !signingOut && setConfirmOpen(next)}>
        <DialogTrigger asChild>
          <button type="button" className="inline-flex h-8 items-center gap-1 rounded-md border border-[#c7d3dd] bg-white px-2.5 text-xs font-medium text-[#172536] hover:bg-[#f2f5f9]">
            <LogOut size={13} />
            <span className="max-w-[120px] truncate">{session.user.displayName}</span> · Sign out
          </button>
        </DialogTrigger>
        <DialogContent className="w-[calc(100%-2rem)] max-w-sm bg-white text-[#172536]">
          <DialogTitle>Sign out?</DialogTitle>
          <DialogDescription className="my-4 break-words text-[#526276]">
            You are signed in as {session.user.displayName}. Unsaved changes will be lost.
          </DialogDescription>
          <DialogFooter className="gap-2">
            <DialogClose asChild>
              <button type="button" disabled={signingOut} className="rounded-md border px-4 py-2 text-sm">Cancel</button>
            </DialogClose>
            <button
              type="button"
              className="rounded-md bg-[#224fc4] px-4 py-2 text-sm text-white"
              disabled={signingOut}
              onClick={() => {
                if (signingOut) return
                setSigningOut(true)
                void logout()
              }}
            >
              {signingOut ? 'Signing out…' : 'Confirm sign-out'}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function ChangePasswordDialog({
  onClose,
  onSessionExpired
}: {
  onClose: () => void
  onSessionExpired: () => void
}) {
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setSubmitting(true)
    try {
      const res = await cpFetch<{ csrfToken?: string }>('/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword })
      })
      if (res.csrfToken) setCsrfToken(res.csrfToken)
      setDone(true)
      setCurrentPassword('')
      setNewPassword('')
    } catch (err) {
      if (err instanceof ManagedApiError) {
        if (err.status === 401 && err.source === 'platform') {
          onSessionExpired()
          return
        }
        setError(err.code === 'invalid_current_password' ? 'Incorrect current password.' : `Change failed (${err.code})`)
      } else {
        setError('Could not change password.')
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Change password"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#142332]/45 p-4 text-[#172536]"
    >
      <div className="w-full max-w-md rounded-xl border border-[#dbe3ea] bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-[#eaf0f5] px-5 py-3.5">
          <h2 className="text-base font-bold">Change local password</h2>
          <button type="button" onClick={onClose} aria-label="Close dialog" className="p-1 text-[#5a6d82]">
            <X size={16} />
          </button>
        </div>
        <div className="p-5">
          {done ? (
            <div className="space-y-4 text-sm">
              <p className="text-[#166547]">Password updated. Sessions on other devices have ended.</p>
              <button
                type="button"
                onClick={onClose}
                className="rounded-md bg-[#224fc4] px-3.5 py-2 text-sm font-semibold text-white"
              >
                Done
              </button>
            </div>
          ) : (
            <form onSubmit={submit} className="space-y-4">
              <label className="block space-y-1 text-sm font-semibold">
                <span>Current password</span>
                <input
                  type="password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="h-9 w-full rounded-md border border-[#c7d3dd] px-3 text-sm font-normal"
                />
              </label>
              <label className="block space-y-1 text-sm font-semibold">
                <span>New password (at least 8 characters)</span>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="h-9 w-full rounded-md border border-[#c7d3dd] px-3 text-sm font-normal"
                />
              </label>
              {error && <div role="alert" className="text-xs text-[#b22e35]">{error}</div>}
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-md border border-[#c7d3dd] px-3.5 py-2 text-sm font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-md bg-[#224fc4] px-3.5 py-2 text-sm font-semibold text-white"
                >
                  {submitting ? 'Updating…' : 'Update password'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  )
}
