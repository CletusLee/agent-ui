import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import {
  getAuthProviderKind,
  getAuthzProviderKind,
  getSessionTtlSeconds,
  getTenantRbacMode
} from './config'
import { cpDb } from './db'
import { evaluateTenantRuntimeAuthz, filterRuntimePermissionsByTenantRbac } from './tenantAuthzAdapter'
import { readTenantRoleBinding, readTenantRoleBindingsForUser } from './tenantRoleStore'
import { loadUserTenantIds } from './tenants'
import {
  computeRuntimePermissionsBatch,
  evaluatePolicy,
  getManagedTeamIdsFromBindings,
  isPlatformAdminFromBindings
} from './rbac'
import type {
  AuthProvider,
  AuthzDecision,
  AuthzProvider,
  AuthzResource,
  FixedRole,
  LoginConfig,
  PlatformAction,
  Principal,
  RoleBindingRecord,
  RuntimeEnvironment,
  RuntimePermissionsResult,
  SensitiveAction
} from './types'

export const SESSION_COOKIE_NAME = 'cp_session'

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export function parseCookieHeader(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=')
    if (idx < 0) continue
    const k = part.slice(0, idx).trim()
    if (k === name) return decodeURIComponent(part.slice(idx + 1).trim())
  }
  return null
}

async function loadUserTeamIds(userId: string): Promise<string[]> {
  const res = await cpDb.query<{ team_id: string }>(
    `SELECT team_id FROM cp_team_members WHERE user_id = $1`,
    [userId]
  )
  return res.rows.map((r) => r.team_id)
}

export async function createLocalSession(userId: string): Promise<{
  sessionId: string
  sessionToken: string
  csrfToken: string
  expiresAt: string
}> {
  const sessionId = randomUUID()
  const sessionToken = randomBytes(32).toString('base64url')
  const csrfToken = randomBytes(24).toString('base64url')
  const ttlSec = getSessionTtlSeconds()
  const expiresAt = new Date(Date.now() + ttlSec * 1000).toISOString()

  await cpDb.query(
    `INSERT INTO cp_sessions (id, user_id, token_hash, csrf_token_hash, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [sessionId, userId, sha256Hex(sessionToken), sha256Hex(csrfToken), expiresAt]
  )

  return { sessionId, sessionToken, csrfToken, expiresAt }
}

export async function revokeSessionById(sessionId: string): Promise<void> {
  await cpDb.query(`UPDATE cp_sessions SET revoked_at = NOW() WHERE id = $1 AND revoked_at IS NULL`, [
    sessionId
  ])
}

export async function revokeAllUserSessions(userId: string): Promise<void> {
  await cpDb.query(
    `UPDATE cp_sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId]
  )
}

export class EnterpriseProviderUnavailableError extends Error {
  readonly code = 'enterprise_provider_unavailable'
  readonly status = 503
  constructor(message = 'Enterprise authentication or authorization provider is unavailable.') {
    super(message)
    this.name = 'EnterpriseProviderUnavailableError'
  }
}

export class PostgresAuthProvider implements AuthProvider {
  readonly kind = 'postgres' as const

  isLocalManaged(): boolean {
    return true
  }

  getLoginConfig(): LoginConfig {
    return {
      provider: 'postgres',
      localLoginEnabled: true,
      label: 'Local PostgreSQL authentication'
    }
  }

