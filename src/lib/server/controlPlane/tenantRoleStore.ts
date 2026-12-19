import type { QueryResult, QueryResultRow } from 'pg'
import { checkTenantRoleChange, type TenantRoleRecord } from './tenantRoleChange'
import type { TenantRole, TenantRoleBinding } from './tenantRolePolicy'

type Queryable = {
  query<T extends QueryResultRow>(text: string, params?: unknown[]): Promise<QueryResult<T>>
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Reads the Phase 2 staging table only. Callers must authenticate and authorize
 * the requested tenant before invoking this function. This does not change
 * which authorization provider the running application uses.
 */
export async function readTenantRoleBinding(
  db: Queryable,
  tenantId: string,
  userId: string
): Promise<(TenantRoleBinding & { id: string; revision: number }) | null> {
  if (!tenantId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) return null
  const result = await db.query<{
    id: string
    tenant_id: string
    user_id: string
    role: TenantRoleBinding['role']
    runtime_scoped: boolean
    environments: string[]
    runtime_ids: string[]
    revision: number
  }>(
    `SELECT b.id, b.tenant_id, b.user_id, b.role, b.runtime_scoped, b.environments, b.revision,
            COALESCE(array_agg(r.runtime_id::text ORDER BY r.runtime_id)
              FILTER (WHERE r.runtime_id IS NOT NULL), ARRAY[]::text[]) AS runtime_ids
     FROM cp_tenant_role_bindings b
     JOIN cp_users u ON u.id = b.user_id AND u.status = 'active'
     JOIN cp_tenants t ON t.id = b.tenant_id AND t.status = 'active'
     LEFT JOIN cp_tenant_role_binding_runtimes r ON r.binding_id = b.id AND r.tenant_id = b.tenant_id
     WHERE b.tenant_id = $1 AND b.user_id = $2
     GROUP BY b.id`,
    [tenantId, userId]
  )
  if (result.rows.length !== 1) return null
  const row = result.rows[0]
  // An inconsistent or incomplete restricted scope must never turn into "all".
  if ((!row.runtime_scoped && row.runtime_ids.length) ||
      (row.runtime_scoped && !row.runtime_ids.length)) return null
  return {
    id: row.id,
    tenantId: row.tenant_id,
    userId: row.user_id,
    role: row.role,
    environments: row.environments,
    ...(row.runtime_scoped ? { runtimeIds: row.runtime_ids } : {}),
    revision: row.revision
  }
}

/**
 * Batch-reads all active Phase 2 tenant role bindings for a single user across
 * active tenants in one query (no N+1). Inconsistent restricted rows are skipped
 * so they never widen access.
 */
export async function readTenantRoleBindingsForUser(
  db: Queryable,
  userId: string
): Promise<Array<TenantRoleBinding & { id: string; revision: number }>> {
  if (!UUID_RE.test(userId)) return []
  const result = await db.query<{
    id: string
    tenant_id: string
    user_id: string
    role: TenantRoleBinding['role']
    runtime_scoped: boolean
    environments: string[]
    runtime_ids: string[]
    revision: number
  }>(
    `SELECT b.id, b.tenant_id, b.user_id, b.role, b.runtime_scoped, b.environments, b.revision,
            COALESCE(array_agg(r.runtime_id::text ORDER BY r.runtime_id)
              FILTER (WHERE r.runtime_id IS NOT NULL), ARRAY[]::text[]) AS runtime_ids
     FROM cp_tenant_role_bindings b
     JOIN cp_users u ON u.id = b.user_id AND u.status = 'active'
     JOIN cp_tenants t ON t.id = b.tenant_id AND t.status = 'active'
     LEFT JOIN cp_tenant_role_binding_runtimes r ON r.binding_id = b.id AND r.tenant_id = b.tenant_id
     WHERE b.user_id = $1
     GROUP BY b.id`,
    [userId]
  )
  const out: Array<TenantRoleBinding & { id: string; revision: number }> = []
  for (const row of result.rows) {
    if ((!row.runtime_scoped && row.runtime_ids.length) ||
        (row.runtime_scoped && !row.runtime_ids.length)) continue
    out.push({
      id: row.id,
      tenantId: row.tenant_id,
      userId: row.user_id,
      role: row.role,
      environments: row.environments,
      ...(row.runtime_scoped ? { runtimeIds: row.runtime_ids } : {}),
      revision: row.revision
    })
  }
  return out
}

/** Call only after checking authority for this exact tenant. */
export async function readTenantMembers(
  db: Queryable,
  tenantId: string,
  cursor: string | null,
  limit: number
) {
  if (!tenantId || !Number.isInteger(limit) || limit < 1 || limit > 100 ||
      (cursor !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cursor))) {
    throw new Error('invalid_member_page')
  }
  const result = await db.query<{
    id: string
    user_id: string
    display_name: string
    user_status: string
    role: TenantRoleBinding['role']
    environments: string[]
    runtime_scoped: boolean
    runtime_ids: string[]
    revision: number
  }>(
    `SELECT b.id, b.user_id, u.display_name, u.status AS user_status,
            b.role, b.environments, b.runtime_scoped, b.revision,
            COALESCE(array_agg(r.runtime_id::text ORDER BY r.runtime_id)
              FILTER (WHERE r.runtime_id IS NOT NULL), ARRAY[]::text[]) AS runtime_ids
     FROM cp_tenant_role_bindings b
     JOIN cp_users u ON u.id = b.user_id
     JOIN cp_tenants t ON t.id = b.tenant_id AND t.status = 'active'
     LEFT JOIN cp_tenant_role_binding_runtimes r ON r.binding_id = b.id AND r.tenant_id = b.tenant_id
     WHERE b.tenant_id = $1 AND ($2::uuid IS NULL OR b.user_id > $2::uuid)
     GROUP BY b.id, u.display_name, u.status
     ORDER BY b.user_id LIMIT $3`,
    [tenantId, cursor, limit + 1]
  )
  const hasMore = result.rows.length > limit
  const page = result.rows.slice(0, limit)
  return {
    items: page.map(row => ({
      bindingId: row.id,
      userId: row.user_id,
      displayName: row.display_name,
      status: row.user_status,
      role: row.role,
      environments: row.environments,
      runtimeIds: row.runtime_scoped ? row.runtime_ids : null,
      scopeValid: row.runtime_scoped ? row.runtime_ids.length > 0 : row.runtime_ids.length === 0,
      revision: row.revision,
      availableActions: ['read']
    })),
    nextCursor: hasMore && page.length ? page[page.length - 1].user_id : null
  }
}

