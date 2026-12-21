import { createHash } from 'node:crypto'
import { cpDb } from './db'
import { manageRuntime } from './gateway'
import { resolveRuntimePermissionsBatch } from './providers'
import {
  findApprovedCredential,
  findApprovedEndpoint,
  resolveRuntimeCredential,
  type RuntimeRow
} from './runtimes'
import type {
  AuthzProvider,
  Principal,
  RuntimeEnvironment,
  RuntimePermissionsResult
} from './types'

export type FleetHealthStatus =
  | 'available'
  | 'offline'
  | 'error'
  | 'unauthorized'
  | 'missing_credential'

export type FleetApprovalsOps = {
  status: 'available' | 'not_configured' | 'unsupported' | 'restricted' | 'unavailable' | 'error' | 'skipped'
  pendingCount: number | null
}

export type FleetQueueOps = {
  status: 'available' | 'not_configured' | 'unsupported' | 'restricted' | 'unavailable' | 'error' | 'skipped'
  queuedCount: number | null
  oldestAgeSeconds: number | null
}

export type FleetRuntimeItem = {
  runtimeId: string
  name: string
  environment: RuntimeEnvironment
  teamId: string
  teamName: string
  health: FleetHealthStatus
  version: string | null
  checkedAt: string
  stale: boolean
  ops: {
    approvals: FleetApprovalsOps
    queue: FleetQueueOps
  }
  reasonCode: string | null
}

export type FleetSummaryTotals = {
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

export type FleetSummaryResponse = {
  generatedAt: string
  totals: FleetSummaryTotals
  items: FleetRuntimeItem[]
}

export type FleetQueryOptions = {
  principal: Principal
  authz: AuthzProvider
  tenantId?: string | null
  environment?: RuntimeEnvironment | null
  teamId?: string | null
  runtimeIds?: string[] | null
  forceRefresh?: boolean
}

type FleetCacheEntry = {
  item: FleetRuntimeItem
  runtimeId: string
  cachedAt: number
  expiresAt: number
}

const globalFleetStore = globalThis as typeof globalThis & {
  __cpFleetCache?: Map<string, FleetCacheEntry>
  __cpFleetInFlight?: Map<string, Promise<FleetRuntimeItem>>
  __cpFleetQueueNotConfigured?: Map<string, boolean>
  __cpFleetRefreshThrottle?: Map<string, number>
}

const fleetCache = (globalFleetStore.__cpFleetCache ??= new Map<string, FleetCacheEntry>())
const fleetInFlight = (globalFleetStore.__cpFleetInFlight ??= new Map<string, Promise<FleetRuntimeItem>>())
const queueNotConfiguredCache = (globalFleetStore.__cpFleetQueueNotConfigured ??= new Map<string, boolean>())
const refreshThrottleStore = (globalFleetStore.__cpFleetRefreshThrottle ??= new Map<string, number>())

function clampInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === '') return fallback
  const n = Number(raw)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.floor(n)))
}

export function getFleetConcurrency(): number {
  return clampInt(process.env.CONTROL_PLANE_FLEET_CONCURRENCY, 6, 1, 10)
}

export function getFleetTimeoutMs(): number {
  return clampInt(process.env.CONTROL_PLANE_FLEET_TIMEOUT_MS, 5000, 1000, 15000)
}

export function getFleetCacheTtlMs(): number {
  return clampInt(process.env.CONTROL_PLANE_FLEET_CACHE_TTL_MS, 20000, 0, 120000)
}

export function getFleetRefreshWindowMs(): number {
  return clampInt(process.env.CONTROL_PLANE_FLEET_REFRESH_WINDOW_MS, 10000, 1000, 300000)
}

/**
 * FLT-02: Invalidate cached fleet status entries and remembered capability flags.
 * Called when a runtime is updated, deleted, manually tested, or refreshed.
 */