  async authenticate(request: Request): Promise<Principal | null> {
    const rawToken = parseCookieHeader(request.headers.get('cookie'), SESSION_COOKIE_NAME)
    if (!rawToken) return null
    const tokenHash = sha256Hex(rawToken)

    const res = await cpDb.query<{
      session_id: string
      csrf_token_hash: string
      expires_at: Date | string
      user_id: string
      username: string
      display_name: string
      status: 'active' | 'disabled'
      auth_issuer: string
      auth_subject: string | null
    }>(
      `SELECT s.id AS session_id, s.csrf_token_hash, s.expires_at,
              u.id AS user_id, u.username, u.display_name, u.status, u.auth_issuer, u.auth_subject
       FROM cp_sessions s
       JOIN cp_users u ON u.id = s.user_id
       WHERE s.token_hash = $1
         AND s.revoked_at IS NULL
         AND s.expires_at > NOW()`,
      [tokenHash]
    )

    const row = res.rows[0]
    if (!row || row.status !== 'active') return null

    // Best-effort last_seen update
    void cpDb.query(`UPDATE cp_sessions SET last_seen_at = NOW() WHERE id = $1`, [row.session_id]).catch(() => {})

    const [teamIds, tenantIds] = await Promise.all([
      loadUserTeamIds(row.user_id),
      loadUserTenantIds(row.user_id)
    ])
    return {
      id: row.user_id,
      username: row.username,
      displayName: row.display_name,
      status: row.status,
      issuer: row.auth_issuer,
      subject: row.auth_subject,
      teamIds,
      tenantIds,
      sessionId: row.session_id,
      expiresAt: row.expires_at instanceof Date ? row.expires_at.toISOString() : String(row.expires_at),
      csrfTokenHash: row.csrf_token_hash
    }
  }
}

/**
 * MGD-05: Replaceable Enterprise Auth adapter example/stub for contract testing.
 * Verifies signed server-to-server assertion or external introspect endpoint;
 * NEVER trusts raw browser-supplied identity headers and NEVER falls back to local passwords.
 */
export class EnterpriseStubAuthProvider implements AuthProvider {
  readonly kind = 'enterprise_stub' as const

  isLocalManaged(): boolean {
    return false
  }

  getLoginConfig(): LoginConfig {
    return {
      provider: 'enterprise_stub',
      localLoginEnabled: false,
      ssoLoginUrl: process.env.CONTROL_PLANE_ENTERPRISE_LOGIN_URL?.trim() || '/api/control-plane/v1/auth/sso',
      label: 'Enterprise SSO (pluggable)'
    }
  }

