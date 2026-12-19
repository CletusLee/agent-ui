/**
 * Read-only comparison for an explicitly prepared tenant migration inventory.
 * This module never infers membership or ownership from names and never writes
 * bindings. Callers must collect a complete, authorized snapshot beforehand.
 */
export type Access = {
  userId: string
  tenantId: string
  environment: string
  resourceId: string
  action: string
}

export type MigrationInventory = {
  snapshotId: string
  complete: boolean
  runtimes: Array<{
    id: string
    tenantId: string | null
    credentialMode: string
    mappedCredentialId?: string | null
  }>
  bindings: Array<{
    id: string
    userId: string | null
    tenantId: string | null
    role: string
    runtimeId: string | null
  }>
  legacyAccess: Access[]
  proposedAccess: Access[]
}

export type MigrationIssue = {
  code: string
  resourceId?: string
  userId?: string
  tenantId?: string
}

function accessKey(a: Access): string {
  return JSON.stringify([a.userId, a.tenantId, a.environment, a.resourceId, a.action])
}

function validAccess(a: Access): boolean {
  return [a.userId, a.tenantId, a.environment, a.resourceId, a.action]
    .every(value => typeof value === 'string' && value.trim().length > 0)
}

export function preflightTenantMigration(inventory: MigrationInventory) {
  const issues: MigrationIssue[] = []
  if (!inventory.complete || !inventory.snapshotId?.trim()) {
    issues.push({ code: 'incomplete_inventory' })
  }
  const ids = new Set<string>()
  const runtimeOwners = new Map<string, string | null>()
  for (const runtime of inventory.runtimes) {
    if (!runtime.id?.trim() || ids.has(runtime.id)) {
      issues.push({ code: 'invalid_or_duplicate_runtime', resourceId: runtime.id })
    }
    ids.add(runtime.id)
    runtimeOwners.set(runtime.id, runtime.tenantId)
    if (!runtime.tenantId?.trim()) issues.push({ code: 'runtime_owner_unresolved', resourceId: runtime.id })
    if (runtime.credentialMode === 'per_team') {
      issues.push({ code: 'legacy_credential_requires_review', resourceId: runtime.id })
    } else if (runtime.credentialMode !== 'service_account' && runtime.credentialMode !== 'per_tenant') {
      issues.push({ code: 'unknown_credential_mode', resourceId: runtime.id })
    }
    if (!runtime.mappedCredentialId?.trim()) {
      issues.push({ code: 'credential_mapping_unresolved', resourceId: runtime.id })
    }
  }
  const groups = new Map<string, typeof inventory.bindings>()
  const bindingIds = new Set<string>()
  for (const binding of inventory.bindings) {
    if (!binding.id?.trim() || bindingIds.has(binding.id)) {
      issues.push({ code: 'invalid_or_duplicate_binding', resourceId: binding.id })
    }
    bindingIds.add(binding.id)
    if (!binding.userId?.trim() || !binding.tenantId?.trim()) {
      issues.push({ code: 'binding_subject_or_tenant_unresolved', resourceId: binding.id })
      continue
    }
    const key = JSON.stringify([binding.userId, binding.tenantId])
    groups.set(key, [...(groups.get(key) ?? []), binding])
    if (binding.role === 'team_admin') {
      issues.push({ code: 'legacy_admin_requires_review', resourceId: binding.id, userId: binding.userId, tenantId: binding.tenantId })
    }
    if (!['team_admin', 'developer', 'operator', 'viewer'].includes(binding.role)) {
      issues.push({ code: 'unsupported_binding_role', resourceId: binding.id })
    }
    if (binding.runtimeId) {
      issues.push({ code: 'runtime_scoped_binding_requires_review', resourceId: binding.id, userId: binding.userId, tenantId: binding.tenantId })
      if (runtimeOwners.get(binding.runtimeId) !== binding.tenantId) {
        issues.push({ code: 'binding_runtime_owner_mismatch', resourceId: binding.id })
      }
    }
  }
  for (const bindings of groups.values()) {
    if (bindings.length > 1) {
      issues.push({ code: 'multiple_legacy_bindings', userId: bindings[0].userId!, tenantId: bindings[0].tenantId! })
    }
  }
  if ([...inventory.legacyAccess, ...inventory.proposedAccess].some(a => !validAccess(a))) {
    issues.push({ code: 'invalid_access_inventory' })
  }
  const previous = new Map(inventory.legacyAccess.filter(validAccess).map(a => [accessKey(a), a]))
  const proposed = new Map(inventory.proposedAccess.filter(validAccess).map(a => [accessKey(a), a]))
  const added = [...proposed].filter(([key]) => !previous.has(key)).sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => value)
  const removed = [...previous].filter(([key]) => !proposed.has(key)).sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => value)
  if (added.length) issues.push({ code: 'unapproved_access_expansion' })
  if (removed.length) issues.push({ code: 'access_reduction_requires_review' })
  issues.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  return { snapshotId: inventory.snapshotId, canProceed: issues.length === 0, issues, added, removed }
}