export function invalidateFleetCache(runtimeId?: string): void {
  if (!runtimeId) {
    fleetCache.clear()
    fleetInFlight.clear()
    queueNotConfiguredCache.clear()
    return
  }
  const prefix = `${runtimeId}:`
  for (const [key, entry] of fleetCache.entries()) {
    if (entry.runtimeId === runtimeId || key.startsWith(prefix)) {
      fleetCache.delete(key)
    }
  }
  for (const key of fleetInFlight.keys()) {
    if (key.startsWith(prefix)) {
      fleetInFlight.delete(key)
    }
  }
  for (const key of queueNotConfiguredCache.keys()) {
    if (key.startsWith(prefix)) {
      queueNotConfiguredCache.delete(key)
    }
  }
}

export function invalidateFleetCacheForIds(runtimeIds: string[]): void {
  for (const id of runtimeIds) {
    invalidateFleetCache(id)
  }
}

export function resetFleetCachesForTests(): void {
  fleetCache.clear()
  fleetInFlight.clear()
  queueNotConfiguredCache.clear()
  refreshThrottleStore.clear()
}

export function checkFleetRefreshThrottle(userId: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now()
  const windowMs = getFleetRefreshWindowMs()
  const lastAt = refreshThrottleStore.get(userId)
  if (lastAt !== undefined && now - lastAt < windowMs) {
    const remainingMs = windowMs - (now - lastAt)
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil(remainingMs / 1000))
    }
  }
  return { allowed: true, retryAfterSec: 0 }
}

export function recordFleetRefresh(userId: string): void {
  refreshThrottleStore.set(userId, Date.now())
}

function determineCredentialId(
  runtime: Pick<
    RuntimeRow,
    'environment' | 'team_id' | 'credential_mode' | 'credential_id' | 'team_credentials'
  >,
  principal: Principal,
  isPlatformAdmin: boolean
): string | null {
  let credentialId: string | null = null
  if (runtime.credential_mode === 'service_account') {
    credentialId = runtime.credential_id
  } else if (runtime.credential_mode === 'per_team') {
    const teamMap = runtime.team_credentials ?? {}
    if (isPlatformAdmin) {
      credentialId = typeof teamMap[runtime.team_id] === 'string' ? teamMap[runtime.team_id] : null
    } else {
      const matchingTeams = principal.teamIds.filter((tid) => tid === runtime.team_id)
      if (matchingTeams.length !== 1) return null
      credentialId = typeof teamMap[matchingTeams[0]] === 'string' ? teamMap[matchingTeams[0]] : null
    }
  }
  if (!credentialId) return null
  const credOption = findApprovedCredential(credentialId, runtime.environment, runtime.team_id)
  return credOption ? credentialId : null
}

function computeOpsScopeHash(perms: RuntimePermissionsResult): string {
  const canReadRuntime = !perms.conflict && perms.allowedActions.includes('runtime.read')
  const relevant = {
    canReadRuntime,
    conflict: perms.conflict,
    actions: [...perms.allowedActions].sort()
  }
  return createHash('sha256').update(JSON.stringify(relevant)).digest('hex').slice(0, 16)
}

function isAbortOrTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const name = (err as { name?: unknown }).name
  return name === 'TimeoutError' || name === 'AbortError'
}

function isStructuredNotConfigured(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false
  const obj = payload as Record<string, unknown>
  return (
    obj.code === 'not_configured' ||
    obj.status === 'not_configured' ||
    obj.error === 'not_configured' ||
    obj.reason === 'not_configured'
  )
}

function isQueueNotAvailableMessage(payload: unknown, rawText: string): boolean {
  if (isStructuredNotConfigured(payload)) return true
  if (payload && typeof payload === 'object') {
    const detail = (payload as { detail?: unknown }).detail
    if (typeof detail === 'string' && detail.includes('Queue not available')) {
      return true
    }
  }
  if (rawText.includes('Queue not available')) return true
  return false
}

function makeSkippedOps(): FleetRuntimeItem['ops'] {
  return {
    approvals: { status: 'skipped', pendingCount: null },
    queue: { status: 'skipped', queuedCount: null, oldestAgeSeconds: null }
  }
}