  async authenticate(request: Request): Promise<Principal | null> {
    if (process.env.CONTROL_PLANE_ENTERPRISE_AUTH_UNAVAILABLE === 'true') {
      throw new EnterpriseProviderUnavailableError('Enterprise IdP is currently unavailable.')
    }

    const introspectUrl = process.env.CONTROL_PLANE_ENTERPRISE_AUTH_URL?.trim()
    const sharedSecret = process.env.CONTROL_PLANE_ENTERPRISE_SHARED_SECRET?.trim()

    let issuer: string | null = null
    let subject: string | null = null
    let username: string | null = null
    let displayName: string | null = null

    if (introspectUrl) {
      const assertion = request.headers.get('x-enterprise-assertion') || parseCookieHeader(request.headers.get('cookie'), 'cp_sso_assertion')
      if (!assertion) return null
      try {
        const resp = await fetch(introspectUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ assertion }),
          cache: 'no-store',
          redirect: 'error',
          signal: AbortSignal.timeout(5000)
        })
        if (resp.status === 401 || resp.status === 403) return null
        if (!resp.ok) throw new EnterpriseProviderUnavailableError('Enterprise IdP introspection failed.')
        const data = (await resp.json()) as {
          issuer?: string
          subject?: string
          username?: string
          displayName?: string
        }
        issuer = data.issuer ?? null
        subject = data.subject ?? null
        username = data.username ?? null
        displayName = data.displayName ?? null
      } catch (err) {
        if (err instanceof EnterpriseProviderUnavailableError) throw err
        throw new EnterpriseProviderUnavailableError('Enterprise IdP could not be reached.')
      }
    } else if (sharedSecret) {
      // Signed assertion format: base64url(JSON).hmac_sha256_hex
      const raw =
        request.headers.get('x-enterprise-assertion') ||
        parseCookieHeader(request.headers.get('cookie'), 'cp_sso_assertion')
      if (!raw) return null
      const dot = raw.lastIndexOf('.')
      if (dot <= 0) return null
      const payloadB64 = raw.slice(0, dot)
      const sigHex = raw.slice(dot + 1)
      const expectedHex = createHmac('sha256', sharedSecret).update(payloadB64).digest('hex')
      const a = Buffer.from(sigHex, 'utf8')
      const b = Buffer.from(expectedHex, 'utf8')
      if (a.length !== b.length || !timingSafeEqual(a, b)) return null
      try {
        const data = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
          iss?: string
          sub?: string
          username?: string
          name?: string
          exp?: number
        }
        if (data.exp && Date.now() > data.exp * 1000) return null
        issuer = data.iss ?? null
        subject = data.sub ?? null
        username = data.username ?? null
        displayName = data.name ?? null
      } catch {
        return null
      }
    } else {
      throw new EnterpriseProviderUnavailableError('Enterprise auth provider is not configured.')
    }

    if (!issuer || !subject) return null

    // Map (issuer, subject) to stable local user record in cp_users
    let userRes = await cpDb.query<{
      id: string
      username: string
      display_name: string
      status: 'active' | 'disabled'
      auth_issuer: string
      auth_subject: string | null
    }>(
      `SELECT id, username, display_name, status, auth_issuer, auth_subject
       FROM cp_users
       WHERE auth_issuer = $1 AND auth_subject = $2`,
      [issuer, subject]
    )

    if (!userRes.rows[0] && username) {
      // Provision external user record without local password
      const newId = randomUUID()
      await cpDb.query(
        `INSERT INTO cp_users (id, username, display_name, password_hash, status, auth_issuer, auth_subject)
         VALUES ($1, $2, $3, NULL, 'active', $4, $5)
         ON CONFLICT (auth_issuer, auth_subject) WHERE auth_subject IS NOT NULL DO NOTHING`,
        [newId, username, displayName || username, issuer, subject]
      )
      userRes = await cpDb.query(
        `SELECT id, username, display_name, status, auth_issuer, auth_subject
         FROM cp_users
         WHERE auth_issuer = $1 AND auth_subject = $2`,
        [issuer, subject]
      )
    }

    const row = userRes.rows[0]
    if (!row || row.status !== 'active') return null

    const teamIds = await loadUserTeamIds(row.id)
    const csrfHash = sha256Hex(`enterprise:${row.id}:${issuer}:${subject}`)
    return {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      status: row.status,
      issuer: row.auth_issuer,
      subject: row.auth_subject,
      teamIds,
      sessionId: `ext:${row.id}`,
      expiresAt: new Date(Date.now() + getSessionTtlSeconds() * 1000).toISOString(),
      csrfTokenHash: csrfHash
    }
  }
}

async function loadBindingsForPrincipal(principal: Principal): Promise<RoleBindingRecord[]> {
  const res = await cpDb.query<{
    id: string
    subject_type: 'user' | 'team'
    subject_id: string
    team_id: string | null
    environment: RuntimeEnvironment | null
    runtime_id: string | null
    role: FixedRole
    sensitive_actions: SensitiveAction[]
    revision: number
  }>(
    `SELECT id, subject_type, subject_id, team_id, environment, runtime_id, role, sensitive_actions, revision
     FROM cp_role_bindings
     WHERE (subject_type = 'user' AND subject_id = $1)
        OR (subject_type = 'team' AND subject_id = ANY($2::uuid[]))`,
    [principal.id, principal.teamIds]
  )
  return res.rows.map((r) => ({
    id: r.id,
    subjectType: r.subject_type,
    subjectId: r.subject_id,
    teamId: r.team_id,
    environment: r.environment,
    runtimeId: r.runtime_id,
    role: r.role,
    sensitiveActions: Array.isArray(r.sensitive_actions) ? r.sensitive_actions : [],
    revision: r.revision
  }))
}

export class PostgresAuthzProvider implements AuthzProvider {
  readonly kind = 'postgres' as const

  isLocalManaged(): boolean {
    return true
  }

