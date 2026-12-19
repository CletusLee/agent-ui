import type { QueryResult, QueryResultRow } from 'pg'
import { preflightTenantMigration, type Access, type MigrationInventory } from './tenantMigrationPreflight'
import type { TenantRole } from './tenantRolePolicy'

type Queryable = {
  query<T extends QueryResultRow>(text: string, params?: unknown[]): Promise<QueryResult<T>>
}

const ROLE_ACTIONS: Record<TenantRole, string[]> = {
  tenant_admin: ['runtime.read', 'runtime.test', 'runtime.run', 'runtime.cancel.own', 'runtime.cancel.team', 'runtime.schedule.manage'],
  developer: ['runtime.read', 'runtime.test', 'runtime.run', 'runtime.cancel.own'],
  operator: ['runtime.read', 'runtime.test', 'runtime.run', 'runtime.cancel.own', 'runtime.cancel.team', 'runtime.schedule.manage', 'runtime.queue.manage'],
  viewer: ['runtime.read']
}

const LEGACY_ROLE_ACTIONS: Record<string, string[]> = {
  team_admin: ROLE_ACTIONS.tenant_admin,
  developer: ROLE_ACTIONS.developer,
  operator: ROLE_ACTIONS.operator,
  viewer: ROLE_ACTIONS.viewer
}

/**
 * Collects a read-only, secret-free inventory snapshot from PostgreSQL and runs
 * preflightTenantMigration against it. It never writes bindings, never copies
 * credentials or token material, and never grants access.
 */
export async function loadTenantMigrationInventory(
  db: Queryable,
  snapshotId: string
): Promise<MigrationInventory> {
  const runtimesRes = await db.query<{
    id: string
    tenant_id: string | null
    environment: string
    credential_mode: string
    credential_id: string | null
  }>(
    `SELECT id::text AS id, tenant_id, environment, credential_mode, credential_id
     FROM cp_runtimes
     ORDER BY id`
  )

  const legacyBindingsRes = await db.query<{
    id: string
    subject_type: string
    subject_id: string
    tenant_id: string | null
    environment: string | null
    runtime_id: string | null
    role: string
  }>(
    `SELECT id::text AS id, subject_type, subject_id::text AS subject_id,
            tenant_id, environment, runtime_id::text AS runtime_id, role
     FROM cp_role_bindings
     WHERE role <> 'platform_admin'
     ORDER BY id`
  )

  const stagingBindingsRes = await db.query<{
    id: string
    tenant_id: string
    user_id: string
    role: TenantRole
    runtime_scoped: boolean
    environments: string[]
    runtime_ids: string[]
  }>(
    `SELECT b.id, b.tenant_id, b.user_id::text AS user_id, b.role, b.runtime_scoped, b.environments,
            COALESCE(array_agg(r.runtime_id::text ORDER BY r.runtime_id)
              FILTER (WHERE r.runtime_id IS NOT NULL), ARRAY[]::text[]) AS runtime_ids
     FROM cp_tenant_role_bindings b
     LEFT JOIN cp_tenant_role_binding_runtimes r ON r.binding_id = b.id AND r.tenant_id = b.tenant_id
     GROUP BY b.id
     ORDER BY b.id`
  )

  const runtimesByTenant = new Map<string, Array<{ id: string; environment: string }>>()
  for (const rt of runtimesRes.rows) {
    if (!rt.tenant_id) continue
    const list = runtimesByTenant.get(rt.tenant_id) ?? []
    list.push({ id: rt.id, environment: rt.environment })
    runtimesByTenant.set(rt.tenant_id, list)
  }

  const legacyAccess: Access[] = []
  for (const b of legacyBindingsRes.rows) {
    if (b.subject_type !== 'user' || !b.tenant_id) continue
    const actions = LEGACY_ROLE_ACTIONS[b.role]
    if (!actions) continue
    const tenantRuntimes = runtimesByTenant.get(b.tenant_id) ?? []
    for (const rt of tenantRuntimes) {
      if (b.environment && b.environment !== rt.environment) continue
      if (b.runtime_id && b.runtime_id !== rt.id) continue
      for (const action of actions) {
        legacyAccess.push({
          userId: b.subject_id,
          tenantId: b.tenant_id,
          environment: rt.environment,
          resourceId: rt.id,
          action
        })
      }
    }
  }

  const proposedAccess: Access[] = []
  for (const b of stagingBindingsRes.rows) {
    const actions = ROLE_ACTIONS[b.role]
    if (!actions) continue
    if (b.runtime_scoped && b.runtime_ids.length === 0) continue
    if (!b.runtime_scoped && b.runtime_ids.length > 0) continue
    const tenantRuntimes = runtimesByTenant.get(b.tenant_id) ?? []
    for (const rt of tenantRuntimes) {
      if (!b.environments.includes(rt.environment)) continue
      if (b.runtime_scoped && !b.runtime_ids.includes(rt.id)) continue
      for (const action of actions) {
        proposedAccess.push({
          userId: b.user_id,
          tenantId: b.tenant_id,
          environment: rt.environment,
          resourceId: rt.id,
          action
        })
      }
    }
  }

  return {
    snapshotId,
    complete: true,
    runtimes: runtimesRes.rows.map(rt => ({
      id: rt.id,
      tenantId: rt.tenant_id,
      credentialMode: rt.credential_mode,
      mappedCredentialId: rt.credential_id
    })),
    bindings: legacyBindingsRes.rows.map(b => ({
      id: b.id,
      userId: b.subject_type === 'user' ? b.subject_id : null,
      tenantId: b.tenant_id,
      role: b.role,
      runtimeId: b.runtime_id
    })),
    legacyAccess,
    proposedAccess
  }
}

export async function runTenantMigrationPreflightFromDb(
  db: Queryable,
  snapshotId: string
) {
  const inventory = await loadTenantMigrationInventory(db, snapshotId)
  return preflightTenantMigration(inventory)
}