async function probeApprovals(
  base: string,
  headers: Record<string, string>,
  deadline: number
): Promise<FleetApprovalsOps> {
  const remaining = deadline - Date.now()
  if (remaining < 150) {
    return { status: 'error', pendingCount: null }
  }
  try {
    const res = await fetch(`${base}/approvals?status=pending`, {
      method: 'GET',
      headers,
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(remaining)
    })
    if (res.status === 401 || res.status === 403) {
      return { status: 'restricted', pendingCount: null }
    }
    if (res.status === 405) {
      const allow = res.headers.get('allow') || ''
      if (allow && !allow.toUpperCase().includes('GET')) {
        return { status: 'unsupported', pendingCount: null }
      }
      return { status: 'error', pendingCount: null }
    }
    if (res.status === 501) {
      const data = await res.json().catch(() => null)
      if (data && typeof data === 'object' && (data as { code?: unknown }).code === 'unsupported_operation') {
        return { status: 'unsupported', pendingCount: null }
      }
      return { status: 'error', pendingCount: null }
    }
    if (res.status === 404 || res.status === 503) {
      const data = await res.json().catch(() => null)
      if (isStructuredNotConfigured(data)) {
        return { status: 'not_configured', pendingCount: null }
      }
      return { status: 'error', pendingCount: null }
    }
    if (!res.ok) {
      return { status: 'error', pendingCount: null }
    }
    const data = (await res.json().catch(() => null)) as {
      meta?: { total_count?: unknown }
      total_count?: unknown
    } | null
    const totalCount =
      typeof data?.meta?.total_count === 'number' && Number.isFinite(data.meta.total_count) && data.meta.total_count >= 0
        ? data.meta.total_count
        : typeof data?.total_count === 'number' && Number.isFinite(data.total_count) && data.total_count >= 0
          ? data.total_count
          : null
    if (totalCount === null) {
      return { status: 'error', pendingCount: null }
    }
    return { status: 'available', pendingCount: totalCount }
  } catch {
    return { status: 'error', pendingCount: null }
  }
}

