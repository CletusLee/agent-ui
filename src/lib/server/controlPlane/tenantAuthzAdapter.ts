import { authorizeTenantRuntime, canReadTenantMembers, type TenantRoleBinding } from './tenantRolePolicy'

export type TenantAuthzDecisionInput = {
  userId: string
  userActive: boolean
  platformAdmin: boolean
  selectedTenantId: string
  ownerTenantId: string
  environment: string
  runtimeId: string
  action: string
  /** Single effective binding snapshot from cp_tenant_role_bindings. */
  newBindings: TenantRoleBinding[]
  /** Whether legacy authorization also allows this action during migration. */
  legacyAllowed: boolean
  /**
   * Enforcement mode:
   * - 'legacy_only': legacy remains authoritative (default before TR-08 cutover)
   * - 'dual_intersection': requires BOTH legacyAllowed AND new policy (safe shadow-tightening, never unions!)
   * - 'tenant_rbac_only': uses only the single effective Tenant RoleBinding (post-cutover)
   */
  mode: 'legacy_only' | 'dual_intersection' | 'tenant_rbac_only'
}

/**
 * Evaluates runtime authorization under the configured Phase 2 transition mode.
 * Never unions legacy and new permissions: in dual_intersection mode, both must
 * allow; in tenant_rbac_only mode, only the single effective Tenant RoleBinding
 * decides (platform_admin alone never grants execution).
 */
export function evaluateTenantRuntimeAuthz(input: TenantAuthzDecisionInput): boolean {
  if (!input.userActive || !input.userId || !input.selectedTenantId || !input.ownerTenantId) {
    return false
  }
  if (input.selectedTenantId !== input.ownerTenantId) return false
  if (input.mode === 'legacy_only') return input.legacyAllowed
  const newAllowed = authorizeTenantRuntime({
    userId: input.userId,
    userActive: input.userActive,
    selectedTenantId: input.selectedTenantId,
    ownerTenantId: input.ownerTenantId,
    environment: input.environment,
    runtimeId: input.runtimeId,
    action: input.action,
    platformAdmin: input.platformAdmin,
    bindings: input.newBindings
  })
  if (input.mode === 'dual_intersection') return input.legacyAllowed && newAllowed
  if (input.mode === 'tenant_rbac_only') return newAllowed
  return false
}

export function evaluateTenantMembersReadAuthz(input: {
  userId: string
  userActive: boolean
  platformAdmin: boolean
  tenantId: string
  tenantEnvironments: string[]
  binding: TenantRoleBinding | null
  legacyAllowed: boolean
  mode: 'legacy_only' | 'dual_intersection' | 'tenant_rbac_only'
}): boolean {
  if (!input.userActive || !input.userId || !input.tenantId) return false
  if (input.mode === 'legacy_only') return input.legacyAllowed
  const newAllowed = canReadTenantMembers({
    userId: input.userId,
    tenantId: input.tenantId,
    userActive: input.userActive,
    platformAdmin: input.platformAdmin,
    tenantEnvironments: input.tenantEnvironments,
    binding: input.binding
  })
  if (input.mode === 'dual_intersection') return input.legacyAllowed && newAllowed
  if (input.mode === 'tenant_rbac_only') return newAllowed
  return false
}

const TENANT_RUNTIME_ACTIONS = [
  'runtime.read',
  'runtime.test',
  'runtime.run',
  'runtime.cancel.own',
  'runtime.cancel.team',
  'runtime.schedule.manage',
  'runtime.queue.manage'
] as const

/**
 * Filters a RuntimePermissionsResult using the Phase 2 tenant role model.
 * Keeps legacy permissions intact when mode is 'legacy_only'.
 * In 'dual_intersection', removes any runtime.* action not allowed by BOTH models.
 * In 'tenant_rbac_only', computes runtime.* actions solely from the single
 * effective Tenant RoleBinding (platform_admin alone only gets read + test).
 */
export function filterRuntimePermissionsByTenantRbac(input: {
  mode: 'legacy_only' | 'dual_intersection' | 'tenant_rbac_only'
  userId: string
  userActive: boolean
  platformAdmin: boolean
  ownerTenantId: string | null
  environment: string
  runtimeId: string
  newBindings: TenantRoleBinding[]
  legacyResult: {
    effectiveRoles: string[]
    allowedActions: string[]
    conflict: boolean
    restrictionReasons: Record<string, string>
  }
}) {
  if (input.mode === 'legacy_only') return input.legacyResult
  const restrictionReasons = { ...input.legacyResult.restrictionReasons }
  if (!input.ownerTenantId) {
    const blocked: Record<string, string> = { ...restrictionReasons }
    for (const action of TENANT_RUNTIME_ACTIONS) {
      blocked[action] = 'runtime_owner_unresolved'
    }
    return {
      ...input.legacyResult,
      allowedActions: [],
      restrictionReasons: blocked
    }
  }
  const tenantBindings = input.newBindings.filter(b => b.tenantId === input.ownerTenantId)
  const legacySet = new Set(input.legacyResult.allowedActions)
  const allowedActions: string[] = []
  for (const action of TENANT_RUNTIME_ACTIONS) {
    const ok = evaluateTenantRuntimeAuthz({
      userId: input.userId,
      userActive: input.userActive,
      platformAdmin: input.platformAdmin,
      selectedTenantId: input.ownerTenantId,
      ownerTenantId: input.ownerTenantId,
      environment: input.environment,
      runtimeId: input.runtimeId,
      action,
      newBindings: tenantBindings,
      legacyAllowed: legacySet.has(action),
      mode: input.mode
    })
    if (ok) {
      allowedActions.push(action)
      delete restrictionReasons[action]
    } else if (legacySet.has(action) || input.mode === 'tenant_rbac_only') {
      restrictionReasons[action] = `denied_${input.mode}`
    }
  }
  return {
    ...input.legacyResult,
    allowedActions,
    restrictionReasons
  }
}
