import { randomUUID, createHash } from 'node:crypto'
import type { QueryResult, QueryResultRow } from 'pg'
import { validateTenantRoleDocument, validateTenantSubscriptionDocument } from './tenantConfigValidation'
import { checkTenantRoleChange, type TenantRoleRecord } from './tenantRoleChange'
import type { TenantRole } from './tenantRolePolicy'
import { applyTenantRoleChangeInTx } from './tenantRoleStore'

type Queryable = {
  query<T extends QueryResultRow>(text: string, params?: unknown[]): Promise<QueryResult<T>>
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type TenantRolePreviewResult = {
  ok: boolean
  errors: Array<{ path: string; code: string }>
  requiresPlatformApproval: boolean
  current: TenantRoleRecord | null
  next: TenantRoleRecord | null
  activeAdminCount: number
  diff: {
    op: 'create' | 'update' | 'delete'
    roleChanged: boolean
    environmentsChanged: boolean
    runtimesChanged: boolean
  }
}

async function loadRuntimeScopesForTenant(db: Queryable, tenantId: string) {
  const res = await db.query<{ id: string; tenant_id: string | null; environment: string; enabled: boolean }>(
    `SELECT id::text AS id, tenant_id, environment, enabled
     FROM cp_runtimes
     WHERE tenant_id = $1 AND enabled = TRUE`,
    [tenantId]
  )
  const map = new Map<string, { tenantId: string; environment: string }>()
  for (const row of res.rows) {
    if (row.tenant_id) map.set(row.id, { tenantId: row.tenant_id, environment: row.environment })
  }
  return map
}

/**
 * Read-only preview of a v1alpha2 RoleBinding change against live PostgreSQL state.
 * Performs document validation, runtime ownership/environment verification, delegation,
 * self-change, protected-role, revision and last-tenant-admin checks without mutating data.
 * Callers must still re-validate inside applyTenantRoleChangeInTx during apply.
 */
export async function previewTenantRoleChange(
  db: Queryable,
  params: {
    op: 'create' | 'update' | 'delete'
    tenantId: string
    actorId: string
    platformAdmin: boolean
    delegatedRoles: TenantRole[]
    targetUserId: string
    expectedRevision?: number
    document?: unknown
  }
): Promise<TenantRolePreviewResult> {
  const emptyDiff = {
    op: params.op,
    roleChanged: false,
    environmentsChanged: false,
    runtimesChanged: false
  }
  const fail = (codes: Array<{ path: string; code: string }>, activeAdminCount = 0): TenantRolePreviewResult => ({
    ok: false,
    errors: codes,
    requiresPlatformApproval: false,
    current: null,
    next: null,
    activeAdminCount,
    diff: emptyDiff
  })

  if (!params.tenantId || !UUID_RE.test(params.actorId) || !UUID_RE.test(params.targetUserId)) {
    return fail([{ path: '$', code: 'invalid_actor_or_scope' }])
  }

  const runtimeScopes = await loadRuntimeScopesForTenant(db, params.tenantId)
  let parsedNext: TenantRoleRecord | null = null

  if (params.op !== 'delete') {
    const docIssues = validateTenantRoleDocument(params.document, runtimeScopes)
    if (docIssues.length > 0) return fail(docIssues)
    const doc = params.document as {
      metadata: { id: string; tenantId: string }
      spec: { userId: string; role: TenantRole; environments: string[]; runtimeIds?: string[] }
    }
    if (doc.metadata.tenantId !== params.tenantId || doc.spec.userId !== params.targetUserId) {
      return fail([{ path: '$.metadata', code: 'next_scope_mismatch' }])
    }
    parsedNext = {
      id: doc.metadata.id,
      tenantId: doc.metadata.tenantId,
      userId: doc.spec.userId,
      role: doc.spec.role,
      environments: [...doc.spec.environments].sort(),
      ...(doc.spec.runtimeIds !== undefined ? { runtimeIds: [...doc.spec.runtimeIds].sort() } : {}),
      revision: (params.expectedRevision ?? 0) + 1
    }
  }

  const tenantRes = await db.query<{ environments: string[] }>(
    `SELECT environments FROM cp_tenants WHERE id = $1 AND status = 'active'`,
    [params.tenantId]
  )
  const tenant = tenantRes.rows[0]
  if (!tenant) return fail([{ path: '$.metadata.tenantId', code: 'tenant_not_found' }])

  const bindingsRes = await db.query<{
    id: string
    tenant_id: string
    user_id: string
    role: TenantRole
    runtime_scoped: boolean
    environments: string[]
    revision: number
    user_status: string
    runtime_ids: string[]
  }>(
    `SELECT b.id, b.tenant_id, b.user_id::text AS user_id, b.role, b.runtime_scoped,
            b.environments, b.revision, u.status AS user_status,
            COALESCE(array_agg(r.runtime_id::text ORDER BY r.runtime_id)
              FILTER (WHERE r.runtime_id IS NOT NULL), ARRAY[]::text[]) AS runtime_ids
     FROM cp_tenant_role_bindings b
     JOIN cp_users u ON u.id = b.user_id
     LEFT JOIN cp_tenant_role_binding_runtimes r ON r.binding_id = b.id AND r.tenant_id = b.tenant_id
     WHERE b.tenant_id = $1
     GROUP BY b.id, u.status`,
    [params.tenantId]
  )

  const usersRes = await db.query<{ id: string; status: string }>(
    `SELECT id::text AS id, status FROM cp_users WHERE id = ANY($1::uuid[])`,
    [[params.actorId, params.targetUserId]]
  )
  const userStatus = new Map(usersRes.rows.map(u => [u.id, u.status]))
  const actorActive = userStatus.get(params.actorId) === 'active'
  const targetActive = userStatus.get(params.targetUserId) === 'active'

  let actorBinding: TenantRoleRecord | null = null
  let current: TenantRoleRecord | null = null
  let activeAdminCount = 0

  for (const row of bindingsRes.rows) {
    const valid = row.runtime_scoped ? row.runtime_ids.length > 0 : row.runtime_ids.length === 0
    const record: TenantRoleRecord = {
      id: row.id,
      tenantId: row.tenant_id,
      userId: row.user_id,
      role: row.role,
      environments: [...row.environments].sort(),
      ...(row.runtime_scoped ? { runtimeIds: [...row.runtime_ids].sort() } : {}),
      revision: row.revision
    }
    if (row.user_id === params.actorId && valid && actorActive) {
      actorBinding = record
    }
    if (row.user_id === params.targetUserId) {
      current = record
    }
    if (
      valid &&
      row.role === 'tenant_admin' &&
      !row.runtime_scoped &&
      row.user_status === 'active' &&
      tenant.environments.length > 0 &&
      tenant.environments.every(env => row.environments.includes(env))
    ) {
      activeAdminCount += 1
    }
  }

  const checkErrors = checkTenantRoleChange({
    op: params.op,
    tenantId: params.tenantId,
    actorId: params.actorId,
    targetUserId: params.targetUserId,
    actorActive,
    targetActive,
    platformAdmin: params.platformAdmin,
    actorBinding,
    delegatedRoles: params.delegatedRoles,
    tenantEnvironments: tenant.environments,
    current,
    next: parsedNext,
    expectedRevision: params.expectedRevision,
    activeAdminCount
  })

  const requiresPlatformApproval = current?.role === 'tenant_admin' || parsedNext?.role === 'tenant_admin'
  const roleChanged = (current?.role ?? null) !== (parsedNext?.role ?? null)
  const environmentsChanged = JSON.stringify(current?.environments ?? []) !== JSON.stringify(parsedNext?.environments ?? [])
  const runtimesChanged = JSON.stringify(current?.runtimeIds ?? null) !== JSON.stringify(parsedNext?.runtimeIds ?? null)

  return {
    ok: checkErrors.length === 0,
    errors: checkErrors.map(code => ({ path: '$', code })),
    requiresPlatformApproval,
    current,
    next: parsedNext,
    activeAdminCount,
    diff: {
      op: params.op,
      roleChanged,
      environmentsChanged,
      runtimesChanged
    }
  }
}

/**
 * Validates a v1alpha2 ServiceSubscription document against live enabled runtimes
 * for the consumer tenant. Does not mutate data or grant invocation rights.
 */
export async function validateV1Alpha2SubscriptionWithDb(
  db: Queryable,
  tenantId: string,
  document: unknown
) {
  const runtimeScopes = await loadRuntimeScopesForTenant(db, tenantId)
  return validateTenantSubscriptionDocument(document, runtimeScopes)
}

type TenantRoleChangeProposalPayload = {
  op: 'create' | 'update' | 'delete'
  tenantId: string
  targetUserId: string
  expectedRevision?: number
  next: TenantRoleRecord | null
  document?: unknown
}

function roleResourceKey(tenantId: string, targetUserId: string): string {
  return `RoleBinding:v1alpha2:${tenantId}:${targetUserId}`
}

export type SubmitTenantRoleProposalResult =
  | {
      ok: true
      changeId: string
      planId: string
      status: 'in_review'
      requiresPlatformApproval: boolean
      deduplicated: boolean
    }
  | {
      ok: false
      status: 400 | 409 | 422
      code: string
      errors?: Array<{ path: string; code: string }>
    }

/**
 * Creates a v1alpha2 RoleBinding preview plan and submits an in_review change
 * request into the existing cp_config_plans / cp_config_changes tables.
 * Never mutates cp_tenant_role_bindings directly; independent approval is required.
 */
export async function submitTenantRoleChangeProposal(
  db: Queryable,
  params: {
    op: 'create' | 'update' | 'delete'
    tenantId: string
    actorId: string
    platformAdmin: boolean
    delegatedRoles: TenantRole[]
    targetUserId: string
    expectedRevision?: number
    document?: unknown
    reason: string
    idempotencyKey: string
    requestId: string
  }
): Promise<SubmitTenantRoleProposalResult> {
  if (!params.reason.trim()) return { ok: false, status: 400, code: 'reason_required' }
  if (!params.idempotencyKey.trim()) return { ok: false, status: 400, code: 'idempotency_key_required' }

  const preview = await previewTenantRoleChange(db, params)
  if (!preview.ok) {
    return { ok: false, status: 422, code: 'role_change_invalid', errors: preview.errors }
  }

  const key = roleResourceKey(params.tenantId, params.targetUserId)
  const payload: TenantRoleChangeProposalPayload = {
    op: params.op,
    tenantId: params.tenantId,
    targetUserId: params.targetUserId,
    expectedRevision: params.expectedRevision,
    next: preview.next,
    document: params.document
  }
  const digest = createHash('sha256').update(JSON.stringify(payload)).digest('hex')

  // Idempotency check
  const existing = await db.query<{ id: string; plan_id: string; digest: string }>(
    `SELECT id::text AS id, plan_id::text AS plan_id, digest
     FROM cp_config_changes
     WHERE created_by = $1 AND scope_type = 'tenant' AND COALESCE(tenant_id, '') = $2 AND idempotency_key = $3`,
    [params.actorId, params.tenantId, params.idempotencyKey]
  )
  if (existing.rows[0]) {
    if (existing.rows[0].digest === digest) {
      return {
        ok: true,
        changeId: existing.rows[0].id,
        planId: existing.rows[0].plan_id,
        status: 'in_review',
        requiresPlatformApproval: preview.requiresPlatformApproval,
        deduplicated: true
      }
    }
    return { ok: false, status: 409, code: 'idempotency_key_conflict' }
  }

  // Prevent concurrent in_review proposals for the same (tenantId, targetUserId)
  const conflict = await db.query<{ id: string }>(
    `SELECT id::text AS id FROM cp_config_changes
     WHERE status = 'in_review' AND resource_keys && $1::text[]
     LIMIT 1`,
    [[key]]
  )
  if (conflict.rows[0]) {
    return { ok: false, status: 409, code: 'pending_change_exists' }
  }

  const planId = randomUUID()
  const changeId = randomUUID()
  const requirement = preview.requiresPlatformApproval
    ? [{ role: 'platform_reviewer', tenantId: null, reason: 'Tenant Admin role requires independent platform review' }]
    : [{ role: 'tenant_reviewer', tenantId: params.tenantId, reason: 'Member role change requires independent review' }]

  await db.query(
    `INSERT INTO cp_config_plans
      (id, scope_type, tenant_id, environment, base_commit, digest, policy_version,
       changes, diff, blocking_reasons, approval_requirements, created_by, expires_at,
       decision, resource_keys, source_revision)
     VALUES ($1,'tenant',$2,NULL,'versioned',$3,'tenant-rbac-v1alpha2',$4,$5,'[]'::jsonb,$6,$7,$8,'review',$9,NULL)`,
    [
      planId,
      params.tenantId,
      digest,
      JSON.stringify([payload]),
      JSON.stringify([preview.diff]),
      JSON.stringify(requirement),
      params.actorId,
      new Date(Date.now() + 900_000).toISOString(),
      [key]
    ]
  )

  await db.query(
    `INSERT INTO cp_config_changes
      (id, scope_type, tenant_id, environment, plan_id, digest, idempotency_key,
       reason, status, intent, change_revision, pr_ref, base_commit, affected_tenants,
       approval_requirements, resource_keys, source_revision, created_by, request_id)
     VALUES ($1,'tenant',$2,NULL,$3,$4,$5,$6,'in_review','submit',1,NULL,'versioned',$7,$8,$9,NULL,$10,$11)`,
    [
      changeId,
      params.tenantId,
      planId,
      digest,
      params.idempotencyKey,
      params.reason.trim(),
      [params.tenantId],
      JSON.stringify(requirement),
      [key],
      params.actorId,
      params.requestId
    ]
  )

  return {
    ok: true,
    changeId,
    planId,
    status: 'in_review',
    requiresPlatformApproval: preview.requiresPlatformApproval,
    deduplicated: false
  }
}

export type DecideTenantRoleChangeResult =
  | {
      ok: true
      changeId: string
      status: 'applied' | 'rejected' | 'blocked'
      changeRevision: number
      revision: number | null
      errors?: string[]
    }
  | {
      ok: false
      status: 400 | 403 | 404 | 409 | 412
      code: string
      errors?: string[]
    }

/**
 * Records an independent approve/reject decision for a v1alpha2 RoleBinding
 * change inside the caller's active database transaction. On approve, re-checks
 * eligibility and applies via applyTenantRoleChangeInTx (advisory lock + row
 * locks + last-admin + revision verification) before recording cp_config_revisions.
 */
export async function decideTenantRoleChangeInTx(
  client: Queryable,
  params: {
    tenantId: string
    changeId: string
    decision: 'approve' | 'reject'
    reason: string
    expectedChangeRevision: number
    idempotencyKey: string
    reviewerId: string
    reviewerName: string
    reviewerPlatformAdmin: boolean
    delegatedRoles: TenantRole[]
    requestId: string
  }
): Promise<DecideTenantRoleChangeResult> {
  if (params.decision === 'reject' && !params.reason.trim()) {
    return { ok: false, status: 400, code: 'reject_reason_required' }
  }

  const chRes = await client.query<{
    id: string
    tenant_id: string | null
    plan_id: string
    status: string
    change_revision: number
    created_by: string
    reason: string
    approval_requirements: Array<{ role: string; tenantId?: string | null }>
    resource_keys: string[]
  }>(
    `SELECT id::text AS id, tenant_id, plan_id::text AS plan_id, status, change_revision,
            created_by, reason, approval_requirements, resource_keys
     FROM cp_config_changes
     WHERE id = $1
     FOR UPDATE`,
    [params.changeId]
  )
  const change = chRes.rows[0]
  if (!change || change.tenant_id !== params.tenantId) {
    return { ok: false, status: 404, code: 'change_not_found' }
  }
  if (change.status !== 'in_review') {
    return { ok: false, status: 409, code: 'change_not_in_review' }
  }
  if (change.change_revision !== params.expectedChangeRevision) {
    return { ok: false, status: 412, code: 'change_revision_conflict' }
  }
  if (change.created_by === params.reviewerId) {
    return { ok: false, status: 403, code: 'self_approval_forbidden' }
  }

  const req = change.approval_requirements?.[0]
  if (!req) return { ok: false, status: 409, code: 'missing_approval_requirement' }

  if (req.role === 'platform_reviewer' && !params.reviewerPlatformAdmin) {
    return { ok: false, status: 403, code: 'forbidden_not_eligible_reviewer' }
  }
  if (req.role === 'tenant_reviewer' && !params.reviewerPlatformAdmin) {
    const reviewerBinding = await client.query<{ role: string; runtime_scoped: boolean; environments: string[]; tenant_envs: string[]; status: string }>(
      `SELECT b.role, b.runtime_scoped, b.environments, t.environments AS tenant_envs, u.status
       FROM cp_tenant_role_bindings b
       JOIN cp_tenants t ON t.id = b.tenant_id AND t.status = 'active'
       JOIN cp_users u ON u.id = b.user_id AND u.status = 'active'
       WHERE b.tenant_id = $1 AND b.user_id = $2`,
      [params.tenantId, params.reviewerId]
    )
    const rb = reviewerBinding.rows[0]
    const eligible = Boolean(
      rb && rb.role === 'tenant_admin' && !rb.runtime_scoped &&
      rb.tenant_envs.length > 0 && rb.tenant_envs.every(env => rb.environments.includes(env))
    )
    if (!eligible) return { ok: false, status: 403, code: 'forbidden_not_eligible_reviewer' }
  }

  if (params.decision === 'reject') {
    const upd = await client.query<{ change_revision: number }>(
      `UPDATE cp_config_changes
       SET status = 'rejected', change_revision = change_revision + 1, error_summary = $2, updated_at = NOW()
       WHERE id = $1
       RETURNING change_revision`,
      [params.changeId, params.reason.trim()]
    )
    await client.query(
      `INSERT INTO cp_config_change_decisions
        (id, change_id, reviewer_id, reviewer_name, role, tenant_id, decision, reason, idempotency_key)
       VALUES ($1,$2,$3,$4,$5,$6,'reject',$7,$8)`,
      [randomUUID(), params.changeId, params.reviewerId, params.reviewerName, req.role, req.tenantId ?? null, params.reason.trim(), params.idempotencyKey]
    )
    return {
      ok: true,
      changeId: params.changeId,
      status: 'rejected',
      changeRevision: upd.rows[0].change_revision,
      revision: null
    }
  }

  const planRes = await client.query<{ changes: TenantRoleChangeProposalPayload[] }>(
    `SELECT changes FROM cp_config_plans WHERE id = $1`,
    [change.plan_id]
  )
  const payload = planRes.rows[0]?.changes?.[0]
  if (!payload || payload.tenantId !== params.tenantId) {
    return { ok: false, status: 409, code: 'plan_payload_invalid' }
  }

  // Apply using the reviewer's locked transaction context (re-checks last admin,
  // revision, delegation and runtime ownership/environment atomically).
  const applied = await applyTenantRoleChangeInTx(client, {
    op: payload.op,
    tenantId: payload.tenantId,
    actorId: params.reviewerId,
    targetUserId: payload.targetUserId,
    platformAdmin: params.reviewerPlatformAdmin,
    delegatedRoles: params.delegatedRoles,
    next: payload.next,
    expectedRevision: payload.expectedRevision
  })

  if (!applied.ok) {
    const upd = await client.query<{ change_revision: number }>(
      `UPDATE cp_config_changes
       SET status = 'blocked', blocked_reasons = $2, change_revision = change_revision + 1, updated_at = NOW()
       WHERE id = $1
       RETURNING change_revision`,
      [params.changeId, JSON.stringify(applied.errors)]
    )
    return {
      ok: true,
      changeId: params.changeId,
      status: 'blocked',
      changeRevision: upd.rows[0].change_revision,
      revision: null,
      errors: applied.errors
    }
  }

  const approvers = [{ reviewerId: params.reviewerId, role: req.role, tenantId: req.tenantId ?? null }]
  const upd = await client.query<{ change_revision: number }>(
    `UPDATE cp_config_changes
     SET status = 'applied', change_revision = change_revision + 1, approvals = $2, updated_at = NOW()
     WHERE id = $1
     RETURNING change_revision`,
    [params.changeId, JSON.stringify(approvers)]
  )
  await client.query(
    `INSERT INTO cp_config_change_decisions
      (id, change_id, reviewer_id, reviewer_name, role, tenant_id, decision, reason, idempotency_key)
     VALUES ($1,$2,$3,$4,$5,$6,'approve',$7,$8)`,
    [randomUUID(), params.changeId, params.reviewerId, params.reviewerName, req.role, req.tenantId ?? null, params.reason.trim(), params.idempotencyKey]
  )

  const key = change.resource_keys?.[0] ?? roleResourceKey(payload.tenantId, payload.targetUserId)
  await client.query(
    `INSERT INTO cp_config_revisions
      (id, resource_key, kind, resource_id, tenant_id, environment, revision, previous_revision,
       schema_version, spec_snapshot, diff_summary, reason, actor_id, actor_name, approvers,
       source, request_id, change_id, restored_from_revision)
     VALUES ($1,$2,'RoleBinding',$3,$4,NULL,$5,$6,'agent-platform/v1alpha2',$7,'{}'::jsonb,$8,$9,'',$10,'versioned',$11,$12,NULL)`,
    [
      randomUUID(),
      key,
      applied.binding?.id ?? payload.targetUserId,
      payload.tenantId,
      applied.revision ?? (applied.previousRevision ?? 0) + 1,
      applied.previousRevision,
      applied.binding ? JSON.stringify(applied.binding) : null,
      change.reason,
      change.created_by,
      JSON.stringify(approvers),
      params.requestId,
      params.changeId
    ]
  )

  return {
    ok: true,
    changeId: params.changeId,
    status: 'applied',
    changeRevision: upd.rows[0].change_revision,
    revision: applied.revision
  }
}