async function probeQueue(
  runtime: RuntimeRow,
  base: string,
  headers: Record<string, string>,
  deadline: number
): Promise<FleetQueueOps> {
  const revKey = `${runtime.id}:${runtime.revision}`
  if (queueNotConfiguredCache.get(revKey)) {
    return { status: 'not_configured', queuedCount: null, oldestAgeSeconds: null }
  }

  // Respect explicit persisted capability if already marked not_configured / unsupported
  const caps = runtime.capabilities as Record<string, unknown> | null
  if (caps && typeof caps === 'object') {
    const queueCap = caps.queue
    if (queueCap === 'not_configured' || (queueCap && typeof queueCap === 'object' && (queueCap as { status?: unknown }).status === 'not_configured')) {
      queueNotConfiguredCache.set(revKey, true)
      return { status: 'not_configured', queuedCount: null, oldestAgeSeconds: null }
    }
    if (queueCap === 'unsupported' || (queueCap && typeof queueCap === 'object' && (queueCap as { status?: unknown }).status === 'unsupported')) {
      return { status: 'unsupported', queuedCount: null, oldestAgeSeconds: null }
    }
  }

  const remaining = deadline - Date.now()
  if (remaining < 150) {
    return { status: 'error', queuedCount: null, oldestAgeSeconds: null }
  }

  try {
    const res = await fetch(`${base}/queue/stats`, {
      method: 'GET',
      headers,
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(remaining)
    })
    if (res.status === 401 || res.status === 403) {
      return { status: 'restricted', queuedCount: null, oldestAgeSeconds: null }
    }
    if (res.status === 503) {
      const rawText = await res.text().catch(() => '')
      let parsed: unknown = null
      try {
        parsed = rawText ? JSON.parse(rawText) : null
      } catch {
        parsed = null
      }
      if (isQueueNotAvailableMessage(parsed, rawText)) {
        queueNotConfiguredCache.set(revKey, true)
        return { status: 'not_configured', queuedCount: null, oldestAgeSeconds: null }
      }
      return { status: 'error', queuedCount: null, oldestAgeSeconds: null }
    }
    if (res.status === 404) {
      const data = await res.json().catch(() => null)
      if (isStructuredNotConfigured(data)) {
        queueNotConfiguredCache.set(revKey, true)
        return { status: 'not_configured', queuedCount: null, oldestAgeSeconds: null }
      }
      return { status: 'error', queuedCount: null, oldestAgeSeconds: null }
    }
    if (res.status === 405) {
      const allow = res.headers.get('allow') || ''
      if (allow && !allow.toUpperCase().includes('GET')) {
        return { status: 'unsupported', queuedCount: null, oldestAgeSeconds: null }
      }
      return { status: 'error', queuedCount: null, oldestAgeSeconds: null }
    }
    if (res.status === 501) {
      const data = await res.json().catch(() => null)
      if (data && typeof data === 'object' && (data as { code?: unknown }).code === 'unsupported_operation') {
        return { status: 'unsupported', queuedCount: null, oldestAgeSeconds: null }
      }
      return { status: 'error', queuedCount: null, oldestAgeSeconds: null }
    }
    if (!res.ok) {
      return { status: 'error', queuedCount: null, oldestAgeSeconds: null }
    }

    const data = (await res.json().catch(() => null)) as {
      counts?: unknown
      oldest_queued_age_seconds?: unknown
    } | null
    if (!data || typeof data !== 'object' || !data.counts || typeof data.counts !== 'object' || Array.isArray(data.counts)) {
      return { status: 'error', queuedCount: null, oldestAgeSeconds: null }
    }
    const countsObj = data.counts as Record<string, unknown>
    // NET-04/05 contract: official sparse `counts` object omitting `queued` reads as 0.
    const queuedCount =
      typeof countsObj.queued === 'number' && Number.isFinite(countsObj.queued) && countsObj.queued >= 0
        ? countsObj.queued
        : countsObj.queued === undefined
          ? 0
          : null
    if (queuedCount === null) {
      return { status: 'error', queuedCount: null, oldestAgeSeconds: null }
    }
    const oldestAgeSeconds =
      typeof data.oldest_queued_age_seconds === 'number' && Number.isFinite(data.oldest_queued_age_seconds)
        ? data.oldest_queued_age_seconds
        : null
    return { status: 'available', queuedCount, oldestAgeSeconds }
  } catch {
    return { status: 'error', queuedCount: null, oldestAgeSeconds: null }
  }
}

