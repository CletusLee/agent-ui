import {
  BASE_RUNTIME_ACTIONS,
  DELEGABLE_ROLES,
  FIXED_ROLES,
  SENSITIVE_ACTIONS,
  type AuthzDecision,
  type AuthzResource,
  type BaseRuntimeAction,
  type DelegatedTeamAdminScope,
  type FixedRole,
  type PlatformAction,
  type Principal,
  type RoleBindingRecord,
  type RuntimeEnvironment,
  type RuntimePermissionsResult,
  type SensitiveAction
} from './types'

const SENSITIVE_SET = new Set<string>(SENSITIVE_ACTIONS)
const FIXED_ROLE_SET = new Set<string>(FIXED_ROLES)
const DELEGABLE_ROLE_SET = new Set<string>(DELEGABLE_ROLES)

export function isFixedRole(value: unknown): value is FixedRole {
  return typeof value === 'string' && FIXED_ROLE_SET.has(value)
}

export function isDelegableRole(value: unknown): value is FixedRole {
  return typeof value === 'string' && DELEGABLE_ROLE_SET.has(value)
}

export function isSensitiveAction(value: unknown): value is SensitiveAction {
  return typeof value === 'string' && SENSITIVE_SET.has(value)
}

/**
 * MGD-05a: Exact 5-role capability matrix for runtime operations.
 * Note: Platform Admin has NO default execute/cancel permissions.
 */
const ROLE_RUNTIME_ACTIONS: Record<FixedRole, ReadonlySet<BaseRuntimeAction>> = {
  platform_admin: new Set<BaseRuntimeAction>(['runtime.read', 'runtime.test']),
  team_admin: new Set<BaseRuntimeAction>([
    'runtime.read',
    'runtime.test',
    'runtime.run',
    'runtime.cancel.own',
    'runtime.cancel.team',
    'runtime.schedule.manage'
  ]),
  developer: new Set<BaseRuntimeAction>([
    'runtime.read',
    'runtime.test',
    'runtime.run',
    'runtime.cancel.own'
  ]),
  operator: new Set<BaseRuntimeAction>([
    'runtime.read',
    'runtime.test',
    'runtime.run',
    'runtime.cancel.own',
    'runtime.cancel.team',
    'runtime.schedule.manage',
    'runtime.queue.manage'
  ]),
  viewer: new Set<BaseRuntimeAction>(['runtime.read'])
}

function bindingAppliesToPrincipal(binding: RoleBindingRecord, principal: Principal): boolean {
  if (binding.subjectType === 'user') {
    if (binding.subjectId !== principal.id) return false
  } else if (binding.subjectType === 'team') {
    if (!principal.teamIds.includes(binding.subjectId)) return false
  } else {
    return false
  }

  // MGD-05b: Removing a user from a team immediately invalidates team-scoped bindings for that team,
  // except platform-wide platform_admin bindings (teamId === null).
  if (binding.teamId !== null && binding.role !== 'platform_admin') {
    if (!principal.teamIds.includes(binding.teamId)) return false
  }
  return true
}

function bindingSpecificity(binding: RoleBindingRecord): number {
  if (binding.runtimeId) return 3
  if (binding.environment && binding.teamId) return 2
  if (binding.teamId || binding.environment) return 1
  return 0
}

export function isPlatformAdminFromBindings(
  principal: Principal,
  bindings: RoleBindingRecord[]
): boolean {
  return bindings.some(
    (b) =>
      bindingAppliesToPrincipal(b, principal) &&
      b.role === 'platform_admin' &&
      b.teamId === null &&
      b.environment === null &&
      b.runtimeId === null
  )
}

export function getDelegatedTeamAdminScopes(
  principal: Principal,
  bindings: RoleBindingRecord[]
): DelegatedTeamAdminScope[] {
  const seen = new Set<string>()
  const scopes: DelegatedTeamAdminScope[] = []
  for (const b of bindings) {
    if (!bindingAppliesToPrincipal(b, principal)) continue
    if (b.role === 'team_admin' && b.teamId && b.runtimeId === null) {
      const key = `${b.teamId}:${b.environment ?? '*'}`
      if (!seen.has(key)) {
        seen.add(key)
        scopes.push({ teamId: b.teamId, environment: b.environment })
      }
    }
  }
  return scopes
}

