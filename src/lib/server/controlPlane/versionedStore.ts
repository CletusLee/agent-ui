import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { emitAuditEvent } from './audit'
import { loadRuntimeOptions } from './config'
import {
  CONFIG_API_VERSION,
  evaluateConfigPlan,
  hasDelegatedScope,
  makeResourceKey,
  type ActorAuthzContext,
  type ApprovalRequirement,
  type ConfigResourceDocument,
  type PlanDiffItem,
  type ProposedChangeItem,
  type ResourceKey
} from './configAsCode'
import { loadActorAuthzContext, loadAppliedConfigSnapshot } from './configStore'
import { lockConfigRevisionTargets } from './configRevisionLock'
import { canonicalJson } from './configYaml'
import { cpDb } from './db'
import { invalidateFleetCache } from './fleet'
import type {
  ConfigChangeDecision,
  ConfigChangeIntent,
  ConfigChangeStatus,
  ConfigPlanDecision,
  ConfigResourceKind,
  RuntimeEnvironment,
  TenantQuotaLimits
} from './types'
import {
  classifyVersionedPlanRisk,
  evaluateApprovalProgress,
  resolveTenantQuotaLimits
} from './versionedConfig'

export async function loadTenantQuotaLimitsMap(): Promise<Map<string, TenantQuotaLimits>> {
  const map = new Map<string, TenantQuotaLimits>()
  const res = await cpDb.query<{ id: string; quota_limits: Partial<TenantQuotaLimits> | null }>(
    `SELECT id, quota_limits FROM cp_tenants`
  )
  for (const row of res.rows) {
    map.set(row.id, resolveTenantQuotaLimits(row.quota_limits))
  }
  return map
}

/**
 * CFG-09: Idempotently ensure every currently applied resource has an immutable baseline row
 * in cp_config_revisions so compare & rollback work immediately after switching to versioned mode.
 */
export async function ensureBaselineRevisions(requestId = 'baseline-sync'): Promise<number> {
  const { documents, revisions } = await loadAppliedConfigSnapshot()
  let inserted = 0
  for (const doc of documents) {
    const key = makeResourceKey(doc)
    const rev = revisions.get(key) ?? 1
    const res = await cpDb.query(
      `INSERT INTO cp_config_revisions
        (id, resource_key, kind, resource_id, tenant_id, environment, revision, previous_revision,
         schema_version, spec_snapshot, diff_summary, reason, actor_id, actor_name, approvers,
         source, request_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,NULL,$8,$9,'{}'::jsonb,'baseline','system','system','[]'::jsonb,'baseline',$10)
       ON CONFLICT (resource_key, revision) DO NOTHING`,
      [
        randomUUID(),
        key,
        doc.kind,
        doc.metadata.id,
        doc.metadata.tenantId ?? null,
        doc.metadata.environment ?? null,
        rev,
        CONFIG_API_VERSION,
        JSON.stringify(doc),
        requestId
      ]
    )
    if ((res.rowCount ?? 0) > 0) inserted += 1
  }
  return inserted
}

export async function loadRevisionDocument(
  resourceKey: ResourceKey,
  revision: number
): Promise<ConfigResourceDocument | null> {
  const res = await cpDb.query<{ spec_snapshot: ConfigResourceDocument | null }>(
    `SELECT spec_snapshot FROM cp_config_revisions WHERE resource_key = $1 AND revision = $2`,
    [resourceKey, revision]
  )
  return res.rows[0]?.spec_snapshot ?? null
}

function diffDocumentSpecs(
  prev: ConfigResourceDocument | null,
  next: ConfigResourceDocument | null
): { changedFields: string[]; before: Record<string, unknown>; after: Record<string, unknown> } {
  const prevSpec = prev?.spec ?? {}
  const nextSpec = next?.spec ?? {}
  const keys = new Set([...Object.keys(prevSpec), ...Object.keys(nextSpec)])
  const changedFields: string[] = []
  const before: Record<string, unknown> = {}
  const after: Record<string, unknown> = {}
  for (const k of keys) {
    if (canonicalJson(prevSpec[k]) !== canonicalJson(nextSpec[k])) {
      changedFields.push(k)
      before[k] = prevSpec[k] ?? null
      after[k] = nextSpec[k] ?? null
    }
  }
  return { changedFields, before, after }
}

export type VersionedProposedChange = ProposedChangeItem & {
  sourceRevision?: number
}