/** Search candidates only after the caller has passed tenant member authorization. */
export async function readTenantMemberCandidates(
  db: Queryable,
  params: { tenantId: string; actorId: string; query: string; cursor: string | null; limit: number; platformAdmin: boolean }
) {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  if (!params.tenantId || !uuid.test(params.actorId) || params.query.length > 100 ||
      !Number.isInteger(params.limit) || params.limit < 1 || params.limit > 100 ||
      (params.cursor !== null && !uuid.test(params.cursor))) throw new Error('invalid_candidate_page')
  const q = params.query.replace(/[\\%_]/g, '\\$&')
  const result = await db.query<{ id: string; display_name: string }>(
    `SELECT u.id, u.display_name FROM cp_users u
     JOIN cp_tenants t ON t.id = $1 AND t.status = 'active'
     WHERE u.status = 'active' AND u.id <> $2::uuid
       AND ($3::uuid IS NULL OR u.id > $3::uuid)
       AND u.display_name ILIKE '%' || $4 || '%' ESCAPE '\\'
       AND NOT EXISTS (SELECT 1 FROM cp_tenant_role_bindings b WHERE b.tenant_id = $1 AND b.user_id = u.id)
       AND ($5::boolean OR EXISTS (
         SELECT 1 FROM cp_team_members m JOIN cp_teams t ON t.id = m.team_id
         WHERE m.user_id = u.id AND t.tenant_id = $1
       ))
     ORDER BY u.id LIMIT $6`,
    [params.tenantId, params.actorId, params.cursor, q, params.platformAdmin, params.limit + 1]
  )
  const page = result.rows.slice(0, params.limit)
  return {
    items: page.map(row => ({ userId: row.id, displayName: row.display_name })),
    nextCursor: result.rows.length > params.limit ? page[page.length - 1].id : null
  }
}

export type TenantRoleChangeRequest = {
  op: 'create' | 'update' | 'delete'
  tenantId: string
  actorId: string
  targetUserId: string
  platformAdmin: boolean
  delegatedRoles: TenantRole[]
  next: TenantRoleRecord | null
  expectedRevision?: number
}