export function canManageTeamInScope(
  principal: Principal,
  bindings: RoleBindingRecord[],
  scope: { teamId: string; environment?: RuntimeEnvironment | null }
): boolean {
  if (principal.status !== 'active') return false
  if (isPlatformAdminFromBindings(principal, bindings)) return true
  const delegated = getDelegatedTeamAdminScopes(principal, bindings)
  return delegated.some((s) => {
    if (s.teamId !== scope.teamId) return false
    if (s.environment === null) return true
    if (!scope.environment) return false
    return s.environment === scope.environment
  })
}

export function getManagedTeamIdsFromBindings(
  principal: Principal,
  bindings: RoleBindingRecord[]
): string[] {
  const teams = new Set<string>()
  for (const s of getDelegatedTeamAdminScopes(principal, bindings)) {
    teams.add(s.teamId)
  }
  return [...teams]
}

export function resolveRuntimeScopeBindings(
  principal: Principal,
  bindings: RoleBindingRecord[],
  scope: { teamId: string; environment: RuntimeEnvironment; runtimeId: string }
): {
  effectiveRoles: FixedRole[]
  grantedSensitive: SensitiveAction[]
  conflict: boolean
} {
  const matching = bindings.filter((b) => {
    if (!bindingAppliesToPrincipal(b, principal)) return false
    // Every specified dimension on a binding MUST match.
    if (b.teamId !== null && b.teamId !== scope.teamId) return false
    if (b.environment !== null && b.environment !== scope.environment) return false
    if (b.runtimeId !== null && b.runtimeId !== scope.runtimeId) return false
    return true
  })

  if (!matching.length) {
    return { effectiveRoles: [], grantedSensitive: [], conflict: false }
  }

  // Separate platform_admin global bindings from team/env/runtime scoped bindings.
  // A user who is Platform Admin can also hold an explicit Developer/Operator binding for a runtime.
  const hasGlobalAdmin = matching.some(
    (b) => b.role === 'platform_admin' && b.teamId === null && b.environment === null && b.runtimeId === null
  )
  const scopedBindings = matching.filter(
    (b) => !(b.role === 'platform_admin' && b.teamId === null && b.environment === null && b.runtimeId === null)
  )

  const roles = new Set<FixedRole>()
  let conflict = false

  if (hasGlobalAdmin) {
    roles.add('platform_admin')
  }

  if (scopedBindings.length) {
    // Runtime-specific override (specificity 3) overrides broader team/env default roles for that team.
    const maxSpec = Math.max(...scopedBindings.map(bindingSpecificity))
    const topBindings = scopedBindings.filter((b) => bindingSpecificity(b) === maxSpec)
    const distinctTopRoles = new Set<FixedRole>(topBindings.map((b) => b.role))

    // MGD-05b: Contradictory roles at the exact same specificity level without clear override -> conflict!
    if (distinctTopRoles.size > 1) {
      conflict = true
    } else {
      for (const r of distinctTopRoles) roles.add(r)
    }
  }

  // Sensitive actions: explicit grants from any matching binding in the same scope
  // (if runtime override exists, use grants from matching bindings at the same or matching runtime scope).
  const sensitive = new Set<SensitiveAction>()
  if (!conflict) {
    for (const b of matching) {
      for (const act of b.sensitiveActions) {
        if (isSensitiveAction(act)) sensitive.add(act)
      }
    }
  }

  return {
    effectiveRoles: [...roles],
    grantedSensitive: [...sensitive],
    conflict
  }
}

