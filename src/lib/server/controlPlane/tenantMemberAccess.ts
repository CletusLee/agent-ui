import { getTenantRbacMode } from './config'
import { cpDb } from './db'
import { cpError } from './http'
import { loadActorAuthzContext } from './configStore'
import { evaluateTenantMembersReadAuthz } from './tenantAuthzAdapter'
import { readTenantRoleBinding } from './tenantRoleStore'
import { requireTenantScope } from './tenants'
import type { AuthzProvider, Principal } from './types'

/**
 * Authorizes tenant member queries. During migration (legacy_only or dual_intersection)
 * non-platform admins must pass BOTH legacy full-team delegation AND the new
 * cp_tenant_role_bindings tenant_admin scope. Only tenant_rbac_only drops the legacy check.
 */
export async function authorizeTenantMembers(
  request: Request,
  requestId: string,
  tenantId: string,
  principal: Principal,
  authz: AuthzProvider
): Promise<Response | null> {
  if (!tenantId || request.headers.get('x-tenant-id') !== tenantId) {
    return cpError(400, 'tenant_scope_mismatch', requestId)
  }
  const mode = getTenantRbacMode()
  const effectiveMode = mode === 'tenant_rbac_only' ? 'tenant_rbac_only' : 'dual_intersection'
  const summary = await authz.getUserSummary(principal)
  if (!summary.isPlatformAdmin) {
    if (!authz.isLocalManaged()) return cpError(403, 'tenant_members_forbidden', requestId)
    const scope = await requireTenantScope(request, principal, requestId, { pathTenantId: tenantId, required: true })
    if (!scope.ok) return scope.response
  }
  const tenant = await cpDb.query<{ environments: string[] }>(
    "SELECT environments FROM cp_tenants WHERE id = $1 AND status = 'active'", [tenantId]
  )
  if (!tenant.rows[0]) return cpError(404, 'tenant_not_found', requestId)
  const binding = summary.isPlatformAdmin ? null : await readTenantRoleBinding(cpDb, tenantId, principal.id)

  let legacyAllowed = summary.isPlatformAdmin
  if (!summary.isPlatformAdmin && effectiveMode === 'dual_intersection') {
    const legacy = await loadActorAuthzContext(principal.id)
    const fullTeams = legacy?.managedScopes.filter(scope => scope.environment === null).map(scope => scope.teamId) ?? []
    if (!fullTeams.length) return cpError(403, 'tenant_members_forbidden', requestId)
    const delegated = await cpDb.query<{ complete: boolean }>(
      `SELECT
         EXISTS (SELECT 1 FROM cp_teams WHERE tenant_id = $1)
         AND NOT EXISTS (SELECT 1 FROM cp_teams WHERE tenant_id = $1 AND NOT (id = ANY($2::uuid[])))
         AND NOT EXISTS (
           SELECT 1 FROM cp_tenant_role_bindings b
           WHERE b.tenant_id = $1 AND NOT EXISTS (
             SELECT 1 FROM cp_team_members tm
             JOIN cp_teams t ON t.id = tm.team_id
             WHERE tm.user_id = b.user_id AND t.tenant_id = $1 AND t.id = ANY($2::uuid[])
           )
         ) AS complete`,
      [tenantId, fullTeams]
    )
    legacyAllowed = Boolean(delegated.rows[0]?.complete)
  }

  if (!evaluateTenantMembersReadAuthz({
    userId: principal.id,
    userActive: principal.status === 'active',
    platformAdmin: summary.isPlatformAdmin,
    tenantId,
    tenantEnvironments: tenant.rows[0].environments,
    binding,
    legacyAllowed,
    mode: effectiveMode
  })) {
    return cpError(403, 'tenant_members_forbidden', requestId)
  }
  return null
}