async function probeSingleRuntime(
  runtime: RuntimeRow & { team_name: string },
  perms: RuntimePermissionsResult,
  principal: Principal,
  isPlatformAdmin: boolean
): Promise<FleetRuntimeItem> {
  const checkedAt = new Date().toISOString()
  const baseItem = {
    runtimeId: runtime.id,
    name: runtime.name,
    environment: runtime.environment,
    teamId: runtime.team_id,
    teamName: runtime.team_name,
    version: runtime.version,
    checkedAt,
    stale: false
  }

  if (runtime.id === process.env.GW_PROVIDER_RUNTIME_ID?.trim().toLowerCase()) {
    const item = { ...baseItem, ops: makeSkippedOps() }
    if (!runtime.tenant_id || perms.conflict || !perms.allowedActions.includes('runtime.read')) {
      return { ...item, health: 'unauthorized', reasonCode: 'probe_denied' }
    }
    const identity = { runtimeId: runtime.id, tenantId: runtime.tenant_id, subject: principal.id }
    const probes = await Promise.all(['/health', '/info', '/config'].map(path =>
      manageRuntime({ ...identity, action: 'probe', method: 'GET', path })
    ))
    if (probes.some(probe => probe.status === 403)) {
      return { ...item, health: 'unauthorized', reasonCode: 'probe_denied' }
    }
    if (probes.some(probe => probe.status !== 200)) {
      return { ...item, health: 'error', reasonCode: 'probe_unavailable' }
    }
    return { ...item, health: 'available', reasonCode: null }
  }

  const ep = findApprovedEndpoint(runtime.endpoint_id, runtime.environment, runtime.team_id)
  if (!ep) {
    return {
      ...baseItem,
      health: 'error',
      version: null,
      ops: makeSkippedOps(),
      reasonCode: 'invalid_endpoint'
    }
  }

  const cred = await resolveRuntimeCredential(runtime, principal, isPlatformAdmin)
  if (!cred.ok) {
    if (cred.code === 'vault_unavailable') {
      return {
        ...baseItem,
        health: 'error',
        version: null,
        ops: makeSkippedOps(),
        reasonCode: 'vault_unavailable'
      }
    }
    return {
      ...baseItem,
      health: 'missing_credential',
      version: null,
      ops: makeSkippedOps(),
      reasonCode: 'missing_credential'
    }
  }

  const timeoutMs = getFleetTimeoutMs()
  const deadline = Date.now() + timeoutMs
  const base = ep.baseUrl.replace(/\/+$/, '')

  // Step 1: /health
  try {
    const remaining = Math.max(100, deadline - Date.now())
    const res = await fetch(`${base}/health`, {
      method: 'GET',
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(remaining)
    })
    if (!res.ok) {
      return {
        ...baseItem,
        health: 'offline',
        version: null,
        ops: makeSkippedOps(),
        reasonCode: 'health_check_failed'
      }
    }
  } catch (err) {
    return {
      ...baseItem,
      health: 'offline',
      version: null,
      ops: makeSkippedOps(),
      reasonCode: isAbortOrTimeoutError(err) ? 'upstream_timeout' : 'upstream_unreachable'
    }
  }

  // Step 2: /info (non-fatal)
  let version: string | null = null
  try {
    const remaining = deadline - Date.now()
    if (remaining >= 150) {
      const res = await fetch(`${base}/info`, {
        method: 'GET',
        cache: 'no-store',
        redirect: 'manual',
        signal: AbortSignal.timeout(remaining)
      })
      if (res.ok) {
        const data = (await res.json().catch(() => null)) as { agno_version?: unknown } | null
        if (typeof data?.agno_version === 'string' && /^[\w.+-]{1,48}$/.test(data.agno_version)) {
          version = data.agno_version
        }
      }
    }
  } catch {
    // Non-fatal: version remains null
  }

  // Step 3: /config (requires credential; ONLY /config ok counts as available)
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (cred.token) headers.Authorization = `Bearer ${cred.token}`

  try {
    const remaining = deadline - Date.now()
    if (remaining < 100) {
      return {
        ...baseItem,
        health: 'offline',
        version,
        ops: makeSkippedOps(),
        reasonCode: 'upstream_timeout'
      }
    }
    const res = await fetch(`${base}/config`, {
      method: 'GET',
      headers,
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(remaining)
    })
    if (res.status === 401) {
      // Upstream 401 isolation: NEVER propagate as outer 401
      return {
        ...baseItem,
        health: 'unauthorized',
        version,
        ops: makeSkippedOps(),
        reasonCode: 'upstream_unauthorized'
      }
    }
    if (res.status === 403) {
      return {
        ...baseItem,
        health: 'unauthorized',
        version,
        ops: makeSkippedOps(),
        reasonCode: 'upstream_forbidden'
      }
    }
    if (!res.ok) {
      return {
        ...baseItem,
        health: 'error',
        version,
        ops: makeSkippedOps(),
        reasonCode: 'config_check_failed'
      }
    }
  } catch (err) {
    return {
      ...baseItem,
      health: isAbortOrTimeoutError(err) ? 'offline' : 'error',
      version,
      ops: makeSkippedOps(),
      reasonCode: isAbortOrTimeoutError(err) ? 'upstream_timeout' : 'config_check_failed'
    }
  }

  // HYB-01: Shared runtimes cannot partition global Queue/Approvals by tenant -> return unavailable, never leak totals
  if (runtime.runtime_scope === 'shared') {
    return {
      ...baseItem,
      health: 'available',
      version,
      ops: {
        approvals: { status: 'unavailable', pendingCount: null },
        queue: { status: 'unavailable', queuedCount: null, oldestAgeSeconds: null }
      },
      reasonCode: null
    }
  }

  // Step 4: Operational summaries (only when available and user has runtime.read without conflict)
  const canReadOps = !perms.conflict && perms.allowedActions.includes('runtime.read')
  if (!canReadOps) {
    return {
      ...baseItem,
      health: 'available',
      version,
      ops: {
        approvals: { status: 'restricted', pendingCount: null },
        queue: { status: 'restricted', queuedCount: null, oldestAgeSeconds: null }
      },
      reasonCode: null
    }
  }

  const [approvals, queue] = await Promise.all([
    probeApprovals(base, headers, deadline),
    probeQueue(runtime, base, headers, deadline)
  ])

  return {
    ...baseItem,
    health: 'available',
    version,
    ops: { approvals, queue },
    reasonCode: null
  }
}