export type TenantRoleChangeResult =
  | { ok: true; previousRevision: number | null; revision: number | null; binding: TenantRoleRecord | null }
  | { ok: false; errors: string[] }

function mapBindingRow(row: {
  id: string
  tenant_id: string
  user_id: string
  role: TenantRole
  runtime_scoped: boolean
  environments: string[]
  runtime_ids: string[]
  revision: number
}): { valid: boolean; record: TenantRoleRecord } {
  const valid = row.runtime_scoped ? row.runtime_ids.length > 0 : row.runtime_ids.length === 0
  return {
    valid,
    record: {
      id: row.id,
      tenantId: row.tenant_id,
      userId: row.user_id,
      role: row.role,
      environments: row.environments,
      ...(row.runtime_scoped ? { runtimeIds: row.runtime_ids } : {}),
      revision: row.revision
    }
  }
}

/**
 * Validates and applies a Phase 2 tenant role binding change inside an active
 * database transaction. Serializes writes per tenant with an advisory lock and
 * reloads actor, target, tenant environments, current binding and active admin
 * count from PostgreSQL before applying.
 */
export async function applyTenantRoleChangeInTx(
  client: Queryable,
  req: TenantRoleChangeRequest
): Promise<TenantRoleChangeResult> {
  if (!req.tenantId || !UUID_RE.test(req.actorId) || !UUID_RE.test(req.targetUserId)) {
    return { ok: false, errors: ['invalid_actor_or_scope'] }
  }
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `tenant-role-bindings:${req.tenantId}`
  ])

  const tenantRes = await client.query<{ environments: string[] }>(
    `SELECT environments FROM cp_tenants WHERE id = $1 AND status = 'active' FOR UPDATE`,
    [req.tenantId]
  )
  const tenant = tenantRes.rows[0]
  if (!tenant) return { ok: false, errors: ['tenant_not_found'] }

  const userRes = await client.query<{ id: string; status: string }>(
    `SELECT id, status FROM cp_users WHERE id = ANY($1::uuid[]) FOR SHARE`,
    [[req.actorId, req.targetUserId]]
  )
  const userStatus = new Map(userRes.rows.map(r => [r.id, r.status]))
  const actorActive = userStatus.get(req.actorId) === 'active'
  const targetActive = userStatus.get(req.targetUserId) === 'active'

  // Lock binding rows first (PostgreSQL forbids FOR UPDATE with GROUP BY).
  const lockedBindings = await client.query<{
    id: string
    tenant_id: string
    user_id: string
    role: TenantRole
    runtime_scoped: boolean
    environments: string[]
    revision: number
  }>(
    `SELECT id, tenant_id, user_id, role, runtime_scoped, environments, revision
     FROM cp_tenant_role_bindings
     WHERE tenant_id = $1
     ORDER BY user_id
     FOR UPDATE`,
    [req.tenantId]
  )

  const rtLinks = await client.query<{ binding_id: string; runtime_id: string }>(
    `SELECT binding_id, runtime_id::text AS runtime_id
     FROM cp_tenant_role_binding_runtimes
     WHERE tenant_id = $1
     ORDER BY binding_id, runtime_id`,
    [req.tenantId]
  )
  const runtimeIdsByBinding = new Map<string, string[]>()
  for (const link of rtLinks.rows) {
    const list = runtimeIdsByBinding.get(link.binding_id) ?? []
    list.push(link.runtime_id)
    runtimeIdsByBinding.set(link.binding_id, list)
  }

  // Load status for every user who holds a binding in this tenant (plus actor/target)
  // so activeAdminCount never undercounts other active tenant_admin users.
  const memberUserIds = [...new Set([req.actorId, req.targetUserId, ...lockedBindings.rows.map(r => r.user_id)])]
  const allUserRes = await client.query<{ id: string; status: string }>(
    `SELECT id, status FROM cp_users WHERE id = ANY($1::uuid[]) FOR SHARE`,
    [memberUserIds]
  )
  for (const u of allUserRes.rows) {
    userStatus.set(u.id, u.status)
  }

  let actorBinding: TenantRoleRecord | null = null
  let current: TenantRoleRecord | null = null
  let activeAdminCount = 0

  for (const row of lockedBindings.rows) {
    const runtime_ids = runtimeIdsByBinding.get(row.id) ?? []
    const mapped = mapBindingRow({ ...row, runtime_ids })
    if (row.user_id === req.actorId && mapped.valid && actorActive) {
      actorBinding = mapped.record
    }
    if (row.user_id === req.targetUserId) {
      current = mapped.record
    }
    const isFullTenantAdmin =
      mapped.valid &&
      row.role === 'tenant_admin' &&
      !row.runtime_scoped &&
      userStatus.get(row.user_id) === 'active' &&
      tenant.environments.length > 0 &&
      tenant.environments.every(env => row.environments.includes(env))
    if (isFullTenantAdmin) {
      activeAdminCount += 1
    }
  }

  const errors = checkTenantRoleChange({
    op: req.op,
    tenantId: req.tenantId,
    actorId: req.actorId,
    targetUserId: req.targetUserId,
    actorActive,
    targetActive,
    platformAdmin: req.platformAdmin,
    actorBinding,
    delegatedRoles: req.delegatedRoles,
    tenantEnvironments: tenant.environments,
    current,
    next: req.next,
    expectedRevision: req.expectedRevision,
    activeAdminCount
  })
  if (errors.length > 0) return { ok: false, errors }

  if (req.next?.runtimeIds?.length) {
    if (req.next.runtimeIds.some(id => !UUID_RE.test(id))) {
      return { ok: false, errors: ['invalid_binding'] }
    }
    const rtCheck = await client.query<{ id: string; tenant_id: string | null; environment: string; enabled: boolean }>(
      `SELECT id::text AS id, tenant_id, environment, enabled
       FROM cp_runtimes
       WHERE id = ANY($1::uuid[])`,
      [req.next.runtimeIds]
    )
    const found = new Map(rtCheck.rows.map(r => [r.id, r]))
    for (const id of req.next.runtimeIds) {
      const rt = found.get(id)
      if (!rt || rt.tenant_id !== req.tenantId || !rt.enabled || !req.next.environments.includes(rt.environment)) {
        return { ok: false, errors: ['runtime_scope_mismatch'] }
      }
    }
  }

  if (req.op === 'delete') {
    await client.query(
      `DELETE FROM cp_tenant_role_bindings WHERE id = $1 AND tenant_id = $2`,
      [current!.id, req.tenantId]
    )
    return { ok: true, previousRevision: current!.revision, revision: null, binding: null }
  }

  const next = req.next!
  const runtimeScoped = next.runtimeIds !== undefined
  let newRevision = 1
  if (req.op === 'create') {
    const ins = await client.query<{ revision: number }>(
      `INSERT INTO cp_tenant_role_bindings (id, tenant_id, user_id, role, runtime_scoped, environments, revision, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6::text[], 1, NOW())
       RETURNING revision`,
      [next.id, next.tenantId, next.userId, next.role, runtimeScoped, next.environments]
    )
    newRevision = ins.rows[0].revision
  } else {
    const upd = await client.query<{ revision: number }>(
      `UPDATE cp_tenant_role_bindings
       SET role = $3, runtime_scoped = $4, environments = $5::text[], revision = revision + 1, updated_at = NOW()
       WHERE id = $1 AND tenant_id = $2 AND revision = $6
       RETURNING revision`,
      [next.id, next.tenantId, next.role, runtimeScoped, next.environments, req.expectedRevision]
    )
    if (!upd.rows[0]) return { ok: false, errors: ['revision_conflict'] }
    newRevision = upd.rows[0].revision
    await client.query(
      `DELETE FROM cp_tenant_role_binding_runtimes WHERE binding_id = $1 AND tenant_id = $2`,
      [next.id, next.tenantId]
    )
  }

  if (runtimeScoped && next.runtimeIds?.length) {
    for (const runtimeId of next.runtimeIds) {
      await client.query(
        `INSERT INTO cp_tenant_role_binding_runtimes (binding_id, tenant_id, runtime_id)
         VALUES ($1, $2, $3::uuid)`,
        [next.id, next.tenantId, runtimeId]
      )
    }
  }

  return {
    ok: true,
    previousRevision: current?.revision ?? null,
    revision: newRevision,
    binding: { ...next, revision: newRevision }
  }
}