export function evaluatePolicy(
  principal: Principal,
  bindings: RoleBindingRecord[],
  action: PlatformAction,
  resource: AuthzResource
): AuthzDecision {
  if (principal.status !== 'active') {
    return { allow: false, reasonCode: 'account_disabled', effectiveRoles: [], grantedSensitive: [] }
  }

  // MGD-05a: Nobody may read plaintext secrets via API.
  if (action === 'secret.read') {
    return { allow: false, reasonCode: 'secret_read_forbidden', effectiveRoles: [], grantedSensitive: [] }
  }

  const isAdmin = isPlatformAdminFromBindings(principal, bindings)
  const managedTeams = getManagedTeamIdsFromBindings(principal, bindings)

  // Platform-level admin actions
  if (
    action === 'services.read' ||
    action === 'runtimes.manage' ||
    action === 'teams.write' ||
    action === 'users.write'
  ) {
    return {
      allow: isAdmin,
      reasonCode: isAdmin ? 'allowed_platform_admin' : 'forbidden_platform_admin_required',
      effectiveRoles: isAdmin ? ['platform_admin'] : [],
      grantedSensitive: []
    }
  }

  if (action === 'users.read' || action === 'teams.read') {
    const ok = isAdmin || managedTeams.length > 0
    return {
      allow: ok,
      reasonCode: ok ? 'allowed' : 'forbidden',
      effectiveRoles: isAdmin ? ['platform_admin'] : managedTeams.length ? ['team_admin'] : [],
      grantedSensitive: []
    }
  }

  if (action === 'audit.read') {
    const ok = isAdmin || managedTeams.length > 0
    return {
      allow: ok,
      reasonCode: ok ? 'allowed' : 'forbidden',
      effectiveRoles: isAdmin ? ['platform_admin'] : managedTeams.length ? ['team_admin'] : [],
      grantedSensitive: []
    }
  }

  if (
    action === 'team.members.read' ||
    action === 'team.members.write' ||
    action === 'bindings.read' ||
    action === 'bindings.write'
  ) {
    if (isAdmin) {
      return { allow: true, reasonCode: 'allowed_platform_admin', effectiveRoles: ['platform_admin'], grantedSensitive: [] }
    }
    if (
      resource.teamId &&
      canManageTeamInScope(principal, bindings, {
        teamId: resource.teamId,
        environment: resource.environment ?? null
      })
    ) {
      return { allow: true, reasonCode: 'allowed_team_admin', effectiveRoles: ['team_admin'], grantedSensitive: [] }
    }
    return { allow: false, reasonCode: 'forbidden_team_scope', effectiveRoles: [], grantedSensitive: [] }
  }

  // Runtime-scoped actions & sensitive actions
  if (!resource.teamId || !resource.environment || !resource.runtimeId) {
    // Provider read without runtime requires at least active user + admin/team scope
    if (action === 'provider.read') {
      const ok = isAdmin || principal.teamIds.length > 0
      return {
        allow: ok,
        reasonCode: ok ? 'allowed' : 'forbidden',
        effectiveRoles: isAdmin ? ['platform_admin'] : [],
        grantedSensitive: []
      }
    }
    return { allow: false, reasonCode: 'missing_resource_scope', effectiveRoles: [], grantedSensitive: [] }
  }

  const resolved = resolveRuntimeScopeBindings(principal, bindings, {
    teamId: resource.teamId,
    environment: resource.environment,
    runtimeId: resource.runtimeId
  })

  if (resolved.conflict) {
    return {
      allow: false,
      reasonCode: 'role_binding_conflict',
      conflict: true,
      effectiveRoles: resolved.effectiveRoles,
      grantedSensitive: []
    }
  }

  if (!resolved.effectiveRoles.length) {
    return {
      allow: false,
      reasonCode: 'no_matching_binding',
      effectiveRoles: [],
      grantedSensitive: []
    }
  }

  if (isSensitiveAction(action)) {
    const granted = resolved.grantedSensitive.includes(action)
    return {
      allow: granted,
      reasonCode: granted ? 'allowed_sensitive_grant' : 'sensitive_action_denied',
      effectiveRoles: resolved.effectiveRoles,
      grantedSensitive: resolved.grantedSensitive
    }
  }

  if (action === 'provider.read') {
    const canRead = resolved.effectiveRoles.some((r) => ROLE_RUNTIME_ACTIONS[r].has('runtime.read'))
    return {
      allow: canRead,
      reasonCode: canRead ? 'allowed' : 'forbidden',
      effectiveRoles: resolved.effectiveRoles,
      grantedSensitive: resolved.grantedSensitive
    }
  }

  // Base runtime actions
  if ((BASE_RUNTIME_ACTIONS as readonly string[]).includes(action)) {
    const baseAction = action as BaseRuntimeAction
    if (baseAction === 'runtime.cancel.own') {
      // Must have cancel.own (or cancel.team) AND be the owner if ownerUserId is provided
      const canCancelTeam = resolved.effectiveRoles.some((r) =>
        ROLE_RUNTIME_ACTIONS[r].has('runtime.cancel.team')
      )
      if (canCancelTeam) {
        return {
          allow: true,
          reasonCode: 'allowed_cancel_team',
          effectiveRoles: resolved.effectiveRoles,
          grantedSensitive: resolved.grantedSensitive
        }
      }
      const canCancelOwn = resolved.effectiveRoles.some((r) =>
        ROLE_RUNTIME_ACTIONS[r].has('runtime.cancel.own')
      )
      if (!canCancelOwn) {
        return {
          allow: false,
          reasonCode: 'role_lacks_cancel',
          effectiveRoles: resolved.effectiveRoles,
          grantedSensitive: resolved.grantedSensitive
        }
      }
      if (resource.ownerUserId && resource.ownerUserId !== principal.id) {
        return {
          allow: false,
          reasonCode: 'cannot_cancel_other_users_run',
          effectiveRoles: resolved.effectiveRoles,
          grantedSensitive: resolved.grantedSensitive
        }
      }
      return {
        allow: true,
        reasonCode: 'allowed_cancel_own',
        effectiveRoles: resolved.effectiveRoles,
        grantedSensitive: resolved.grantedSensitive
      }
    }

    const ok = resolved.effectiveRoles.some((r) => ROLE_RUNTIME_ACTIONS[r].has(baseAction))
    return {
      allow: ok,
      reasonCode: ok ? 'allowed' : 'role_action_denied',
      effectiveRoles: resolved.effectiveRoles,
      grantedSensitive: resolved.grantedSensitive
    }
  }

  return {
    allow: false,
    reasonCode: 'unknown_action_denied',
    effectiveRoles: resolved.effectiveRoles,
    grantedSensitive: resolved.grantedSensitive
  }
}