async function getOrProbeRuntime(
  runtime: RuntimeRow & { team_name: string },
  perms: RuntimePermissionsResult,
  principal: Principal,
  isPlatformAdmin: boolean,
  forceRefresh: boolean
): Promise<FleetRuntimeItem> {
  if (runtime.id === process.env.GW_PROVIDER_RUNTIME_ID?.trim().toLowerCase()) {
    // Per-principal management probes never reuse legacy credentials or cache entries.
    return probeSingleRuntime(runtime, perms, principal, isPlatformAdmin)
  }
  const credentialId = determineCredentialId(runtime, principal, isPlatformAdmin)
  if (!credentialId) {
    // Missing credential: zero Vault calls, zero upstream requests
    return {
      runtimeId: runtime.id,
      name: runtime.name,
      environment: runtime.environment,
      teamId: runtime.team_id,
      teamName: runtime.team_name,
      health: 'missing_credential',
      version: null,
      checkedAt: new Date().toISOString(),
      stale: false,
      ops: makeSkippedOps(),
      reasonCode: 'missing_credential'
    }
  }

  const opsScopeHash = computeOpsScopeHash(perms)
  const tenantPart = runtime.tenant_id ?? '_legacy'
  const cacheKey = `${tenantPart}:${runtime.environment}:${runtime.id}:${runtime.revision}:${credentialId}:${opsScopeHash}`
  const ttlMs = getFleetCacheTtlMs()
  const now = Date.now()

  if (!forceRefresh && ttlMs > 0) {
    const cached = fleetCache.get(cacheKey)
    if (cached && now < cached.expiresAt) {
      return {
        ...cached.item,
        name: runtime.name,
        teamName: runtime.team_name,
        stale: false
      }
    }
  }

  // Single-flight coalescing
  if (!forceRefresh) {
    const existingFlight = fleetInFlight.get(cacheKey)
    if (existingFlight) {
      return existingFlight
    }
  }

  const probePromise = probeSingleRuntime(runtime, perms, principal, isPlatformAdmin)
    .then((item) => {
      if (ttlMs > 0) {
        const storedAt = Date.now()
        fleetCache.set(cacheKey, {
          item,
          runtimeId: runtime.id,
          cachedAt: storedAt,
          expiresAt: storedAt + ttlMs
        })
      }
      return item
    })
    .finally(() => {
      if (fleetInFlight.get(cacheKey) === probePromise) {
        fleetInFlight.delete(cacheKey)
      }
    })

  fleetInFlight.set(cacheKey, probePromise)
  return probePromise
}

const ENV_RANK: Record<RuntimeEnvironment, number> = {
  PROD: 0,
  UAT: 1,
  DEV: 2
}

function compareFleetItems(a: FleetRuntimeItem, b: FleetRuntimeItem): number {
  const aFault = a.health === 'available' ? 1 : 0
  const bFault = b.health === 'available' ? 1 : 0
  if (aFault !== bFault) return aFault - bFault
  const envDiff = (ENV_RANK[a.environment] ?? 9) - (ENV_RANK[b.environment] ?? 9)
  if (envDiff !== 0) return envDiff
  return a.name.localeCompare(b.name)
}