export async function createVersionedPlan(params: {
  scopeType: 'platform' | 'tenant'
  tenantId?: string
  environment?: RuntimeEnvironment
  changes: VersionedProposedChange[]
  actorId: string
  actorVisibleTenantIds?: Set<string>
  actorAuthorization?: ActorAuthzContext
}): Promise<{
  planId: string
  digest: string
  expiresAt: string
  ok: boolean
  decision: ConfigPlanDecision
  diff: PlanDiffItem[]
  blockingReasons: unknown[]
  approvalRequirements: ApprovalRequirement[]
  affectedTenants: string[]
  resourceKeys: string[]
  sourceRevision: number | null
}> {
  const { documents, revisions } = await loadAppliedConfigSnapshot()
  const opts = loadRuntimeOptions()
  const quotaLimitsMap = await loadTenantQuotaLimitsMap()
  const actorAuthorization = params.actorAuthorization ?? (await loadActorAuthzContext(params.actorId)) ?? undefined

  // Resolve sourceRevision rollback documents on the server (never trust client-submitted rollback payload)
  const resolvedChanges: ProposedChangeItem[] = []
  let capturedSourceRev: number | null = null
  for (const ch of params.changes) {
    const key = makeResourceKey({
      kind: ch.kind,
      metadata: { id: ch.id, tenantId: ch.tenantId, environment: ch.environment }
    })
    if (typeof ch.sourceRevision === 'number') {
      const histDoc = await loadRevisionDocument(key, ch.sourceRevision)
      if (!histDoc) {
        return {
          planId: randomUUID(),
          digest: '',
          expiresAt: new Date(Date.now() + 900_000).toISOString(),
          ok: false,
          decision: 'blocked',
          diff: [],
          blockingReasons: [{ code: 'source_revision_not_found', path: key, message: `Could not find revision v${ch.sourceRevision}.` }],
          approvalRequirements: [],
          affectedTenants: [],
          resourceKeys: [key],
          sourceRevision: ch.sourceRevision
        }
      }
      capturedSourceRev = ch.sourceRevision
      resolvedChanges.push({
        op: 'update',
        kind: ch.kind,
        id: ch.id,
        tenantId: ch.tenantId,
        environment: ch.environment,
        expectedRevision: ch.expectedRevision,
        document: histDoc,
        reason: ch.reason ?? `Restore to v${ch.sourceRevision}`
      })
    } else {
      resolvedChanges.push(ch)
    }
  }

  const baseCommit = 'versioned'
  const evalResult = evaluateConfigPlan({
    baseCommit,
    actorId: params.actorId,
    scopeType: params.scopeType,
    tenantId: params.tenantId,
    existingDocuments: documents,
    existingRevisions: revisions,
    changes: resolvedChanges,
    approvedEndpoints: opts.endpoints.length ? opts.endpoints : undefined,
    approvedCredentials: opts.credentials.length ? opts.credentials : undefined,
    requirePlatformAdmin: documents.some((d) => d.kind === 'RoleBinding'),
    actorVisibleTenantIds: params.actorVisibleTenantIds,
    actorAuthorization
  })

  const risk = classifyVersionedPlanRisk({
    diff: evalResult.diff,
    blockingReasons: evalResult.blockingReasons,
    approvalRequirements: evalResult.approvalRequirements,
    existingDocuments: documents,
    nextDocuments: evalResult.nextDocuments,
    tenantQuotaLimitsMap: quotaLimitsMap
  })

  const resourceKeys = resolvedChanges.map((c) =>
    makeResourceKey({
      kind: c.kind,
      metadata: { id: c.id, tenantId: c.tenantId, environment: c.environment }
    })
  )

  const planId = randomUUID()
  const expiresAt = new Date(Date.now() + 900_000).toISOString()
  const ok = risk.decision === 'direct' || risk.decision === 'review'

  await cpDb.query(
    `INSERT INTO cp_config_plans
      (id, scope_type, tenant_id, environment, base_commit, digest, policy_version,
       changes, diff, blocking_reasons, approval_requirements, created_by, expires_at,
       decision, resource_keys, source_revision)
     VALUES ($1,$2,$3,$4,$5,$6,'versioned-v1',$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [
      planId,
      params.scopeType,
      params.tenantId ?? null,
      params.environment ?? null,
      baseCommit,
      evalResult.digest,
      JSON.stringify(resolvedChanges),
      JSON.stringify(evalResult.diff),
      JSON.stringify(risk.blockingReasons),
      JSON.stringify(risk.approvalRequirements),
      params.actorId,
      expiresAt,
      risk.decision,
      resourceKeys,
      capturedSourceRev
    ]
  )

  return {
    planId,
    digest: evalResult.digest,
    expiresAt,
    ok,
    decision: risk.decision,
    diff: evalResult.diff,
    blockingReasons: risk.blockingReasons,
    approvalRequirements: risk.approvalRequirements,
    affectedTenants: evalResult.affectedTenants,
    resourceKeys,
    sourceRevision: capturedSourceRev
  }
}

async function applySingleChangeInTx(
  client: PoolClient,
  params: {
    ch: ProposedChangeItem
    nextDoc: ConfigResourceDocument | null
    prevDoc: ConfigResourceDocument | null
    prevRevision: number | null
    reason: string
    actorId: string
    actorName: string
    approvers: Array<{ reviewerId: string; role: string; tenantId?: string | null }>
    source: 'versioned' | 'rollback'
    requestId: string
    changeId: string | null
    restoredFromRevision: number | null
  }
): Promise<{ key: string; previousRevision: number | null; revision: number }> {
  const { ch, nextDoc, prevDoc, prevRevision } = params
  const key = makeResourceKey({
    kind: ch.kind,
    metadata: { id: ch.id, tenantId: ch.tenantId, environment: ch.environment }
  })
  let newRevision = (prevRevision ?? 0) + 1

  if (ch.kind === 'Tenant') {
    if (ch.op === 'delete') {
      const r = await client.query<{ revision: number }>(
        `UPDATE cp_tenants SET status = 'disabled', revision = revision + 1, updated_at = NOW() WHERE id = $1 RETURNING revision`,
        [ch.id]
      )
      newRevision = r.rows[0]?.revision ?? newRevision
    } else if (nextDoc) {
      const r = await client.query<{ revision: number }>(
        `INSERT INTO cp_tenants (id, org_unit_id, name, isolation_mode, environments, quota, status, applied_commit, revision, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,'active','versioned',1,NOW())
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           org_unit_id = EXCLUDED.org_unit_id,
           isolation_mode = EXCLUDED.isolation_mode,
           environments = EXCLUDED.environments,
           quota = EXCLUDED.quota,
           revision = cp_tenants.revision + 1,
           updated_at = NOW()
         RETURNING revision`,
        [
          nextDoc.metadata.id,
          String(nextDoc.spec.orgUnitId),
          String(nextDoc.spec.name),
          String(nextDoc.spec.isolationMode ?? 'dedicated_schema'),
          (nextDoc.spec.environments as string[]) ?? ['DEV', 'UAT', 'PROD'],
          JSON.stringify(nextDoc.spec.quota ?? {})
        ]
      )
      newRevision = r.rows[0]?.revision ?? newRevision
    }
  } else if (ch.kind === 'Team') {
    if (ch.op === 'delete') {
      await client.query(`DELETE FROM cp_teams WHERE id = $1`, [ch.id])
    } else if (nextDoc) {
      const r = await client.query<{ revision: number }>(
        `INSERT INTO cp_teams (id, name, slug, description, tenant_id, member_source, applied_commit, revision, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,'versioned',1,NOW())
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           description = EXCLUDED.description,
           revision = cp_teams.revision + 1,
           updated_at = NOW()
         RETURNING revision`,
        [
          nextDoc.metadata.id,
          String(nextDoc.spec.name),
          String(nextDoc.spec.slug ?? nextDoc.metadata.id),
          String(nextDoc.spec.description ?? ''),
          nextDoc.metadata.tenantId ?? null,
          String(nextDoc.spec.memberSource ?? 'local')
        ]
      )
      newRevision = r.rows[0]?.revision ?? newRevision
    }
  } else if (ch.kind === 'Runtime') {
    if (ch.op === 'delete') {
      await client.query(`UPDATE cp_runtimes SET enabled = FALSE, revision = revision + 1, updated_at = NOW() WHERE id = $1`, [ch.id])
    } else if (nextDoc) {
      const r = await client.query<{ revision: number }>(
        `UPDATE cp_runtimes SET name = $2, enabled = COALESCE($3, enabled), revision = revision + 1, updated_at = NOW()
         WHERE id = $1 RETURNING revision`,
        [nextDoc.metadata.id, String(nextDoc.spec.name), typeof nextDoc.spec.enabled === 'boolean' ? nextDoc.spec.enabled : null]
      )
      newRevision = r.rows[0]?.revision ?? newRevision
    }
  } else if (ch.kind === 'RoleBinding') {
    if (ch.op === 'delete') {
      await client.query(`DELETE FROM cp_role_bindings WHERE id = $1`, [ch.id])
    } else if (nextDoc) {
      const r = await client.query<{ revision: number }>(
        `INSERT INTO cp_role_bindings (id, subject_type, subject_id, team_id, tenant_id, environment, runtime_id, role, sensitive_actions, applied_commit, revision)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'versioned',1)
         ON CONFLICT (id) DO UPDATE SET
           role = EXCLUDED.role,
           sensitive_actions = EXCLUDED.sensitive_actions,
           revision = cp_role_bindings.revision + 1
         RETURNING revision`,
        [
          nextDoc.metadata.id,
          String(nextDoc.spec.subjectType),
          String(nextDoc.spec.subjectId),
          nextDoc.spec.teamId ? String(nextDoc.spec.teamId) : null,
          nextDoc.metadata.tenantId ?? null,
          nextDoc.metadata.environment ?? null,
          nextDoc.spec.runtimeId ? String(nextDoc.spec.runtimeId) : null,
          String(nextDoc.spec.role),
          (nextDoc.spec.sensitiveActions as string[]) ?? []
        ]
      )
      newRevision = r.rows[0]?.revision ?? newRevision
    }
  } else if (ch.kind === 'SharedService') {
    if (ch.op === 'delete') {
      const r = await client.query<{ revision: number }>(
        `UPDATE cp_shared_services SET status = 'disabled', revision = revision + 1, updated_at = NOW()
         WHERE provider_tenant_id = $1 AND environment = $2 AND id = $3 RETURNING revision`,
        [ch.tenantId, ch.environment, ch.id]
      )
      newRevision = r.rows[0]?.revision ?? newRevision
    } else if (nextDoc) {
      const comp = nextDoc.spec.component as { kind: string; id: string }
      const r = await client.query<{ revision: number }>(
        `INSERT INTO cp_shared_services
          (id, provider_tenant_id, environment, owner_team_id, service_category, runtime_id,
           component_kind, component_id, contract_version, input_schema_ref, output_schema_ref,
           data_classes, visibility, allowed_tenant_ids, isolation, status, applied_commit, revision, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'active','versioned',1,NOW())
         ON CONFLICT (provider_tenant_id, environment, id) DO UPDATE SET
           visibility = EXCLUDED.visibility,
           allowed_tenant_ids = EXCLUDED.allowed_tenant_ids,
           data_classes = EXCLUDED.data_classes,
           revision = cp_shared_services.revision + 1,
           updated_at = NOW()
         RETURNING revision`,
        [
          nextDoc.metadata.id,
          nextDoc.metadata.tenantId!,
          nextDoc.metadata.environment!,
          String(nextDoc.spec.ownerTeamId),
          String(nextDoc.spec.serviceCategory),
          String(nextDoc.spec.runtimeId),
          comp.kind,
          comp.id,
          String(nextDoc.spec.contractVersion),
          String(nextDoc.spec.inputSchemaRef),
          String(nextDoc.spec.outputSchemaRef),
          (nextDoc.spec.dataClasses as string[]) ?? [],
          String(nextDoc.spec.visibility ?? 'private'),
          (nextDoc.spec.allowedTenantIds as string[]) ?? [],
          String(nextDoc.spec.isolation ?? 'consumer-tenant')
        ]
      )
      newRevision = r.rows[0]?.revision ?? newRevision
    }
  } else if (ch.kind === 'ServiceSubscription') {
    if (ch.op === 'delete') {
      const r = await client.query<{ revision: number }>(
        `UPDATE cp_service_subscriptions SET status = 'revoked', revision = revision + 1, updated_at = NOW()
         WHERE consumer_tenant_id = $1 AND environment = $2 AND id = $3 RETURNING revision`,
        [ch.tenantId, ch.environment, ch.id]
      )
      newRevision = r.rows[0]?.revision ?? newRevision
    } else if (nextDoc) {
      const r = await client.query<{ revision: number }>(
        `INSERT INTO cp_service_subscriptions
          (id, consumer_tenant_id, environment, provider_tenant_id, publication_id, contract_version,
           consumer_runtime_id, workflow_id, step_id, actions, max_concurrent_runs, timeout_seconds,
           expires_at, status, approval_evidence, applied_commit, revision, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'active',$14,'versioned',1,NOW())
         ON CONFLICT (consumer_tenant_id, environment, id) DO UPDATE SET
           max_concurrent_runs = EXCLUDED.max_concurrent_runs,
           timeout_seconds = EXCLUDED.timeout_seconds,
           expires_at = EXCLUDED.expires_at,
           status = 'active',
           approval_evidence = EXCLUDED.approval_evidence,
           revision = cp_service_subscriptions.revision + 1,
           updated_at = NOW()
         RETURNING revision`,
        [
          nextDoc.metadata.id,
          nextDoc.metadata.tenantId!,
          nextDoc.metadata.environment!,
          String(nextDoc.spec.providerTenantId),
          String(nextDoc.spec.publicationId),
          String(nextDoc.spec.contractVersion),
          String(nextDoc.spec.consumerRuntimeId),
          String(nextDoc.spec.workflowId),
          String(nextDoc.spec.stepId),
          (nextDoc.spec.actions as string[]) ?? ['invoke'],
          Number(nextDoc.spec.maxConcurrentRuns ?? 5),
          Number(nextDoc.spec.timeoutSeconds ?? 30),
          String(nextDoc.spec.expiresAt),
          JSON.stringify(params.approvers)
        ]
      )
      newRevision = r.rows[0]?.revision ?? newRevision
    }
  }

  // Record immutable revision snapshot in cp_config_revisions
  const diffSum = diffDocumentSpecs(prevDoc, ch.op === 'delete' ? null : nextDoc)
  await client.query(
    `INSERT INTO cp_config_revisions
      (id, resource_key, kind, resource_id, tenant_id, environment, revision, previous_revision,
       schema_version, spec_snapshot, diff_summary, reason, actor_id, actor_name, approvers,
       source, request_id, change_id, restored_from_revision)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
    [
      randomUUID(),
      key,
      ch.kind,
      ch.id,
      ch.tenantId ?? null,
      ch.environment ?? null,
      newRevision,
      prevRevision,
      CONFIG_API_VERSION,
      ch.op === 'delete' ? null : JSON.stringify(nextDoc),
      JSON.stringify(diffSum),
      params.reason,
      params.actorId,
      params.actorName,
      JSON.stringify(params.approvers),
      params.source,
      params.requestId,
      params.changeId,
      params.restoredFromRevision
    ]
  )

  return { key, previousRevision: prevRevision, revision: newRevision }
}

