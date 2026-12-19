/** Phase 2 policy primitive. It is not the active Managed authorization provider. */
export type TenantRole = 'tenant_admin' | 'developer' | 'operator' | 'viewer'
export type TenantRuntimeAction = 'runtime.read' | 'runtime.test' | 'runtime.run' |
  'runtime.cancel.own' | 'runtime.cancel.team' | 'runtime.schedule.manage' | 'runtime.queue.manage'
export type TenantRoleBinding = {
  userId: string
  tenantId: string
  role: TenantRole
  environments: string[]
  runtimeIds?: string[]
}

export function canReadTenantMembers(input: {
  userId: string
  tenantId: string
  userActive: boolean
  platformAdmin: boolean
  tenantEnvironments: string[]
  binding: TenantRoleBinding | null
}): boolean {
  if (!input.userActive || !input.userId || !input.tenantId) return false
  if (input.platformAdmin) return true
  const b = input.binding
  return Boolean(b && b.userId === input.userId && b.tenantId === input.tenantId &&
    b.role === 'tenant_admin' && b.runtimeIds === undefined &&
    input.tenantEnvironments.length > 0 &&
    input.tenantEnvironments.every(environment => b.environments.includes(environment)))
}

const actions: Record<TenantRole, ReadonlySet<TenantRuntimeAction>> = {
  tenant_admin: new Set(['runtime.read', 'runtime.test', 'runtime.run', 'runtime.cancel.own', 'runtime.cancel.team', 'runtime.schedule.manage']),
  developer: new Set(['runtime.read', 'runtime.test', 'runtime.run', 'runtime.cancel.own']),
  operator: new Set(['runtime.read', 'runtime.test', 'runtime.run', 'runtime.cancel.own', 'runtime.cancel.team', 'runtime.schedule.manage', 'runtime.queue.manage']),
  viewer: new Set(['runtime.read'])
}

export function authorizeTenantRuntime(input: {
  userId: string
  userActive: boolean
  selectedTenantId: string
  ownerTenantId: string
  environment: string
  runtimeId: string
  action: string
  platformAdmin: boolean
  bindings: TenantRoleBinding[]
}): boolean {
  const { userId, selectedTenantId, ownerTenantId, environment, runtimeId, action } = input
  if (!input.userActive || !userId || !selectedTenantId || !ownerTenantId || !environment || !runtimeId) return false
  if (selectedTenantId !== ownerTenantId) return false
  const relevant = input.bindings.filter(b => b.userId === userId && b.tenantId === selectedTenantId)
  // Platform management grants only inventory reading and connection testing.
  if (relevant.length > 1) return false
  if (input.platformAdmin && (action === 'runtime.read' || action === 'runtime.test')) return true
  const binding = relevant[0]
  if (!binding || !Object.hasOwn(actions, binding.role) || !Array.isArray(binding.environments) ||
      !binding.environments.includes(environment)) return false
  if (binding.runtimeIds !== undefined &&
      (!Array.isArray(binding.runtimeIds) || !binding.runtimeIds.length || !binding.runtimeIds.includes(runtimeId))) return false
  return actions[binding.role].has(action as TenantRuntimeAction)
}
