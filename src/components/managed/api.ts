'use client'

export type ManagedRole = 'platform_admin' | 'team_admin' | 'developer' | 'operator' | 'viewer'

export const ROLE_LABELS: Record<ManagedRole, string> = {
  platform_admin: 'Platform Admin',
  team_admin: 'Team Admin',
  developer: 'Developer',
  operator: 'Operator',
  viewer: 'Viewer'
}

export const SENSITIVE_ACTION_LABELS: { key: string; label: string }[] = [
  { key: 'agent.instructions.read', label: 'Full prompts' },
  { key: 'session.read.own', label: 'Own sessions' },
  { key: 'session.read.team', label: 'Team sessions' },
  { key: 'session.read.all', label: 'All sessions in scope' },
  { key: 'trace.read', label: 'Trace summaries' },
  { key: 'trace.payload.read', label: 'Trace content' },
  { key: 'knowledge.read', label: 'Read knowledge' },
  { key: 'knowledge.write', label: 'Write knowledge' },
  { key: 'memory.read', label: 'Read memory' },
  { key: 'memory.delete', label: 'Delete memory' },
  { key: 'data.export', label: 'Export data' },
  { key: 'approval.decide', label: 'Review decisions' }
]

export type LoginConfig = {
  provider: 'postgres' | 'enterprise_stub'
  localLoginEnabled: boolean
  ssoLoginUrl?: string
  label: string
}

export type TenantOption = {
  id: string
  orgUnitId: string
  name: string
  environments: ('DEV' | 'UAT' | 'PROD')[]
}

export type ManagedSession = {
  user: {
    id: string
    username: string
    displayName: string
    teamIds: string[]
    tenantIds?: string[]
  }
  expiresAt: string
  isPlatformAdmin: boolean
  managedTeamIds: string[]
  allowedNav: string[]
  authProvider: 'postgres' | 'enterprise_stub'
  authzProvider: 'postgres' | 'enterprise_stub'
  localAuthManaged: boolean
  localAuthzManaged: boolean
  multiTenantEnabled?: boolean
  configMode?: 'legacy' | 'gitops' | 'versioned'
  tenantRbacMode?: 'legacy_only' | 'dual_intersection' | 'tenant_rbac_only'
  tenants?: TenantOption[]
}

export type RuntimeCheckStep = {
  step: 'health' | 'info' | 'config'
  state: 'ok' | 'failed' | 'unauthorized' | 'unknown' | 'skipped'
  httpStatus?: number
  reason: string
}

export type RuntimeCheckReport = {
  runtimeId: string
  revision: number
  checkedAt: string
  health: 'available' | 'offline' | 'unauthorized' | 'missing_credential' | 'error'
  version: string | null
  checks: RuntimeCheckStep[]
}

export type ManagedRuntime = {
  gateway?: {
    identityConfigured: boolean
    configRevision: string | null
    checkedAt: string | null
    result: string
  }
  id: string
  name: string
  environment: 'DEV' | 'UAT' | 'PROD'
  teamId: string
  teamName: string
  tenantId?: string | null
  endpointId: string
  credentialMode: 'service_account' | 'per_team'
  credentialId: string | null
  teamCredentials: Record<string, string>
  enabled: boolean
  health: 'available' | 'offline' | 'unauthorized' | 'missing_credential' | 'error' | 'unchecked' | 'disabled'
  version: string | null
  capabilities: Record<string, unknown>
  checkedAt: string | null
  lastCheckReport: RuntimeCheckReport | null
  effectiveRoles: ManagedRole[]
  allowedActions: string[]
  conflict: boolean
  restrictionReasons: Record<string, string>
  revision: number
}

export type ManagedRuntimeListResponse = {
  summary: {
    visible: number
    available: number
    needsCheck: number
    disabled: number
  }
  pagination?: {
    page: number
    pageSize: number
    totalItems: number
    totalPages: number
  }
  items: ManagedRuntime[]
}

export type FleetOpsApprovals = {
  status: 'available' | 'not_configured' | 'unsupported' | 'restricted' | 'error' | 'skipped'
  pendingCount: number | null
}

export type FleetOpsQueue = {
  status: 'available' | 'not_configured' | 'unsupported' | 'restricted' | 'error' | 'skipped'
  queuedCount: number | null
  oldestAgeSeconds: number | null
}

export type FleetSummaryItem = {
  runtimeId: string
  name: string
  environment: 'DEV' | 'UAT' | 'PROD'
  teamId: string
  teamName: string
  health: 'available' | 'offline' | 'unauthorized' | 'missing_credential' | 'error' | 'unchecked'
  version: string | null
  checkedAt: string | null
  stale: boolean
  ops: {
    approvals: FleetOpsApprovals
    queue: FleetOpsQueue
  }
  reasonCode: string | null
}

export type FleetSummaryResponse = {
  generatedAt: string
  totals: {
    authorizedEnabled: number
    reported: number
    healthy: number
    attention: number
    pendingApprovals: {
      count: number | null
      reportedRuntimes: number
    }
    queuedJobs: {
      count: number | null
      reportedRuntimes: number
      notConfiguredRuntimes: number
    }
  }
  items: FleetSummaryItem[]
}