export async function commitOrSubmitVersionedChange(params: {
  scopeType: 'platform' | 'tenant'
  tenantId?: string
  planId: string
  digest: string
  intent: ConfigChangeIntent
  reason: string
  idempotencyKey: string
  actorId: string
  actorName: string
  requestId: string
}): Promise<
  | {
      ok: true
      httpStatus: 200 | 202
      status: ConfigChangeStatus
      changeId: string
      changeRevision: number
      results?: Array<{ key: string; previousRevision: number | null; revision: number }>
      approvalRequirements?: ApprovalRequirement[]
      deduplicated: boolean
    }
  | { ok: false; status: 400 | 403 | 404 | 409 | 412 | 422; code: string; details?: unknown }
> {
  // 1. Check idempotency FIRST (even if revision has since advanced!)
  const existing = await cpDb.query<{
    id: string
    plan_id: string
    digest: string
    status: ConfigChangeStatus
    change_revision: number
    approval_requirements: ApprovalRequirement[]
  }>(
    `SELECT id, plan_id, digest, status, change_revision, approval_requirements
     FROM cp_config_changes
     WHERE created_by = $1 AND scope_type = $2 AND COALESCE(tenant_id, '') = $3 AND idempotency_key = $4`,
    [params.actorId, params.scopeType, params.tenantId ?? '', params.idempotencyKey]
  )
  if (existing.rows[0]) {
    const row = existing.rows[0]
    if (row.plan_id === params.planId && row.digest === params.digest) {
      return {
        ok: true,
        httpStatus: row.status === 'applied' ? 200 : 202,
        status: row.status,
        changeId: row.id,
        changeRevision: row.change_revision,
        approvalRequirements: row.approval_requirements ?? [],
        deduplicated: true
      }
    }
    return { ok: false, status: 409, code: 'idempotency_key_conflict' }
  }

  // 2. Load plan
  const planRes = await cpDb.query<{
    id: string
    scope_type: 'platform' | 'tenant'
    tenant_id: string | null
    environment: RuntimeEnvironment | null
    digest: string
    changes: ProposedChangeItem[]
    decision: ConfigPlanDecision
    resource_keys: string[]
    source_revision: number | null
    expires_at: Date | string
  }>(
    `SELECT id, scope_type, tenant_id, environment, digest, changes, decision,
            resource_keys, source_revision, expires_at
     FROM cp_config_plans WHERE id = $1`,
    [params.planId]
  )
  const plan = planRes.rows[0]
  if (!plan || plan.scope_type !== params.scopeType || (params.tenantId ?? null) !== plan.tenant_id) {
    return { ok: false, status: 404, code: 'plan_not_found' }
  }
  if (plan.digest !== params.digest) {
    return { ok: false, status: 409, code: 'plan_digest_mismatch' }
  }
  const expMs = plan.expires_at instanceof Date ? plan.expires_at.getTime() : Date.parse(String(plan.expires_at))
  if (expMs <= Date.now()) {
    return { ok: false, status: 409, code: 'plan_expired' }
  }

  // 3. Re-verify live authz, revisions, and risk decision!
  const actorAuthz = await loadActorAuthzContext(params.actorId)
  if (!actorAuthz) return { ok: false, status: 403, code: 'forbidden_out_of_scope' }

  const { documents, revisions } = await loadAppliedConfigSnapshot()
  const quotaLimitsMap = await loadTenantQuotaLimitsMap()
  const reeval = evaluateConfigPlan({
    baseCommit: 'versioned',
    actorId: params.actorId,
    scopeType: params.scopeType,
    tenantId: params.tenantId,
    existingDocuments: documents,
    existingRevisions: revisions,
    changes: plan.changes,
    requirePlatformAdmin: documents.some((d) => d.kind === 'RoleBinding'),
    actorAuthorization: actorAuthz
  })
  const risk = classifyVersionedPlanRisk({
    diff: reeval.diff,
    blockingReasons: reeval.blockingReasons,
    approvalRequirements: reeval.approvalRequirements,
    existingDocuments: documents,
    nextDocuments: reeval.nextDocuments,
    tenantQuotaLimitsMap: quotaLimitsMap
  })

  if (risk.decision === 'blocked') {
    if (risk.blockingReasons.some((b) => b.code.startsWith('forbidden_'))) {
      return { ok: false, status: 403, code: 'forbidden_out_of_scope', details: risk.blockingReasons }
    }
    if (risk.blockingReasons.some((b) => b.code === 'revision_conflict')) {
      return { ok: false, status: 412, code: 'revision_conflict', details: risk.blockingReasons }
    }
    return { ok: false, status: 422, code: 'plan_blocked', details: risk.blockingReasons }
  }
  if (risk.decision === 'no_change') {
    return { ok: false, status: 409, code: 'no_effective_change' }
  }

  // Enforce strict intent matching (never silently downgrade or auto-submit!)
  if (params.intent === 'save' && risk.decision !== 'direct') {
    return { ok: false, status: 409, code: 'review_required', details: risk.approvalRequirements }
  }
  if (params.intent === 'submit' && risk.decision !== 'review') {
    return { ok: false, status: 409, code: 'decision_mismatch' }
  }
  if (params.intent === 'submit' && !params.reason.trim()) {
    return { ok: false, status: 400, code: 'reason_required' }
  }

  // Check if any target resource already has an active in_review request (CFG-11 rule 3)
  const conflictRes = await cpDb.query<{ id: string }>(
    `SELECT id FROM cp_config_changes
     WHERE status = 'in_review' AND resource_keys && $1::text[]
     LIMIT 1`,
    [plan.resource_keys]
  )
  if (conflictRes.rows[0]) {
    return { ok: false, status: 409, code: 'pending_change_exists', details: { changeId: conflictRes.rows[0].id } }
  }

  const changeId = randomUUID()
  const finalReason = params.reason.trim() || 'Save configuration changes directly'

  if (params.intent === 'save') {
    const prevByKey = new Map(documents.map((d) => [makeResourceKey(d), d]))
    const nextByKey = new Map(reeval.nextDocuments.map((d) => [makeResourceKey(d), d]))

    const results = await cpDb.withTransaction(async (client) => {
      if (!(await lockConfigRevisionTargets(client, plan.changes))) return null
      await client.query(
        `INSERT INTO cp_config_changes
          (id, scope_type, tenant_id, environment, plan_id, digest, idempotency_key,
           reason, status, intent, change_revision, pr_ref, base_commit, affected_tenants,
           approval_requirements, resource_keys, source_revision, created_by, request_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'applied','save',1,NULL,'versioned',$9,'[]'::jsonb,$10,$11,$12,$13)`,
        [
          changeId,
          params.scopeType,
          params.tenantId ?? null,
          plan.environment,
          params.planId,
          params.digest,
          params.idempotencyKey,
          finalReason,
          reeval.affectedTenants,
          plan.resource_keys,
          plan.source_revision,
          params.actorId,
          params.requestId
        ]
      )
      const appliedItems: Array<{ key: string; previousRevision: number | null; revision: number }> = []
      for (const ch of plan.changes) {
        const key = makeResourceKey({
          kind: ch.kind,
          metadata: { id: ch.id, tenantId: ch.tenantId, environment: ch.environment }
        })
        const res = await applySingleChangeInTx(client, {
          ch,
          prevDoc: prevByKey.get(key) ?? null,
          nextDoc: nextByKey.get(key) ?? null,
          prevRevision: revisions.get(key) ?? null,
          reason: finalReason,
          actorId: params.actorId,
          actorName: params.actorName,
          approvers: [],
          source: plan.source_revision !== null ? 'rollback' : 'versioned',
          requestId: params.requestId,
          changeId,
          restoredFromRevision: plan.source_revision
        })
        appliedItems.push(res)
      }
      return appliedItems
    })

    if (!results) return { ok: false, status: 409, code: 'revision_conflict' }

    invalidateFleetCache()
    await emitAuditEvent({
      actorId: params.actorId,
      actorName: params.actorName,
      action: 'config.versioned.direct_save',
      resourceType: 'config_change',
      resourceId: changeId,
      result: 'allow',
      requestId: params.requestId,
      metadata: { scopeType: params.scopeType, tenantId: params.tenantId ?? null, appliedCount: results.length }
    })

    return {
      ok: true,
      httpStatus: 200,
      status: 'applied',
      changeId,
      changeRevision: 1,
      results,
      deduplicated: false
    }
  }

  // Review submit path (202 in_review)
  await cpDb.query(
    `INSERT INTO cp_config_changes
      (id, scope_type, tenant_id, environment, plan_id, digest, idempotency_key,
       reason, status, intent, change_revision, pr_ref, base_commit, affected_tenants,
       approval_requirements, resource_keys, source_revision, created_by, request_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'in_review','submit',1,NULL,'versioned',$9,$10,$11,$12,$13,$14)`,
    [
      changeId,
      params.scopeType,
      params.tenantId ?? null,
      plan.environment,
      params.planId,
      params.digest,
      params.idempotencyKey,
      finalReason,
      reeval.affectedTenants,
      JSON.stringify(risk.approvalRequirements),
      plan.resource_keys,
      plan.source_revision,
      params.actorId,
      params.requestId
    ]
  )

  await emitAuditEvent({
    actorId: params.actorId,
    actorName: params.actorName,
    action: 'config.versioned.submit',
    resourceType: 'config_change',
    resourceId: changeId,
    result: 'allow',
    requestId: params.requestId,
    metadata: { scopeType: params.scopeType, tenantId: params.tenantId ?? null, requirementCount: risk.approvalRequirements.length }
  })

  return {
    ok: true,
    httpStatus: 202,
    status: 'in_review',
    changeId,
    changeRevision: 1,
    approvalRequirements: risk.approvalRequirements,
    deduplicated: false
  }
}

