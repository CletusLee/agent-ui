import {
  getVaultConfig,
  loadRuntimeOptions,
  type ApprovedCredentialOption,
  type ApprovedEndpointOption
} from './config'
import type { PlatformAction, Principal, RuntimeEnvironment, SensitiveAction } from './types'
import { vaultClient } from './vault'

export type RuntimeRow = {
  id: string
  name: string
  environment: RuntimeEnvironment
  team_id: string
  team_name?: string
  endpoint_id: string
  credential_mode: 'service_account' | 'per_team'
  credential_id: string | null
  team_credentials: Record<string, string>
  enabled: boolean
  health_status: 'available' | 'offline' | 'unauthorized' | 'missing_credential' | 'error' | 'unchecked'
  version: string | null
  capabilities: Record<string, unknown>
  last_checked_at: Date | string | null
  last_check_report: RuntimeCheckReport | null
  revision: number
  tenant_id?: string | null
  service_category?: string | null
  runtime_scope?: 'dedicated' | 'shared'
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

export function findApprovedEndpoint(
  endpointId: string,
  env?: RuntimeEnvironment,
  teamId?: string
): ApprovedEndpointOption | null {
  const options = loadRuntimeOptions()
  const ep = options.endpoints.find((e) => e.id === endpointId)
  if (!ep) return null
  if (env && ep.allowedEnvironments?.length && !ep.allowedEnvironments.includes(env)) return null
  if (teamId && ep.allowedTeams?.length && !ep.allowedTeams.includes(teamId)) return null
  return ep
}

export function findApprovedCredential(
  credentialId: string,
  env?: RuntimeEnvironment,
  teamId?: string
): ApprovedCredentialOption | null {
  const options = loadRuntimeOptions()
  const cred = options.credentials.find((c) => c.id === credentialId)
  if (!cred) return null
  if (env && cred.allowedEnvironments?.length && !cred.allowedEnvironments.includes(env)) return null
  if (teamId && cred.allowedTeams?.length && !cred.allowedTeams.includes(teamId)) return null
  return cred
}

export type ResolvedCredential =
  | { ok: true; token: string | null; credentialId: string }
  | { ok: false; code: 'missing_credential' | 'credential_ambiguous' | 'vault_unavailable' }

/**
 * MGD-07a: Resolve service_account or per_team credential on-demand from Vault.
 * Never falls back from per_team to service_account or another team's token.
 */
export async function resolveRuntimeCredential(
  runtime: Pick<
    RuntimeRow,
    'environment' | 'team_id' | 'credential_mode' | 'credential_id' | 'team_credentials'
  >,
  principal: Principal,
  isPlatformAdmin: boolean
): Promise<ResolvedCredential> {
  let credentialId: string | null = null

  if (runtime.credential_mode === 'service_account') {
    credentialId = runtime.credential_id
  } else if (runtime.credential_mode === 'per_team') {
    const teamMap = runtime.team_credentials ?? {}
    if (isPlatformAdmin) {
      credentialId = typeof teamMap[runtime.team_id] === 'string' ? teamMap[runtime.team_id] : null
    } else {
      // Must match the authorized runtime team explicitly; no ambiguity allowed.
      const matchingTeams = principal.teamIds.filter((tid) => tid === runtime.team_id)
      if (matchingTeams.length !== 1) {
        return { ok: false, code: 'missing_credential' }
      }
      credentialId = typeof teamMap[matchingTeams[0]] === 'string' ? teamMap[matchingTeams[0]] : null
    }
  }

  if (!credentialId) {
    return { ok: false, code: 'missing_credential' }
  }

  const credOption = findApprovedCredential(credentialId, runtime.environment, runtime.team_id)
  if (!credOption) {
    return { ok: false, code: 'missing_credential' }
  }

  // Explicitly configured public/no-token AgentOS (only allowed if server config specifies '__public__')
  if (credOption.vaultKvPath === '__public__') {
    return { ok: true, token: null, credentialId }
  }

  if (!getVaultConfig()) {
    // Allow isolated non-Vault unit/contract tests to supply credential map via server env
    const rawMap = process.env.CONTROL_PLANE_TEST_CREDENTIALS?.trim()
    if (rawMap) {
      try {
        const parsed = JSON.parse(rawMap) as Record<string, string>
        if (typeof parsed[credentialId] === 'string' && parsed[credentialId]) {
          return { ok: true, token: parsed[credentialId], credentialId }
        }
      } catch {
        // fall through
      }
    }
    return { ok: false, code: 'missing_credential' }
  }

  const secret = await vaultClient.readKvSecret(credOption.vaultKvPath)
  const token = secret?.token || secret?.security_key || secret?.api_key
  if (!token) {
    return { ok: false, code: 'missing_credential' }
  }
  return { ok: true, token, credentialId }
}

/**
 * MGD-07b: Perform sequential 3-step check (/health, /info, /config).
 * Never runs models or writes. Missing credential skips all 3 steps without calling upstream.
 */
export async function runRuntimeThreeStepCheck(
  runtime: RuntimeRow,
  principal: Principal,
  isPlatformAdmin: boolean
): Promise<RuntimeCheckReport> {
  const checkedAt = new Date().toISOString()
  if (runtime.id === process.env.GW_PROVIDER_RUNTIME_ID?.trim().toLowerCase()) {
    const { manageRuntime } = await import('./gateway')
    const checks: RuntimeCheckStep[] = []
    for (const step of ['health', 'info', 'config'] as const) {
      const { status } = await manageRuntime({
        runtimeId: runtime.id,
        tenantId: runtime.tenant_id ?? '',
        subject: principal.id,
        action: 'probe',
        method: 'GET',
        path: '/' + step
      })
      checks.push({
        step,
        httpStatus: status,
        state: status === 200 ? 'ok' : status === 403 ? 'unauthorized' : 'failed',
        reason: status === 200 ? 'Restricted probe passed.' : 'Restricted probe unavailable.'
      })
    }
    const health = checks.some((c) => c.state === 'unauthorized')
      ? 'unauthorized'
      : checks.every((c) => c.state === 'ok') ? 'available' : 'error'
    return { runtimeId: runtime.id, revision: runtime.revision, checkedAt, health, version: null, checks }
  }
  const ep = findApprovedEndpoint(runtime.endpoint_id, runtime.environment, runtime.team_id)
  if (!ep) {
    return {
      runtimeId: runtime.id,
      revision: runtime.revision,
      checkedAt,
      health: 'error',
      version: null,
      checks: [
        { step: 'health', state: 'skipped', reason: 'Approved destination missing.' },
        { step: 'info', state: 'skipped', reason: 'Skipped.' },
        { step: 'config', state: 'skipped', reason: 'Skipped.' }
      ]
    }
  }

  const cred = await resolveRuntimeCredential(runtime, principal, isPlatformAdmin)
  if (!cred.ok) {
    return {
      runtimeId: runtime.id,
      revision: runtime.revision,
      checkedAt,
      health: 'missing_credential',
      version: null,
      checks: [
        { step: 'health', state: 'skipped', reason: 'No valid service credentials. No upstream request sent.' },
        { step: 'info', state: 'skipped', reason: 'Skipped due to missing credentials.' },
        { step: 'config', state: 'skipped', reason: 'Skipped due to missing credentials.' }
      ]
    }
  }

  const base = ep.baseUrl.replace(/\/+$/, '')
  const checks: RuntimeCheckStep[] = []
  let version: string | null = null

  // Step 1: /health
  try {
    const res = await fetch(`${base}/health`, {
      method: 'GET',
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(8000)
    })
    if (res.ok) {
      checks.push({ step: 'health', state: 'ok', httpStatus: res.status, reason: 'Health check passed.' })
    } else {
      checks.push({ step: 'health', state: 'failed', httpStatus: res.status, reason: `Health check failed (HTTP ${res.status}).` })
      checks.push({ step: 'info', state: 'skipped', reason: 'Skipped after failed health check.' })
      checks.push({ step: 'config', state: 'skipped', reason: 'Skipped after failed health check.' })
      return {
        runtimeId: runtime.id,
        revision: runtime.revision,
        checkedAt,
        health: 'offline',
        version: null,
        checks
      }
    }
  } catch {
    checks.push({ step: 'health', state: 'failed', reason: 'Cannot reach upstream host.' })
    checks.push({ step: 'info', state: 'skipped', reason: 'Skipped because the host is unreachable.' })
    checks.push({ step: 'config', state: 'skipped', reason: 'Skipped because the host is unreachable.' })
    return {
      runtimeId: runtime.id,
      revision: runtime.revision,
      checkedAt,
      health: 'offline',
      version: null,
      checks
    }
  }

  // Step 2: /info
  try {
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (cred.token) headers.Authorization = `Bearer ${cred.token}`
    const res = await fetch(`${base}/info`, {
      method: 'GET',
      headers,
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(8000)
    })
    if (res.ok) {
      const data = (await res.json().catch(() => null)) as { agno_version?: unknown; version?: unknown } | null
      const candidate = data?.agno_version ?? data?.version
      const v = typeof candidate === 'string' && /^[\w.+-]{1,48}$/.test(candidate)
        ? candidate
        : null
      version = v
      checks.push({
        step: 'info',
        state: v ? 'ok' : 'unknown',
        httpStatus: res.status,
        reason: v ? `AgentOS ${v}` : 'Unknown version. The /info response omitted the version.'
      })
    } else {
      checks.push({
        step: 'info',
        state: 'unknown',
        httpStatus: res.status,
        reason: `Could not read version (HTTP ${res.status}).`
      })
    }
  } catch {
    checks.push({ step: 'info', state: 'unknown', reason: 'Could not read version.' })
  }

  // Step 3: /config (requires credential if configured; ONLY /config ok counts as available!)
  try {
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (cred.token) headers.Authorization = `Bearer ${cred.token}`
    const res = await fetch(`${base}/config`, {
      method: 'GET',
      headers,
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(8000)
    })
    if (res.status === 401 || res.status === 403) {
      checks.push({
        step: 'config',
        state: 'unauthorized',
        httpStatus: res.status,
        reason: 'Upstream rejected the service credentials.'
      })
      return {
        runtimeId: runtime.id,
        revision: runtime.revision,
        checkedAt,
        health: 'unauthorized',
        version,
        checks
      }
    }
    if (!res.ok) {
      checks.push({
        step: 'config',
        state: 'failed',
        httpStatus: res.status,
        reason: `Could not read configuration (HTTP ${res.status}).`
      })
      return {
        runtimeId: runtime.id,
        revision: runtime.revision,
        checkedAt,
        health: 'error',
        version,
        checks
      }
    }
    checks.push({ step: 'config', state: 'ok', httpStatus: res.status, reason: 'Configuration loaded.' })
    return {
      runtimeId: runtime.id,
      revision: runtime.revision,
      checkedAt,
      health: 'available',
      version,
      checks
    }
  } catch {
    checks.push({ step: 'config', state: 'failed', reason: 'Configuration request timed out or lost connection.' })
    return {
      runtimeId: runtime.id,
      revision: runtime.revision,
      checkedAt,
      health: 'error',
      version,
      checks
    }
  }
}

export type ProxyRoutePolicy = {
  action: PlatformAction
  sensitiveAny?: SensitiveAction[]
  redactInstructions?: boolean
  redactTracePayloads?: boolean
  sessionScopeCheck?: boolean
}

/**
 * MGD-07: Strict allowlist mapping AgentOS HTTP method + path to platform actions.
 * Unmapped routes are denied by default.
 */
export function mapAgentOSProxyRoute(method: string, path: string[]): ProxyRoutePolicy | null {
  const m = method.toUpperCase()
  const p0 = path[0] ?? ''
  const p2 = path[2] ?? ''
  const p4 = path[4] ?? ''

  if (m === 'GET') {
    if (path.length === 1 && (p0 === 'health' || p0 === 'info' || p0 === 'config' || p0 === 'models' || p0 === 'tools' || p0 === 'metrics' || p0 === 'eval-runs' || p0 === 'registry' || p0 === 'components' || p0 === 'service-accounts')) {
      return { action: 'runtime.read' }
    }
    if (p0 === 'eval-runs' && path.length === 2) {
      return { action: 'runtime.read' }
    }
    if (p0 === 'os' && path[1] === 'metrics' && path.length === 3) {
      return { action: 'runtime.read' }
    }
    if (p0 === 'filesystem' && path.length === 2 && ['entries', 'files', 'search', 'content'].includes(path[1])) {
      return { action: 'runtime.read' }
    }
    if (p0 === 'factory') {
      return { action: 'runtime.read', redactInstructions: path[1] === 'agents' || path[1] === 'teams' }
    }
    if ((p0 === 'agents' || p0 === 'teams') && (path.length === 1 || path.length === 2)) {
      return { action: 'runtime.read', redactInstructions: true }
    }
    if (p0 === 'workflows' && (path.length === 1 || path.length === 2)) {
      return { action: 'runtime.read' }
    }
    if (p0 === 'sessions') {
      return {
        action: 'runtime.read',
        sensitiveAny: ['session.read.own', 'session.read.team', 'session.read.all'],
        sessionScopeCheck: true
      }
    }
    if (p0 === 'traces' || p0 === 'trace_session_stats') {
      return {
        action: 'trace.read',
        redactTracePayloads: true
      }
    }
    if (p0 === 'knowledge') {
      return { action: 'knowledge.read' }
    }
    if (p0 === 'memories' || p0 === 'learnings') {
      return { action: 'memory.read' }
    }
    if (p0 === 'approvals') {
      return { action: 'runtime.read' }
    }
    if (p0 === 'schedules') {
      return { action: 'runtime.read' }
    }
    if (p0 === 'queue' && path.length === 2 && (path[1] === 'stats' || path[1] === 'jobs')) {
      return { action: 'runtime.read' }
    }
    return null
  }

  if (m === 'POST') {
    if (path.length === 3 && (p0 === 'agents' || p0 === 'teams' || p0 === 'workflows') && p2 === 'runs') {
      return { action: 'runtime.run' }
    }
    if (
      path.length === 5 &&
      (p0 === 'agents' || p0 === 'teams' || p0 === 'workflows') &&
      p2 === 'runs' &&
      (p4 === 'continue' || p4 === 'resume')
    ) {
      return { action: 'runtime.run' }
    }
    // Cancellation is deliberately unmapped until the target run's owner can be
    // verified against a trusted upstream source before forwarding the request.
    if (p0 === 'knowledge' && path[1] === 'search') {
      return { action: 'knowledge.read' }
    }
    if (p0 === 'knowledge') {
      return { action: 'knowledge.write' }
    }
    if (p0 === 'approvals') {
      return { action: 'approval.decide' }
    }
    if (p0 === 'schedules') {
      return { action: 'runtime.schedule.manage' }
    }
    if (p0 === 'queue') {
      return { action: 'runtime.queue.manage' }
    }
    return null
  }

  if (m === 'PATCH') {
    if (p0 === 'schedules') return { action: 'runtime.schedule.manage' }
    return null
  }

  if (m === 'DELETE') {
    // Session deletion also needs an explicit delete permission and verified owner.
    if (p0 === 'memories') return { action: 'memory.delete' }
    if (p0 === 'knowledge') return { action: 'knowledge.write' }
    if (p0 === 'schedules') return { action: 'runtime.schedule.manage' }
    if (p0 === 'queue') return { action: 'runtime.queue.manage' }
    return null
  }

  return null
}

/**
 * Redact prompt/instructions fields when user lacks `agent.instructions.read`.
 */
export function redactAgentInstructions(payload: unknown): unknown {
  if (Array.isArray(payload)) {
    return payload.map((item) => redactAgentInstructions(item))
  }
  if (payload && typeof payload === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(payload as Record<string, unknown>)) {
      if (
        k === 'instructions' ||
        k === 'system_message' ||
        k === 'system_prompt' ||
        k === 'additional_context'
      ) {
        out[k] = '[redacted: requires agent.instructions.read]'
      } else {
        out[k] = redactAgentInstructions(v)
      }
    }
    return out
  }
  return payload
}

/**
 * Redact trace span payloads when user lacks `trace.payload.read`.
 */
export function redactTracePayloads(payload: unknown): unknown {
  if (Array.isArray(payload)) {
    return payload.map((item) => redactTracePayloads(item))
  }
  if (payload && typeof payload === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(payload as Record<string, unknown>)) {
      if (k === 'input' || k === 'output' || k === 'attributes' || k === 'events' || k === 'payload') {
        out[k] = '[redacted: requires trace.payload.read]'
      } else if (k === 'data' || k === 'spans' || k === 'children') {
        out[k] = redactTracePayloads(v)
      } else {
        out[k] = v
      }
    }
    return out
  }
  return payload
}