  async authorize(
    principal: Principal,
    action: PlatformAction,
    resource: AuthzResource
  ): Promise<AuthzDecision> {
    const bindings = await loadBindingsForPrincipal(principal)
    const legacy = evaluatePolicy(principal, bindings, action, resource)
    const mode = getTenantRbacMode()
    if (mode === 'legacy_only' || !action.startsWith('runtime.') || !resource.runtimeId || !resource.environment) {
      return legacy
    }
    const rtRes = await cpDb.query<{ tenant_id: string | null }>(
      `SELECT tenant_id FROM cp_runtimes WHERE id = $1`,
      [resource.runtimeId]
    )
    const ownerTenantId = rtRes.rows[0]?.tenant_id ?? null
    if (!ownerTenantId) {
      return { ...legacy, allow: false, reasonCode: 'runtime_owner_unresolved' }
    }
    const selectedTenantId = resource.tenantId ?? ownerTenantId
    const newBinding = await readTenantRoleBinding(cpDb, selectedTenantId, principal.id)
    const allowed = evaluateTenantRuntimeAuthz({
      userId: principal.id,
      userActive: principal.status === 'active',
      platformAdmin: isPlatformAdminFromBindings(principal, bindings),
      selectedTenantId,
      ownerTenantId,
      environment: resource.environment,
      runtimeId: resource.runtimeId,
      action,
      newBindings: newBinding ? [newBinding] : [],
      legacyAllowed: legacy.allow,
      mode
    })
    return {
      ...legacy,
      allow: allowed,
      reasonCode: allowed ? legacy.reasonCode : `denied_${mode}`
    }
  }

  async getUserSummary(principal: Principal) {
    const bindings = await loadBindingsForPrincipal(principal)
    const isPlatformAdmin = isPlatformAdminFromBindings(principal, bindings)
    const managedTeamIds = getManagedTeamIdsFromBindings(principal, bindings)
    const allowedNav = ['fleet']
    if (isPlatformAdmin || managedTeamIds.length > 0) {
      allowedNav.push('access', 'audit')
    }
    if (isPlatformAdmin) {
      allowedNav.push('services')
    }
    return { isPlatformAdmin, managedTeamIds, allowedNav }
  }

  async getRuntimePermissions(
    principal: Principal,
    runtime: { id: string; teamId: string; environment: RuntimeEnvironment }
  ): Promise<RuntimePermissionsResult> {
    const map = await this.getRuntimePermissionsBatch(principal, [runtime])
    return (
      map.get(runtime.id) ?? {
        effectiveRoles: [],
        allowedActions: [],
        conflict: false,
        restrictionReasons: {}
      }
    )
  }

  async getRuntimePermissionsBatch(
    principal: Principal,
    runtimes: { id: string; teamId: string; environment: RuntimeEnvironment }[]
  ): Promise<Map<string, RuntimePermissionsResult>> {
    if (!runtimes.length) return new Map()
    const bindings = await loadBindingsForPrincipal(principal)
    const legacyMap = computeRuntimePermissionsBatch(principal, bindings, runtimes)
    const mode = getTenantRbacMode()
    if (mode === 'legacy_only') return legacyMap

    const ids = runtimes.map((r) => r.id)
    const [rtRes, newBindings] = await Promise.all([
      cpDb.query<{ id: string; tenant_id: string | null }>(
        `SELECT id::text AS id, tenant_id FROM cp_runtimes WHERE id = ANY($1::uuid[])`,
        [ids]
      ),
      readTenantRoleBindingsForUser(cpDb, principal.id)
    ])
    const ownerById = new Map(rtRes.rows.map((r) => [r.id, r.tenant_id]))
    const isPlatformAdmin = isPlatformAdminFromBindings(principal, bindings)
    const result = new Map<string, RuntimePermissionsResult>()
    for (const rt of runtimes) {
      const legacyResult = legacyMap.get(rt.id)
      if (!legacyResult) continue
      const filtered = filterRuntimePermissionsByTenantRbac({
        mode,
        userId: principal.id,
        userActive: principal.status === 'active',
        platformAdmin: isPlatformAdmin,
        ownerTenantId: ownerById.get(rt.id) ?? null,
        environment: rt.environment,
        runtimeId: rt.id,
        newBindings,
        legacyResult
      })
      result.set(rt.id, {
        ...legacyResult,
        allowedActions: filtered.allowedActions,
        restrictionReasons: filtered.restrictionReasons
      })
    }
    return result
  }
}