function findEligibleRoleForReviewer(params: {
  reviewerAuthz: ActorAuthzContext
  reviewerId: string
  authorId: string
  missingRequirements: ApprovalRequirement[]
  existingApprovals: Array<{ reviewerId: string; role: string; tenantId?: string | null }>
}): ApprovalRequirement | null {
  if (params.reviewerId === params.authorId) return null // No self-approval!

  const alreadyCrossParty = params.existingApprovals.some(
    (a) => a.reviewerId === params.reviewerId && (a.role === 'tenant_reviewer' || a.role === 'provider_reviewer')
  )

  for (const req of params.missingRequirements) {
    if (req.role === 'platform_reviewer') {
      if (params.reviewerAuthz.isPlatformAdmin) return req
    } else if (req.role === 'tenant_reviewer' || req.role === 'provider_reviewer') {
      if (alreadyCrossParty) continue // One person cannot represent both sides!
      if (req.tenantId && params.reviewerAuthz.tenantIds.includes(req.tenantId)) {
        if (params.reviewerAuthz.isPlatformAdmin || params.reviewerAuthz.managedScopes.length > 0) {
          return req
        }
      }
    }
  }
  return null
}

/**
 * CFG-12: Record an in-platform approve or reject decision.
 * Enforces no self-approval, no duplicate voting, optimistic changeRevision, idempotency,
 * and atomic apply upon the final required approval.
 */
