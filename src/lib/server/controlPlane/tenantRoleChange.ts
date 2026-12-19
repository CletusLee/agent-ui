import type { TenantRoleBinding, TenantRole } from './tenantRolePolicy'

export type TenantRoleRecord = TenantRoleBinding & { id: string; revision: number }
export type TenantRoleChange = {
  op: 'create' | 'update' | 'delete'
  tenantId: string
  actorId: string
  targetUserId: string
  actorActive: boolean
  targetActive: boolean
  platformAdmin: boolean
  actorBinding: TenantRoleRecord | null
  delegatedRoles: TenantRole[]
  tenantEnvironments: string[]
  current: TenantRoleRecord | null
  next: TenantRoleRecord | null
  expectedRevision?: number
  activeAdminCount: number
}

/**
 * Planning helper. The calling transaction must authenticate the actor, load
 * these inputs from trusted storage and repeat the check after locking records.
 */
export function checkTenantRoleChange(change: TenantRoleChange): string[] {
  const errors = new Set<string>()
  const { current, next, actorBinding } = change
  if (!change.actorActive || !change.actorId || !change.tenantId || !change.targetUserId) errors.add('invalid_actor_or_scope')
  if (change.actorId === change.targetUserId) errors.add('self_change_forbidden')
  if (!Number.isSafeInteger(change.activeAdminCount) || change.activeAdminCount < 0) errors.add('admin_count_unavailable')
  if (!change.tenantEnvironments.length || new Set(change.tenantEnvironments).size !== change.tenantEnvironments.length ||
      change.tenantEnvironments.some(env => !['DEV', 'UAT', 'PROD'].includes(env))) errors.add('tenant_environment_invalid')
  if (change.op !== 'delete' && !change.targetActive) errors.add('target_inactive')
  if (change.op === 'create' ? current !== null : current === null) errors.add('target_state_conflict')
  if (change.op === 'delete' ? next !== null : next === null) errors.add('invalid_next_state')
  if (current && (current.tenantId !== change.tenantId || current.userId !== change.targetUserId)) errors.add('current_scope_mismatch')
  if (next && (next.tenantId !== change.tenantId || next.userId !== change.targetUserId)) errors.add('next_scope_mismatch')
  if (current && next && (current.id !== next.id || current.userId !== next.userId || current.tenantId !== next.tenantId)) errors.add('binding_identity_change_forbidden')
  if (current && (!Number.isSafeInteger(change.expectedRevision) || current.revision !== change.expectedRevision)) errors.add('revision_conflict')
  if (next && (!next.id || !['tenant_admin', 'developer', 'operator', 'viewer'].includes(next.role) ||
      !next.environments.length || new Set(next.environments).size !== next.environments.length ||
      next.environments.some(env => !change.tenantEnvironments.includes(env)) ||
      (next.runtimeIds !== undefined && (!next.runtimeIds.length || next.runtimeIds.some(id => !id.trim()) ||
        new Set(next.runtimeIds).size !== next.runtimeIds.length)))) {
    errors.add('invalid_binding')
  }
  if (!change.platformAdmin) {
    if (!actorBinding || actorBinding.userId !== change.actorId || actorBinding.tenantId !== change.tenantId ||
        actorBinding.role !== 'tenant_admin' || actorBinding.runtimeIds !== undefined ||
        !change.tenantEnvironments.every(env => actorBinding.environments.includes(env))) errors.add('insufficient_delegation')
    if (current?.role === 'tenant_admin' || next?.role === 'tenant_admin') errors.add('protected_role_forbidden')
    if (next && !change.delegatedRoles.includes(next.role)) errors.add('role_not_delegable')
  }
  if (current?.role === 'tenant_admin' && next?.role !== 'tenant_admin' && change.activeAdminCount <= 1) {
    errors.add('last_tenant_admin')
  }
  return [...errors].sort()
}