/**
 * MGD-05: Replaceable Enterprise Authorization adapter example/stub.
 * Calls external policy server or evaluates configured policy JSON; fail-closed on any error/timeout.
 */
export class EnterpriseStubAuthzProvider implements AuthzProvider {
  readonly kind = 'enterprise_stub' as const

  isLocalManaged(): boolean {
    return false
  }

  private async fetchExternalDecision(
    principal: Principal,
    action: PlatformAction,
    resource: AuthzResource
  ): Promise<AuthzDecision> {
    if (process.env.CONTROL_PLANE_ENTERPRISE_AUTHZ_UNAVAILABLE === 'true') {
      throw new EnterpriseProviderUnavailableError('Enterprise authorization provider is unavailable.')
    }
    const url = process.env.CONTROL_PLANE_ENTERPRISE_AUTHZ_URL?.trim()
    if (url) {
      try {
        const resp = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            principal: {
              id: principal.id,
              username: principal.username,
              issuer: principal.issuer,
              subject: principal.subject,
              teamIds: principal.teamIds
            },
            action,
            resource
          }),
          cache: 'no-store',
          redirect: 'error',
          signal: AbortSignal.timeout(5000)
        })
        if (!resp.ok) throw new EnterpriseProviderUnavailableError('Enterprise policy service error.')
        const data = (await resp.json()) as Partial<AuthzDecision>
        return {
          allow: Boolean(data.allow),
          reasonCode: data.reasonCode || (data.allow ? 'allowed_enterprise' : 'denied_enterprise'),
          conflict: Boolean(data.conflict),
          effectiveRoles: Array.isArray(data.effectiveRoles) ? data.effectiveRoles : [],
          grantedSensitive: Array.isArray(data.grantedSensitive) ? data.grantedSensitive : []
        }
      } catch (err) {
        if (err instanceof EnterpriseProviderUnavailableError) throw err
        throw new EnterpriseProviderUnavailableError('Enterprise authorization endpoint unreachable.')
      }
    }

    // Optional JSON policy map for deterministic contract tests
    const rawPolicy = process.env.CONTROL_PLANE_ENTERPRISE_AUTHZ_POLICY?.trim()
    if (!rawPolicy) {
      throw new EnterpriseProviderUnavailableError('Enterprise authorization provider is not configured.')
    }
    try {
      const parsed = JSON.parse(rawPolicy) as { bindings?: RoleBindingRecord[] }
      const bindings = Array.isArray(parsed.bindings) ? parsed.bindings : []
      return evaluatePolicy(principal, bindings, action, resource)
    } catch {
      throw new EnterpriseProviderUnavailableError('Enterprise authorization policy is invalid.')
    }
  }

  async authorize(
    principal: Principal,
    action: PlatformAction,
    resource: AuthzResource
  ): Promise<AuthzDecision> {
    return this.fetchExternalDecision(principal, action, resource)
  }

  async getUserSummary(principal: Principal) {
    const adminDecision = await this.authorize(principal, 'services.read', { type: 'service' })
    const auditDecision = await this.authorize(principal, 'audit.read', { type: 'audit' })
    const isPlatformAdmin = adminDecision.allow
    const allowedNav = ['fleet']
    if (isPlatformAdmin || auditDecision.allow) {
      allowedNav.push('access', 'audit')
    }
    if (isPlatformAdmin) {
      allowedNav.push('services')
    }
    return {
      isPlatformAdmin,
      managedTeamIds: isPlatformAdmin ? principal.teamIds : [],
      allowedNav
    }
  }

  async getRuntimePermissions(
    principal: Principal,
    runtime: { id: string; teamId: string; environment: RuntimeEnvironment }
  ) {
    const readDec = await this.authorize(principal, 'runtime.read', {
      type: 'runtime',
      id: runtime.id,
      runtimeId: runtime.id,
      teamId: runtime.teamId,
      environment: runtime.environment
    })
    const allowedActions: string[] = []
    const restrictionReasons: Record<string, string> = {}
    const candidates: PlatformAction[] = [
      'runtime.read',
      'runtime.test',
      'runtime.run',
      'runtime.cancel.own',
      'runtime.cancel.team',
      'runtime.schedule.manage',
      'runtime.queue.manage'
    ]
    for (const act of candidates) {
      const d = await this.authorize(principal, act, {
        type: 'runtime',
        id: runtime.id,
        runtimeId: runtime.id,
        teamId: runtime.teamId,
        environment: runtime.environment
      })
      if (d.allow) allowedActions.push(act)
      else restrictionReasons[act] = d.reasonCode
    }
    return {
      effectiveRoles: readDec.effectiveRoles,
      allowedActions,
      conflict: Boolean(readDec.conflict),
      restrictionReasons
    }
  }

  async getRuntimePermissionsBatch(
    principal: Principal,
    runtimes: { id: string; teamId: string; environment: RuntimeEnvironment }[]
  ): Promise<Map<string, RuntimePermissionsResult>> {
    if (!runtimes.length) return new Map()
    if (process.env.CONTROL_PLANE_ENTERPRISE_AUTHZ_UNAVAILABLE === 'true') {
      throw new EnterpriseProviderUnavailableError('Enterprise authorization provider is unavailable.')
    }

    const url = process.env.CONTROL_PLANE_ENTERPRISE_AUTHZ_URL?.trim()
    if (!url) {
      const rawPolicy = process.env.CONTROL_PLANE_ENTERPRISE_AUTHZ_POLICY?.trim()
      if (!rawPolicy) {
        throw new EnterpriseProviderUnavailableError('Enterprise authorization provider is not configured.')
      }
      try {
        const parsed = JSON.parse(rawPolicy) as { bindings?: RoleBindingRecord[] }
        const bindings = Array.isArray(parsed.bindings) ? parsed.bindings : []
        return computeRuntimePermissionsBatch(principal, bindings, runtimes)
      } catch {
        throw new EnterpriseProviderUnavailableError('Enterprise authorization policy is invalid.')
      }
    }

    const result = new Map<string, RuntimePermissionsResult>()
    const concurrency = 6
    let idx = 0
    const worker = async () => {
      while (idx < runtimes.length) {
        const rt = runtimes[idx++]
        const perms = await this.getRuntimePermissions(principal, rt)
        result.set(rt.id, perms)
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, runtimes.length) }, () => worker()))
    return result
  }
}