export async function recordVersionedDecision(params: {
  scopeType: 'platform' | 'tenant'
  tenantId?: string
  changeId: string
  decision: ConfigChangeDecision
  reason: string
  expectedChangeRevision: number
  idempotencyKey: string
  reviewerId: string
  reviewerName: string
  requestId: string
}): Promise<
  | {
      ok: true
      changeId: string
      status: ConfigChangeStatus
      changeRevision: number
      missingApprovals: ApprovalRequirement[]
      results?: Array<{ key: string; previousRevision: number | null; revision: number }>
      idempotent: boolean
    }
  | { ok: false; status: 400 | 403 | 404 | 409 | 412; code: string; details?: unknown }
> {
  if (params.decision === 'reject' && !params.reason.trim()) {
    return { ok: false, status: 400, code: 'reject_reason_required' }
  }

  // Idempotency check
  const idemRes = await cpDb.query<{ id: string }>(
    `SELECT id FROM cp_config_change_decisions WHERE change_id = $1 AND reviewer_id = $2 AND idempotency_key = $3`,
    [params.changeId, params.reviewerId, params.idempotencyKey]
  )
  if (idemRes.rows[0]) {
    const chRes = await cpDb.query<{ status: ConfigChangeStatus; change_revision: number }>(
      `SELECT status, change_revision FROM cp_config_changes WHERE id = $1`,
      [params.changeId]
    )
    if (chRes.rows[0]) {
      return {
        ok: true,
        changeId: params.changeId,
        status: chRes.rows[0].status,
        changeRevision: chRes.rows[0].change_revision,
        missingApprovals: [],
        idempotent: true
      }
    }
  }

  const chRes = await cpDb.query<{
    id: string
    scope_type: 'platform' | 'tenant'
    tenant_id: string | null
    affected_tenants: string[]
    plan_id: string
    status: ConfigChangeStatus
    change_revision: number
    approval_requirements: ApprovalRequirement[]
    created_by: string
    reason: string
    source_revision: number | null
  }>(`SELECT * FROM cp_config_changes WHERE id = $1`, [params.changeId])
  const change = chRes.rows[0]
  if (!change) return { ok: false, status: 404, code: 'change_not_found' }

  if (params.scopeType === 'tenant') {
    const visible =
      change.tenant_id === params.tenantId ||
      (Array.isArray(change.affected_tenants) && change.affected_tenants.includes(params.tenantId!))
    if (!visible) return { ok: false, status: 404, code: 'change_not_found' }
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

  const reviewerAuthz = await loadActorAuthzContext(params.reviewerId)
  if (!reviewerAuthz) return { ok: false, status: 403, code: 'forbidden_out_of_scope' }

  const existingDecRes = await cpDb.query<{
    reviewer_id: string
    role: string
    tenant_id: string | null
    decision: 'approve' | 'reject'
  }>(
    `SELECT reviewer_id, role, tenant_id, decision FROM cp_config_change_decisions WHERE change_id = $1`,
    [params.changeId]
  )
  const existingApprovals = existingDecRes.rows.map((r) => ({
    reviewerId: r.reviewer_id,
    role: r.role,
    tenantId: r.tenant_id,
    decision: r.decision
  }))

  const requirements = Array.isArray(change.approval_requirements) ? change.approval_requirements : []
  const preProgress = evaluateApprovalProgress({
    authorId: change.created_by,
    requirements,
    approvals: existingApprovals
  })

  const matchedReq = findEligibleRoleForReviewer({
    reviewerAuthz,
    reviewerId: params.reviewerId,
    authorId: change.created_by,
    missingRequirements: preProgress.missing,
    existingApprovals
  })
  if (!matchedReq) {
    return { ok: false, status: 403, code: 'forbidden_not_eligible_reviewer' }
  }

  // Handle reject
  if (params.decision === 'reject') {
    const upd = await cpDb.query<{ change_revision: number }>(
      `UPDATE cp_config_changes
       SET status = 'rejected', change_revision = change_revision + 1, error_summary = $2, updated_at = NOW()
       WHERE id = $1 AND status = 'in_review' AND change_revision = $3
       RETURNING change_revision`,
      [params.changeId, params.reason.trim(), params.expectedChangeRevision]
    )
    if (!upd.rows[0]) {
      return { ok: false, status: 409, code: 'change_revision_conflict' }
    }
    await cpDb.query(
      `INSERT INTO cp_config_change_decisions
        (id, change_id, reviewer_id, reviewer_name, role, tenant_id, decision, reason, idempotency_key)
       VALUES ($1,$2,$3,$4,$5,$6,'reject',$7,$8)
       ON CONFLICT DO NOTHING`,
      [
        randomUUID(),
        params.changeId,
        params.reviewerId,
        params.reviewerName,
        matchedReq.role,
        matchedReq.tenantId ?? null,
        params.reason.trim(),
        params.idempotencyKey
      ]
    )
    await emitAuditEvent({
      actorId: params.reviewerId,
      actorName: params.reviewerName,
      action: 'config.versioned.reject',
      resourceType: 'config_change',
      resourceId: params.changeId,
      result: 'allow',
      requestId: params.requestId,
      metadata: { reason: params.reason.trim(), role: matchedReq.role }
    })
    return {
      ok: true,
      changeId: params.changeId,
      status: 'rejected',
      changeRevision: upd.rows[0].change_revision,
      missingApprovals: [],
      idempotent: false
    }
  }

  // Handle approve
  const nextApprovals = [
    ...existingApprovals,
    { reviewerId: params.reviewerId, role: matchedReq.role, tenantId: matchedReq.tenantId ?? null, decision: 'approve' as const }
  ]
  const progress = evaluateApprovalProgress({
    authorId: change.created_by,
    requirements,
    approvals: nextApprovals
  })

  if (!progress.satisfied) {
    // Partial approval: record vote and remain in_review
    const upd = await cpDb.query<{ change_revision: number }>(
      `UPDATE cp_config_changes
       SET change_revision = change_revision + 1, updated_at = NOW()
       WHERE id = $1 AND status = 'in_review' AND change_revision = $2
       RETURNING change_revision`,
      [params.changeId, params.expectedChangeRevision]
    )
    if (!upd.rows[0]) {
      return { ok: false, status: 409, code: 'change_revision_conflict' }
    }
    await cpDb.query(
      `INSERT INTO cp_config_change_decisions
        (id, change_id, reviewer_id, reviewer_name, role, tenant_id, decision, reason, idempotency_key)
       VALUES ($1,$2,$3,$4,$5,$6,'approve',$7,$8)`,
      [
        randomUUID(),
        params.changeId,
        params.reviewerId,
        params.reviewerName,
        matchedReq.role,
        matchedReq.tenantId ?? null,
        params.reason.trim(),
        params.idempotencyKey
      ]
    )
    return {
      ok: true,
      changeId: params.changeId,
      status: 'in_review',
      changeRevision: upd.rows[0].change_revision,
      missingApprovals: progress.missing,
      idempotent: false
    }
  }

  // Final approval: re-validate author, current state & apply atomically in one transaction!
  const planRes = await cpDb.query<{ changes: ProposedChangeItem[] }>(
    `SELECT changes FROM cp_config_plans WHERE id = $1`,
    [change.plan_id]
  )
  const changes = planRes.rows[0]?.changes ?? []
  const authorAuthz = await loadActorAuthzContext(change.created_by)
  if (!authorAuthz) {
    return { ok: false, status: 409, code: 'author_permission_revoked' }
  }
  const { documents, revisions } = await loadAppliedConfigSnapshot()
  const reeval = evaluateConfigPlan({
    baseCommit: 'versioned',
    actorId: change.created_by,
    scopeType: change.scope_type,
    tenantId: change.tenant_id ?? undefined,
    existingDocuments: documents,
    existingRevisions: revisions,
    changes,
    requirePlatformAdmin: documents.some((d) => d.kind === 'RoleBinding'),
    actorAuthorization: authorAuthz
  })

  if (!reeval.ok) {
    const upd = await cpDb.query<{ change_revision: number }>(
      `UPDATE cp_config_changes
       SET status = 'blocked', blocked_reasons = $2, change_revision = change_revision + 1, updated_at = NOW()
       WHERE id = $1 AND status = 'in_review' AND change_revision = $3
       RETURNING change_revision`,
      [params.changeId, JSON.stringify(reeval.blockingReasons), params.expectedChangeRevision]
    )
    return {
      ok: true,
      changeId: params.changeId,
      status: 'blocked',
      changeRevision: upd.rows[0]?.change_revision ?? params.expectedChangeRevision + 1,
      missingApprovals: [],
      idempotent: false
    }
  }

  const prevByKey = new Map(documents.map((d) => [makeResourceKey(d), d]))
  const nextByKey = new Map(reeval.nextDocuments.map((d) => [makeResourceKey(d), d]))
  const approverList = nextApprovals
    .filter((a) => a.decision === 'approve')
    .map((a) => ({ reviewerId: a.reviewerId, role: a.role, tenantId: a.tenantId }))

  const txOut = await cpDb.withTransaction(async (client) => {
    if (!(await lockConfigRevisionTargets(client, changes))) return null
    const upd = await client.query<{ change_revision: number }>(
      `UPDATE cp_config_changes
       SET status = 'applied', change_revision = change_revision + 1,
           approvals = $2, updated_at = NOW()
       WHERE id = $1 AND status = 'in_review' AND change_revision = $3
       RETURNING change_revision`,
      [params.changeId, JSON.stringify(approverList), params.expectedChangeRevision]
    )
    if (!upd.rows[0]) {
      return null
    }
    await client.query(
      `INSERT INTO cp_config_change_decisions
        (id, change_id, reviewer_id, reviewer_name, role, tenant_id, decision, reason, idempotency_key)
       VALUES ($1,$2,$3,$4,$5,$6,'approve',$7,$8)`,
      [
        randomUUID(),
        params.changeId,
        params.reviewerId,
        params.reviewerName,
        matchedReq.role,
        matchedReq.tenantId ?? null,
        params.reason.trim(),
        params.idempotencyKey
      ]
    )
    const appliedItems: Array<{ key: string; previousRevision: number | null; revision: number }> = []
    for (const ch of changes) {
      const key = makeResourceKey({
        kind: ch.kind,
        metadata: { id: ch.id, tenantId: ch.tenantId, environment: ch.environment }
      })
      const r = await applySingleChangeInTx(client, {
        ch,
        prevDoc: prevByKey.get(key) ?? null,
        nextDoc: nextByKey.get(key) ?? null,
        prevRevision: revisions.get(key) ?? null,
        reason: change.reason,
        actorId: change.created_by,
        actorName: '',
        approvers: approverList,
        source: change.source_revision !== null ? 'rollback' : 'versioned',
        requestId: params.requestId,
        changeId: params.changeId,
        restoredFromRevision: change.source_revision
      })
      appliedItems.push(r)
    }
    return { changeRevision: upd.rows[0].change_revision, appliedItems }
  })

  if (!txOut) {
    return { ok: false, status: 409, code: 'change_revision_conflict' }
  }

  invalidateFleetCache()
  await emitAuditEvent({
    actorId: params.reviewerId,
    actorName: params.reviewerName,
    action: 'config.versioned.approve_and_apply',
    resourceType: 'config_change',
    resourceId: params.changeId,
    result: 'allow',
    requestId: params.requestId,
    metadata: { appliedCount: txOut.appliedItems.length }
  })

  return {
    ok: true,
    changeId: params.changeId,
    status: 'applied',
    changeRevision: txOut.changeRevision,
    missingApprovals: [],
    results: txOut.appliedItems,
    idempotent: false
  }
}

export async function listConfigRevisions(params: {
  scopeType: 'platform' | 'tenant'
  tenantId?: string
  kind?: ConfigResourceKind | null
  resourceId?: string | null
  environment?: RuntimeEnvironment | null
  page?: number
  pageSize?: number
}) {
  const page = Math.max(1, params.page ?? 1)
  const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 25))
  const conditions: string[] = []
  const values: unknown[] = []

  if (params.scopeType === 'tenant') {
    values.push(params.tenantId)
    conditions.push(`tenant_id = $${values.length}`)
  }
  if (params.kind) {
    values.push(params.kind)
    conditions.push(`kind = $${values.length}`)
  }
  if (params.resourceId) {
    values.push(params.resourceId)
    conditions.push(`resource_id = $${values.length}`)
  }
  if (params.environment) {
    values.push(params.environment)
    conditions.push(`environment = $${values.length}`)
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
  const res = await cpDb.query<{
    id: string
    resource_key: string
    kind: string
    resource_id: string
    tenant_id: string | null
    environment: string | null
    revision: number
    previous_revision: number | null
    schema_version: string
    spec_snapshot: ConfigResourceDocument | null
    diff_summary: unknown
    reason: string
    actor_id: string
    actor_name: string
    approvers: unknown[]
    source: string
    request_id: string
    change_id: string | null
    restored_from_revision: number | null
    created_at: Date | string
  }>(`SELECT * FROM cp_config_revisions ${where} ORDER BY created_at DESC, revision DESC LIMIT 200`, values)

  const totalItems = res.rows.length
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize))
  const slice = res.rows.slice((page - 1) * pageSize, page * pageSize)

  return {
    pagination: { page, pageSize, totalItems, totalPages },
    items: slice.map((r) => ({
      id: r.id,
      resourceKey: r.resource_key,
      kind: r.kind,
      resourceId: r.resource_id,
      tenantId: r.tenant_id,
      environment: r.environment,
      revision: r.revision,
      previousRevision: r.previous_revision,
      schemaVersion: r.schema_version,
      snapshot: r.spec_snapshot,
      diffSummary: r.diff_summary,
      reason: r.reason,
      actorId: r.actor_id,
      actorName: r.actor_name,
      approvers: Array.isArray(r.approvers) ? r.approvers : [],
      source: r.source,
      requestId: r.request_id,
      changeId: r.change_id,
      restoredFromRevision: r.restored_from_revision,
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at)
    }))
  }
}

export function isUserEligibleToReview(params: {
  actorAuthz: ActorAuthzContext
  actorId: string
  authorId: string
  requirements: ApprovalRequirement[]
  existingApprovals: Array<{ reviewerId: string; role: string; tenantId?: string | null; decision: 'approve' | 'reject' }>
}): boolean {
  const progress = evaluateApprovalProgress({
    authorId: params.authorId,
    requirements: params.requirements,
    approvals: params.existingApprovals
  })
  return Boolean(
    findEligibleRoleForReviewer({
      reviewerAuthz: params.actorAuthz,
      reviewerId: params.actorId,
      authorId: params.authorId,
      missingRequirements: progress.missing,
      existingApprovals: params.existingApprovals
    })
  )
}

export function checkHasDelegatedAccess(
  authz: ActorAuthzContext,
  teamId: string | null | undefined,
  env: RuntimeEnvironment | null | undefined
) {
  return hasDelegatedScope(authz, teamId, env)
}
