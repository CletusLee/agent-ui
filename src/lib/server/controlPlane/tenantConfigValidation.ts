/** Validation for the Phase 2 document shapes. It is not yet wired into plans. */
type Issue = { path: string; code: string }
type ObjectValue = Record<string, unknown>
const roles = new Set(['tenant_admin', 'developer', 'operator', 'viewer'])
const environments = new Set(['DEV', 'UAT', 'PROD'])
const object = (x: unknown): x is ObjectValue => !!x && typeof x === 'object' && !Array.isArray(x)
const identifier = (x: unknown): x is string => typeof x === 'string' && /^[a-z0-9][a-z0-9._-]{1,127}$/i.test(x)

export function validateTenantRoleDocument(value: unknown, runtimeScopes: ReadonlyMap<string, { tenantId: string; environment: string }>): Issue[] {
  const issues: Issue[] = []
  const fail = (path: string, code: string) => issues.push({ path, code })
  if (!object(value)) return [{ path: '$', code: 'invalid_object' }]
  for (const key of Object.keys(value)) if (!['apiVersion', 'kind', 'metadata', 'spec'].includes(key)) fail('$.' + key, 'unknown_field')
  if (value.apiVersion !== 'agent-platform/v1alpha2') fail('$.apiVersion', 'unsupported_version')
  if (value.kind !== 'RoleBinding') fail('$.kind', 'invalid_kind')
  const metadata = value.metadata
  const spec = value.spec
  if (!object(metadata)) fail('$.metadata', 'invalid_object')
  if (!object(spec)) fail('$.spec', 'invalid_object')
  if (!object(metadata) || !object(spec)) return issues
  for (const key of Object.keys(metadata)) if (!['id', 'tenantId'].includes(key)) fail('$.metadata.' + key, 'unknown_field')
  for (const key of Object.keys(spec)) if (!['userId', 'role', 'environments', 'runtimeIds'].includes(key)) fail('$.spec.' + key, 'unknown_field')
  if (!identifier(metadata.id)) fail('$.metadata.id', 'invalid_id')
  if (!identifier(metadata.tenantId)) fail('$.metadata.tenantId', 'invalid_id')
  if (!identifier(spec.userId)) fail('$.spec.userId', 'invalid_id')
  if (typeof spec.role !== 'string' || !roles.has(spec.role)) fail('$.spec.role', 'invalid_role')
  const envs = spec.environments
  if (!Array.isArray(envs) || envs.length === 0 ||
      envs.some(x => typeof x !== 'string' || !environments.has(x)) || new Set(envs).size !== envs.length) {
    fail('$.spec.environments', 'invalid_environments')
  }
  if (spec.runtimeIds !== undefined) {
    const ids = spec.runtimeIds
    if (!Array.isArray(ids) || !ids.length || ids.some(x => !identifier(x)) || new Set(ids).size !== ids.length) {
      fail('$.spec.runtimeIds', 'invalid_runtime_ids')
    } else {
      for (const id of ids) {
        const runtime = runtimeScopes.get(id)
        if (!runtime || runtime.tenantId !== metadata.tenantId || !Array.isArray(envs) || !envs.includes(runtime.environment)) {
          fail('$.spec.runtimeIds', 'runtime_scope_mismatch')
        }
      }
    }
  }
  return issues
}

/**
 * Checks the Phase 2 scope shape and the consumer runtime against a trusted
 * inventory. Publication existence, policy, approval, quota and cycle checks
 * remain the responsibility of the configuration planning transaction.
 */
export function validateTenantSubscriptionDocument(
  value: unknown,
  runtimeScopes: ReadonlyMap<string, { tenantId: string; environment: string }>
): Issue[] {
  const issues: Issue[] = []
  const fail = (path: string, code: string) => issues.push({ path, code })
  if (!object(value)) return [{ path: '$', code: 'invalid_object' }]
  for (const key of Object.keys(value)) if (!['apiVersion', 'kind', 'metadata', 'spec'].includes(key)) fail('$.' + key, 'unknown_field')
  if (value.apiVersion !== 'agent-platform/v1alpha2') fail('$.apiVersion', 'unsupported_version')
  if (value.kind !== 'ServiceSubscription') fail('$.kind', 'invalid_kind')
  const metadata = value.metadata
  const spec = value.spec
  if (!object(metadata)) fail('$.metadata', 'invalid_object')
  if (!object(spec)) fail('$.spec', 'invalid_object')
  if (!object(metadata) || !object(spec)) return issues
  for (const key of Object.keys(metadata)) if (!['id', 'tenantId', 'environment'].includes(key)) fail('$.metadata.' + key, 'unknown_field')
  for (const key of Object.keys(spec)) {
    if (!['providerTenantId', 'publicationId', 'contractVersion', 'scope', 'consumerRuntimeId', 'workflowId', 'stepId',
      'actions', 'maxConcurrentRuns', 'timeoutSeconds', 'expiresAt'].includes(key)) fail('$.spec.' + key, 'unknown_field')
  }
  for (const key of ['id', 'tenantId']) if (!identifier(metadata[key])) fail('$.metadata.' + key, 'invalid_id')
  if (typeof metadata.environment !== 'string' || !environments.has(metadata.environment)) fail('$.metadata.environment', 'invalid_environment')
  for (const key of ['providerTenantId', 'publicationId', 'contractVersion']) if (!identifier(spec[key])) fail('$.spec.' + key, 'invalid_id')
  if (spec.providerTenantId === metadata.tenantId) fail('$.spec.providerTenantId', 'same_tenant')
  const stepFields = ['consumerRuntimeId', 'workflowId', 'stepId']
  if (spec.scope === 'tenant') {
    for (const field of stepFields) if (Object.hasOwn(spec, field)) fail('$.spec.' + field, 'step_field_forbidden')
  } else if (spec.scope === 'step') {
    for (const field of stepFields) if (!identifier(spec[field])) fail('$.spec.' + field, 'invalid_id')
    if (identifier(spec.consumerRuntimeId)) {
      const runtime = runtimeScopes.get(spec.consumerRuntimeId)
      if (!runtime || runtime.tenantId !== metadata.tenantId || runtime.environment !== metadata.environment) {
        fail('$.spec.consumerRuntimeId', 'runtime_scope_mismatch')
      }
    }
  } else {
    fail('$.spec.scope', 'invalid_scope')
  }
  if (!Array.isArray(spec.actions) || spec.actions.length !== 1 || spec.actions[0] !== 'invoke') fail('$.spec.actions', 'invalid_actions')
  for (const field of ['maxConcurrentRuns', 'timeoutSeconds']) {
    if (!Number.isSafeInteger(spec[field]) || Number(spec[field]) < 1) fail('$.spec.' + field, 'invalid_limit')
  }
  if (typeof spec.expiresAt !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(spec.expiresAt) ||
      !Number.isFinite(Date.parse(spec.expiresAt)) ||
      new Date(spec.expiresAt).toISOString().slice(0, 19) !== spec.expiresAt.slice(0, 19)) {
    fail('$.spec.expiresAt', 'invalid_expiry')
  }
  return issues
}