/**
 * FLT-01: Uses provider's batch method when implemented, falling back to controlled concurrent calls
 * for custom AuthzProvider implementations that omit getRuntimePermissionsBatch.
 */
export async function resolveRuntimePermissionsBatch(
  authz: AuthzProvider,
  principal: Principal,
  runtimes: { id: string; teamId: string; environment: RuntimeEnvironment }[]
): Promise<Map<string, RuntimePermissionsResult>> {
  if (!runtimes.length) return new Map()
  if (typeof authz.getRuntimePermissionsBatch === 'function') {
    return authz.getRuntimePermissionsBatch(principal, runtimes)
  }
  const result = new Map<string, RuntimePermissionsResult>()
  const concurrency = 6
  let idx = 0
  const worker = async () => {
    while (idx < runtimes.length) {
      const rt = runtimes[idx++]
      const perms = await authz.getRuntimePermissions(principal, rt)
      result.set(rt.id, perms)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, runtimes.length) }, () => worker()))
  return result
}

export function getAuthProvider(): AuthProvider {
  return getAuthProviderKind() === 'enterprise_stub'
    ? new EnterpriseStubAuthProvider()
    : new PostgresAuthProvider()
}

export function getAuthzProvider(): AuthzProvider {
  return getAuthzProviderKind() === 'enterprise_stub'
    ? new EnterpriseStubAuthzProvider()
    : new PostgresAuthzProvider()
}