export function computeRuntimePermissions(
  principal: Principal,
  bindings: RoleBindingRecord[],
  runtime: { id: string; teamId: string; environment: RuntimeEnvironment }
): RuntimePermissionsResult {
  const resolved = resolveRuntimeScopeBindings(principal, bindings, {
    teamId: runtime.teamId,
    environment: runtime.environment,
    runtimeId: runtime.id
  })

  const allowedActions: string[] = []
  const restrictionReasons: Record<string, string> = {}

  const allActions: (BaseRuntimeAction | SensitiveAction)[] = [
    ...BASE_RUNTIME_ACTIONS,
    ...SENSITIVE_ACTIONS
  ]

  if (principal.status !== 'active') {
    for (const act of allActions) {
      restrictionReasons[act] = 'account_disabled'
    }
    return {
      effectiveRoles: resolved.effectiveRoles,
      allowedActions,
      conflict: resolved.conflict,
      restrictionReasons
    }
  }

  if (resolved.conflict) {
    for (const act of allActions) {
      restrictionReasons[act] = 'role_binding_conflict'
    }
    return {
      effectiveRoles: resolved.effectiveRoles,
      allowedActions,
      conflict: true,
      restrictionReasons
    }
  }

  if (!resolved.effectiveRoles.length) {
    for (const act of allActions) {
      restrictionReasons[act] = 'no_matching_binding'
    }
    return {
      effectiveRoles: [],
      allowedActions,
      conflict: false,
      restrictionReasons
    }
  }

  const canCancelTeam = resolved.effectiveRoles.some((r) =>
    ROLE_RUNTIME_ACTIONS[r].has('runtime.cancel.team')
  )
  const canCancelOwn = resolved.effectiveRoles.some((r) =>
    ROLE_RUNTIME_ACTIONS[r].has('runtime.cancel.own')
  )
  const grantedSensitiveSet = new Set<SensitiveAction>(resolved.grantedSensitive)

  for (const act of BASE_RUNTIME_ACTIONS) {
    if (act === 'runtime.cancel.own') {
      if (canCancelTeam || canCancelOwn) {
        allowedActions.push(act)
      } else {
        restrictionReasons[act] = 'role_lacks_cancel'
      }
      continue
    }
    const ok = resolved.effectiveRoles.some((r) => ROLE_RUNTIME_ACTIONS[r].has(act))
    if (ok) {
      allowedActions.push(act)
    } else {
      restrictionReasons[act] = 'role_action_denied'
    }
  }

  for (const act of SENSITIVE_ACTIONS) {
    if (grantedSensitiveSet.has(act)) {
      allowedActions.push(act)
    } else {
      restrictionReasons[act] = 'sensitive_action_denied'
    }
  }

  return {
    effectiveRoles: resolved.effectiveRoles,
    allowedActions,
    conflict: resolved.conflict,
    restrictionReasons
  }
}

/**
 * FLT-01: Batch evaluate permissions for many runtimes in memory using a single pre-loaded binding set.
 */
export function computeRuntimePermissionsBatch(
  principal: Principal,
  bindings: RoleBindingRecord[],
  runtimes: { id: string; teamId: string; environment: RuntimeEnvironment }[]
): Map<string, RuntimePermissionsResult> {
  const result = new Map<string, RuntimePermissionsResult>()
  if (!runtimes.length) return result
  const applicableBindings = bindings.filter((b) => bindingAppliesToPrincipal(b, principal))
  for (const rt of runtimes) {
    result.set(rt.id, computeRuntimePermissions(principal, applicableBindings, rt))
  }
  return result
}
