export const FIXED_ROLES = [
  'platform_admin',
  'team_admin',
  'developer',
  'operator',
  'viewer'
] as const

export type FixedRole = (typeof FIXED_ROLES)[number]

export const DELEGABLE_ROLES: readonly FixedRole[] = ['developer', 'operator', 'viewer']

export const SENSITIVE_ACTIONS = [
  'agent.instructions.read',
  'session.read.own',
  'session.read.team',
  'session.read.all',
  'trace.read',
  'trace.payload.read',
  'knowledge.read',
  'knowledge.write',
  'memory.read',
  'memory.delete',
  'data.export',
  'approval.decide'
] as const

export type SensitiveAction = (typeof SENSITIVE_ACTIONS)[number]

export const BASE_RUNTIME_ACTIONS = [
  'runtime.read',
  'runtime.test',
  'runtime.run',
  'runtime.cancel.own',
  'runtime.cancel.team',
  'runtime.schedule.manage',
  'runtime.queue.manage'
] as const

export type BaseRuntimeAction = (typeof BASE_RUNTIME_ACTIONS)[number]

export type PlatformAdminAction =
  | 'users.read'
  | 'users.write'
  | 'teams.read'
  | 'teams.write'
  | 'team.members.read'
  | 'team.members.write'
  | 'bindings.read'
  | 'bindings.write'
  | 'runtimes.manage'
  | 'services.read'
  | 'audit.read'
  | 'provider.read'
  | 'secret.read'

export type PlatformAction = BaseRuntimeAction | SensitiveAction | PlatformAdminAction

export type RuntimeEnvironment = 'DEV' | 'UAT' | 'PROD'

export const SERVICE_CATEGORIES = [
  'development',
  'knowledge',
  'testing',
  'evaluation',
  'security',
  'operations'
] as const

export type ServiceCategory = (typeof SERVICE_CATEGORIES)[number]

export const CONFIG_RESOURCE_KINDS = [
  'Tenant',
  'Team',
  'RoleBinding',
  'Runtime',
  'SharedService',
  'ServiceSubscription'
] as const

export type ConfigResourceKind = (typeof CONFIG_RESOURCE_KINDS)[number]

export type ConfigSyncState =
  | 'Pending'
  | 'Applying'
  | 'Failed'
  | 'Unknown'
  | 'Drifted'
  | 'Synced'

export type ConfigChangeStatus =
  | 'draft'
  | 'in_review'
  | 'merged'
  | 'applying'
  | 'applied'
  | 'blocked'
  | 'rejected'
  | 'superseded'
  | 'failed'
  | 'withdrawn'

export type ConfigPlanDecision = 'direct' | 'review' | 'blocked' | 'no_change'
export type ConfigChangeIntent = 'save' | 'submit'
export type ConfigChangeDecision = 'approve' | 'reject'

export type TenantQuotaLimits = {
  approvedMaxConcurrentRuns: number
  hardMaxConcurrentRuns: number
}

export type DelegatedTeamAdminScope = {
  teamId: string
  environment: RuntimeEnvironment | null
}

export type TenantSummary = {
  id: string
  orgUnitId: string
  name: string
  isolationMode: 'dedicated_db' | 'dedicated_schema' | 'dedicated_deployment'
  environments: RuntimeEnvironment[]
  quota?: Record<string, number>
}

export type Principal = {
  id: string
  username: string
  displayName: string
  status: 'active' | 'disabled'
  issuer: string
  subject: string | null
  teamIds: string[]
  tenantIds?: string[]
  sessionId: string
  expiresAt: string
  csrfTokenHash: string
}

export type RoleBindingRecord = {
  id: string
  subjectType: 'user' | 'team'
  subjectId: string
  teamId: string | null
  environment: RuntimeEnvironment | null
  runtimeId: string | null
  role: FixedRole
  sensitiveActions: SensitiveAction[]
  revision: number
}

export type AuthzResource = {
  type: 'platform' | 'user' | 'team' | 'binding' | 'runtime' | 'service' | 'audit' | 'provider'
  id?: string
  tenantId?: string | null
  teamId?: string | null
  environment?: RuntimeEnvironment | null
  runtimeId?: string | null
  ownerUserId?: string | null
}

export type AuthzDecision = {
  allow: boolean
  reasonCode: string
  conflict?: boolean
  effectiveRoles: FixedRole[]
  grantedSensitive: SensitiveAction[]
}

export type LoginConfig = {
  provider: 'postgres' | 'enterprise_stub'
  localLoginEnabled: boolean
  ssoLoginUrl?: string
  label: string
}

export interface AuthProvider {
  readonly kind: 'postgres' | 'enterprise_stub'
  isLocalManaged(): boolean
  getLoginConfig(): LoginConfig
  authenticate(request: Request): Promise<Principal | null>
}

export type RuntimePermissionsResult = {
  effectiveRoles: FixedRole[]
  allowedActions: string[]
  conflict: boolean
  restrictionReasons: Record<string, string>
}

export interface AuthzProvider {
  readonly kind: 'postgres' | 'enterprise_stub'
  isLocalManaged(): boolean
  authorize(principal: Principal, action: PlatformAction, resource: AuthzResource): Promise<AuthzDecision>
  getUserSummary(principal: Principal): Promise<{
    isPlatformAdmin: boolean
    managedTeamIds: string[]
    allowedNav: string[]
  }>
  getRuntimePermissions(
    principal: Principal,
    runtime: { id: string; teamId: string; environment: RuntimeEnvironment }
  ): Promise<RuntimePermissionsResult>
  getRuntimePermissionsBatch?(
    principal: Principal,
    runtimes: { id: string; teamId: string; environment: RuntimeEnvironment }[]
  ): Promise<Map<string, RuntimePermissionsResult>>
}
