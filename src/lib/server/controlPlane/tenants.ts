import { getConfigManagementMode, isMultiTenantEnabled } from './config'
import { cpDb } from './db'
import { cpError } from './http'
import type { Principal, RuntimeEnvironment, TenantSummary } from './types'

export async function loadUserTenantIds(userId: string): Promise<string[]> {
  try {
    const res = await cpDb.query<{ tenant_id: string }>(
      `SELECT m.tenant_id
       FROM cp_tenant_members m
       JOIN cp_tenants t ON t.id = m.tenant_id
       WHERE m.user_id = $1 AND t.status = 'active'
       ORDER BY m.tenant_id`,
      [userId]
    )
    return res.rows.map((r) => r.tenant_id)
  } catch (err) {
    // Graceful fallback if migration 0003 has not been applied on a legacy MGD database
    if (err && typeof err === 'object' && (err as { code?: string }).code === '42P01') {
      return []
    }
    throw err
  }
}

export async function loadUserTenants(userId: string): Promise<TenantSummary[]> {
  const res = await cpDb.query<{
    id: string
    org_unit_id: string
    name: string
    isolation_mode: 'dedicated_db' | 'dedicated_schema' | 'dedicated_deployment'
    environments: RuntimeEnvironment[]
    quota: Record<string, number>
  }>(
    `SELECT t.id, t.org_unit_id, t.name, t.isolation_mode, t.environments, t.quota
     FROM cp_tenants t
     JOIN cp_tenant_members m ON m.tenant_id = t.id
     WHERE m.user_id = $1 AND t.status = 'active'
     ORDER BY t.name, t.id`,
    [userId]
  )
  return res.rows.map((r) => ({
    id: r.id,
    orgUnitId: r.org_unit_id,
    name: r.name,
    isolationMode: r.isolation_mode,
    environments: r.environments,
    quota: r.quota ?? {}
  }))
}

export type TenantScopeResult =
  | { ok: true; tenantId: string | null }
  | { ok: false; response: Response }

/**
 * HYB-01: Enforce X-Tenant-Id selector and strict tenant membership verification.
 * Never trusts client-supplied user_id or teamId; org hierarchy does NOT inherit access.
 * In legacy (non-multi-tenant) mode without pathTenantId, returns tenantId: null cleanly.
 */
export async function requireTenantScope(
  request: Request,
  principal: Principal,
  requestId: string,
  options: { pathTenantId?: string; required?: boolean } = {}
): Promise<TenantScopeResult> {
  const multiTenant = isMultiTenantEnabled()
  const pathTenantId = options.pathTenantId?.trim() || null
  const headerTenantId = request.headers.get('x-tenant-id')?.trim() || null

  if (!multiTenant && !pathTenantId && !options.required) {
    return { ok: true, tenantId: null }
  }

  // When multi-tenant or tenant-scoped route is active, X-Tenant-Id is required and must match path
  if (!headerTenantId) {
    return {
      ok: false,
      response: cpError(400, 'tenant_header_required', requestId, {
        message: 'X-Tenant-Id header is required in multi-tenant mode.'
      })
    }
  }

  if (pathTenantId && headerTenantId !== pathTenantId) {
    return {
      ok: false,
      response: cpError(400, 'tenant_scope_mismatch', requestId, {
        message: 'Path tenantId and X-Tenant-Id header must match.'
      })
    }
  }

  const targetTenantId = pathTenantId ?? headerTenantId
  const userTenants = principal.tenantIds ?? (await loadUserTenantIds(principal.id))
  if (!userTenants.includes(targetTenantId)) {
    return {
      ok: false,
      response: cpError(403, 'tenant_access_denied', requestId)
    }
  }

  return { ok: true, tenantId: targetTenantId }
}

/**
 * CFG-02 / CFG-09: Block direct legacy configuration writes when GitOps or Versioned config mode is enabled.
 * MUST be called AFTER authentication & authorization checks so unauthorized callers still get 401/403.
 */
export function guardLegacyConfigWrite(
  requestId: string,
  proposalEndpoint: string
): Response | null {
  const mode = getConfigManagementMode()
  if (mode === 'legacy') return null
  if (mode === 'versioned') {
    return cpError(409, 'config_managed_by_platform', requestId, {
      proposalEndpoint,
      message: 'Configuration is managed by versioned platform config; use plans/changes instead of direct legacy writes.'
    })
  }
  return cpError(409, 'config_managed_by_git', requestId, {
    proposalEndpoint,
    message: 'Configuration is managed by GitOps; submit a change proposal instead of writing directly.'
  })
}