export async function getFleetSummary(options: FleetQueryOptions): Promise<FleetSummaryResponse> {
  const { principal, authz, tenantId = null, environment, teamId, runtimeIds, forceRefresh = false } = options

  const rowsRes = tenantId
    ? await cpDb.query<RuntimeRow & { team_name: string }>(
        `SELECT r.*, t.name AS team_name
         FROM cp_runtimes r
         JOIN cp_teams t ON t.id = r.team_id
         WHERE r.enabled = TRUE AND r.tenant_id = $1
         ORDER BY r.environment ASC, r.name ASC`,
        [tenantId]
      )
    : await cpDb.query<RuntimeRow & { team_name: string }>(
        `SELECT r.*, t.name AS team_name
         FROM cp_runtimes r
         JOIN cp_teams t ON t.id = r.team_id
         WHERE r.enabled = TRUE
         ORDER BY r.environment ASC, r.name ASC`
      )

  const permsMap = await resolveRuntimePermissionsBatch(
    authz,
    principal,
    rowsRes.rows.map((r) => ({ id: r.id, teamId: r.team_id, environment: r.environment }))
  )

  const idFilterSet = runtimeIds && runtimeIds.length > 0 ? new Set(runtimeIds) : null
  const targets: { row: RuntimeRow & { team_name: string }; perms: RuntimePermissionsResult }[] = []

  for (const row of rowsRes.rows) {
    const perms = permsMap.get(row.id)
    if (!perms || (!perms.effectiveRoles.length && !perms.conflict)) continue
    if (environment && row.environment !== environment) continue
    if (teamId && row.team_id !== teamId) continue
    if (idFilterSet && !idFilterSet.has(row.id)) continue
    targets.push({ row, perms })
  }

  if (forceRefresh && targets.length > 0) {
    invalidateFleetCacheForIds(targets.map((t) => t.row.id))
  }

  const userSummary = await authz.getUserSummary(principal)
  const concurrency = getFleetConcurrency()
  const items: FleetRuntimeItem[] = new Array(targets.length)
  let nextIndex = 0

  const worker = async () => {
    while (nextIndex < targets.length) {
      const idx = nextIndex++
      const { row, perms } = targets[idx]
      items[idx] = await getOrProbeRuntime(row, perms, principal, userSummary.isPlatformAdmin, forceRefresh)
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, targets.length) }, () => worker())
  )

  items.sort(compareFleetItems)

  const authorizedEnabled = items.length
  const reported = items.length
  const healthy = items.filter((i) => i.health === 'available').length
  const attention = items.filter((i) => i.health !== 'available').length

  const approvalsReported = items.filter(
    (i) => i.ops.approvals.status === 'available' && typeof i.ops.approvals.pendingCount === 'number'
  )
  const pendingApprovals = {
    count:
      approvalsReported.length === 0
        ? null
        : approvalsReported.reduce((sum, i) => sum + (i.ops.approvals.pendingCount ?? 0), 0),
    reportedRuntimes: approvalsReported.length
  }

  const queueReported = items.filter(
    (i) => i.ops.queue.status === 'available' && typeof i.ops.queue.queuedCount === 'number'
  )
  const queueNotConfigured = items.filter((i) => i.ops.queue.status === 'not_configured').length
  const queuedJobs = {
    count:
      queueReported.length === 0
        ? null
        : queueReported.reduce((sum, i) => sum + (i.ops.queue.queuedCount ?? 0), 0),
    reportedRuntimes: queueReported.length,
    notConfiguredRuntimes: queueNotConfigured
  }

  return {
    generatedAt: new Date().toISOString(),
    totals: {
      authorizedEnabled,
      reported,
      healthy,
      attention,
      pendingApprovals,
      queuedJobs
    },
    items
  }
}