export type RuntimeOptionsResponse = {
  endpoints: {
    id: string
    label: string
    allowedEnvironments: ('DEV' | 'UAT' | 'PROD')[]
    allowedTeams: string[] | null
  }[]
  credentials: {
    id: string
    label: string
    allowedEnvironments: ('DEV' | 'UAT' | 'PROD')[]
    allowedTeams: string[] | null
  }[]
}

export type ManagedTeam = {
  id: string
  name: string
  slug: string
  description: string
  revision: number
}

export type ManagedUser = {
  id: string
  username: string
  displayName: string
  status: 'active' | 'disabled'
  authIssuer: string
  revision: number
  createdAt: string
  teams: { id: string; name: string }[]
  bindings: {
    id: string
    teamId: string | null
    environment: 'DEV' | 'UAT' | 'PROD' | null
    runtimeId: string | null
    role: ManagedRole
    sensitiveActions: string[]
    revision: number
  }[]
}

export type AuditEventItem = {
  id: string
  timestamp: string
  actorId: string
  actorName: string
  teamId: string | null
  action: string
  resourceType: string
  resourceId: string
  result: 'allow' | 'deny' | 'error'
  requestId: string
}

export type ServicesSummary = {
  mode: string
  authSource: { kind: string; label: string; readOnly: boolean }
  authzSource: { kind: string; label: string; readOnly: boolean }
  auditStore: { kind: string; label: string }
  core: { id: string; label: string; description: string; state: string; checkedAt: string | null }[]
  optionalIntegrations: { id: string; label: string; state: string; checkedAt: string | null }[]
}

export class ManagedApiError extends Error {
  readonly status: number
  readonly code: string
  readonly requestId?: string
  readonly source?: string
  readonly retryAfterSec?: number
  readonly loginConfig?: LoginConfig
  constructor(
    status: number,
    code: string,
    extra: {
      requestId?: string
      source?: string
      retryAfterSec?: number
      loginConfig?: LoginConfig
    } = {}
  ) {
    super(code)
    this.status = status
    this.code = code
    this.requestId = extra.requestId
    this.source = extra.source
    this.retryAfterSec = extra.retryAfterSec
    this.loginConfig = extra.loginConfig
  }
}

let memoryCsrfToken: string | null = null
let memoryTenantId: string | null = null

export function setCsrfToken(token: string | null) {
  memoryCsrfToken = token
}

export function setActiveTenantId(tenantId: string | null) {
  memoryTenantId = tenantId
}

export function getActiveTenantId(): string | null {
  return memoryTenantId
}

export function readCsrfToken(): string | null {
  if (memoryCsrfToken) return memoryCsrfToken
  if (typeof document === 'undefined') return null
  for (const part of document.cookie.split(';')) {
    const idx = part.indexOf('=')
    if (idx < 0) continue
    if (part.slice(0, idx).trim() === 'cp_csrf') {
      return decodeURIComponent(part.slice(idx + 1).trim())
    }
  }
  return null
}

const AUTH_CHANNEL = 'cp-managed-auth-sync'

export function broadcastAuthTermination() {
  setCsrfToken(null)
  if (typeof window === 'undefined') return
  try {
    const ch = new BroadcastChannel(AUTH_CHANNEL)
    ch.postMessage({ type: 'session_ended', at: Date.now() })
    ch.close()
  } catch {
    // BroadcastChannel unavailable
  }
  try {
    localStorage.setItem('cp-managed-session-ended', String(Date.now()))
  } catch {
    // Storage unavailable
  }
}

export function subscribeAuthTermination(onEnded: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  let ch: BroadcastChannel | null = null
  try {
    ch = new BroadcastChannel(AUTH_CHANNEL)
    ch.onmessage = (e) => {
      if (e.data?.type === 'session_ended') {
        setCsrfToken(null)
        onEnded()
      }
    }
  } catch {
    // ignore
  }
  const onStorage = (e: StorageEvent) => {
    if (e.key === 'cp-managed-session-ended') {
      setCsrfToken(null)
      onEnded()
    }
  }
  window.addEventListener('storage', onStorage)
  return () => {
    ch?.close()
    window.removeEventListener('storage', onStorage)
  }
}

export async function cpFetch<T = unknown>(
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase()
  const headers = new Headers(init.headers)
  if (init.body && typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  if (method !== 'GET' && method !== 'HEAD') {
    const csrf = readCsrfToken()
    if (csrf) headers.set('X-CSRF-Token', csrf)
  }
  if (memoryTenantId && !headers.has('X-Tenant-Id')) {
    headers.set('X-Tenant-Id', memoryTenantId)
  }

  const response = await fetch(`/api/control-plane/v1${path}`, {
    ...init,
    method,
    headers,
    credentials: 'same-origin',
    cache: 'no-store'
  })

  if (response.status === 204) {
    return undefined as T
  }

  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>
  if (!response.ok) {
    throw new ManagedApiError(
      response.status,
      typeof data.code === 'string' ? data.code : `http_${response.status}`,
      {
        requestId: typeof data.requestId === 'string' ? data.requestId : undefined,
        source: typeof data.source === 'string' ? data.source : undefined,
        retryAfterSec: typeof data.retryAfterSec === 'number' ? data.retryAfterSec : undefined,
        loginConfig: data.loginConfig as LoginConfig | undefined
      }
    )
  }
  return data as T
}
