import { createHash, randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { emitAuditEvent } from './audit'
import { getGitOpsSourceConfig, loadRuntimeOptions } from './config'
import {
  CONFIG_API_VERSION,
  evaluateConfigPlan,
  makeResourceKey,
  validateSnapshotGraph,
  verifyMergeAndApprovalEvidence,
  type ActorAuthzContext,
  type ApprovalRequirement,
  type ConfigResourceDocument,
  type GitMergeEvidence,
  type ProposedChangeItem,
  type ResourceKey
} from './configAsCode'
import { canonicalJson } from './configYaml'
import { cpDb } from './db'
import { invalidateFleetCache } from './fleet'
import { getDelegatedTeamAdminScopes, isPlatformAdminFromBindings } from './rbac'
import type {
  ConfigChangeStatus,
  ConfigSyncState,
  FixedRole,
  Principal,
  RoleBindingRecord,
  RuntimeEnvironment,
  SensitiveAction,
  ServiceCategory
} from './types'

export type SyncStateRecord = {
  scopeKey: string
  desiredCommit: string | null
  appliedCommit: string | null
  lastCheckedAt: string | null
  syncState: ConfigSyncState
  driftItems: unknown[]
  errorReason: string | null
  snapshotHash: string | null
  revision: number
}

export async function getSyncState(scopeKey = 'global'): Promise<SyncStateRecord> {
  const res = await cpDb.query<{
    scope_key: string
    desired_commit: string | null
    applied_commit: string | null
    last_checked_at: Date | string | null
    sync_state: ConfigSyncState
    drift_items: unknown[]
    error_reason: string | null
    snapshot_hash: string | null
    revision: number
  }>(
    `SELECT scope_key, desired_commit, applied_commit, last_checked_at,
            sync_state, drift_items, error_reason, snapshot_hash, revision
     FROM cp_config_sync_state WHERE scope_key = $1`,
    [scopeKey]
  )
  const row = res.rows[0]
  if (!row) {
    return {
      scopeKey,
      desiredCommit: null,
      appliedCommit: null,
      lastCheckedAt: null,
      syncState: 'Unknown',
      driftItems: [],
      errorReason: null,
      snapshotHash: null,
      revision: 0
    }
  }
  return {
    scopeKey: row.scope_key,
    desiredCommit: row.desired_commit,
    appliedCommit: row.applied_commit,
    lastCheckedAt:
      row.last_checked_at instanceof Date
        ? row.last_checked_at.toISOString()
        : row.last_checked_at,
    syncState: row.sync_state,
    driftItems: Array.isArray(row.drift_items) ? row.drift_items : [],
    errorReason: row.error_reason,
    snapshotHash: row.snapshot_hash,
    revision: row.revision
  }
}

/**
 * Load all currently applied ConfigResourceDocuments and their revision numbers from PostgreSQL.
 */
export async function loadAppliedConfigSnapshot(): Promise<{
  documents: ConfigResourceDocument[]
  revisions: Map<ResourceKey, number>
}> {
  const documents: ConfigResourceDocument[] = []
  const revisions = new Map<ResourceKey, number>()

  const [tenantsRes, teamsRes, runtimesRes, bindingsRes, servicesRes, subsRes] = await Promise.all([
    cpDb.query<{
      id: string
      org_unit_id: string
      name: string
      isolation_mode: string
      environments: string[]
      quota: Record<string, number>
      revision: number
    }>(`SELECT id, org_unit_id, name, isolation_mode, environments, quota, revision FROM cp_tenants WHERE status = 'active' ORDER BY id`),
    cpDb.query<{
      id: string
      name: string
      slug: string
      description: string
      tenant_id: string | null
      member_source: string
      revision: number
    }>(`SELECT id, name, slug, description, tenant_id, member_source, revision FROM cp_teams WHERE tenant_id IS NOT NULL ORDER BY id`),
    cpDb.query<{
      id: string
      name: string
      environment: RuntimeEnvironment
      team_id: string
      tenant_id: string | null
      endpoint_id: string
      credential_mode: string
      credential_id: string | null
      team_credentials: Record<string, string>
      enabled: boolean
      service_category: string | null
      runtime_scope: string
      revision: number
    }>(`SELECT id, name, environment, team_id, tenant_id, endpoint_id, credential_mode, credential_id, team_credentials, enabled, service_category, runtime_scope, revision FROM cp_runtimes WHERE tenant_id IS NOT NULL ORDER BY id`),
    cpDb.query<{
      id: string
      subject_type: string
      subject_id: string
      team_id: string | null
      tenant_id: string | null
      environment: RuntimeEnvironment | null
      runtime_id: string | null
      role: string
      sensitive_actions: string[]
      revision: number
    }>(`SELECT id, subject_type, subject_id, team_id, tenant_id, environment, runtime_id, role, sensitive_actions, revision FROM cp_role_bindings ORDER BY id`),
    cpDb.query<{
      id: string
      provider_tenant_id: string
      environment: RuntimeEnvironment
      owner_team_id: string
      service_category: ServiceCategory
      runtime_id: string
      component_kind: string
      component_id: string
      contract_version: string
      input_schema_ref: string
      output_schema_ref: string
      data_classes: string[]
      visibility: string
      allowed_tenant_ids: string[]
      isolation: string
      revision: number
    }>(`SELECT id, provider_tenant_id, environment, owner_team_id, service_category, runtime_id, component_kind, component_id, contract_version, input_schema_ref, output_schema_ref, data_classes, visibility, allowed_tenant_ids, isolation, revision FROM cp_shared_services WHERE status = 'active' ORDER BY id`),
    cpDb.query<{
      id: string
      consumer_tenant_id: string
      environment: RuntimeEnvironment
      provider_tenant_id: string
      publication_id: string
      contract_version: string
      consumer_runtime_id: string
      workflow_id: string
      step_id: string
      actions: string[]
      max_concurrent_runs: number
      timeout_seconds: number
      expires_at: Date | string
      revision: number
    }>(`SELECT id, consumer_tenant_id, environment, provider_tenant_id, publication_id, contract_version, consumer_runtime_id, workflow_id, step_id, actions, max_concurrent_runs, timeout_seconds, expires_at, revision FROM cp_service_subscriptions WHERE status = 'active' ORDER BY id`)
  ])

  for (const r of tenantsRes.rows) {
    const doc: ConfigResourceDocument = {
      apiVersion: CONFIG_API_VERSION,
      kind: 'Tenant',
      metadata: { id: r.id },
      spec: {
        orgUnitId: r.org_unit_id,
        name: r.name,
        isolationMode: r.isolation_mode,
        environments: [...(r.environments ?? [])].sort(),
        quota: r.quota ?? {}
      }
    }
    documents.push(doc)
    revisions.set(makeResourceKey(doc), r.revision)
  }

  for (const r of teamsRes.rows) {
    const doc: ConfigResourceDocument = {
      apiVersion: CONFIG_API_VERSION,
      kind: 'Team',
      metadata: { id: r.id, tenantId: r.tenant_id! },
      spec: {
        name: r.name,
        slug: r.slug,
        description: r.description,
        memberSource: r.member_source
      }
    }
    documents.push(doc)
    revisions.set(makeResourceKey(doc), r.revision)
  }

  for (const r of runtimesRes.rows) {
    const spec: Record<string, unknown> = {
      name: r.name,
      ownerTeamId: r.team_id,
      endpointId: r.endpoint_id,
      credentialMode: r.credential_mode,
      enabled: r.enabled,
      runtimeScope: r.runtime_scope
    }
    if (r.credential_id) spec.credentialRef = r.credential_id
    if (r.service_category) spec.serviceCategory = r.service_category
    const doc: ConfigResourceDocument = {
      apiVersion: CONFIG_API_VERSION,
      kind: 'Runtime',
      metadata: { id: r.id, tenantId: r.tenant_id!, environment: r.environment },
      spec
    }
    documents.push(doc)
    revisions.set(makeResourceKey(doc), r.revision)
  }

  for (const r of bindingsRes.rows) {
    const doc: ConfigResourceDocument = {
      apiVersion: CONFIG_API_VERSION,
      kind: 'RoleBinding',
      metadata: {
        id: r.id,
        ...(r.tenant_id ? { tenantId: r.tenant_id } : {}),
        ...(r.environment ? { environment: r.environment } : {})
      },
      spec: {
        subjectType: r.subject_type,
        subjectId: r.subject_id,
        ...(r.team_id ? { teamId: r.team_id } : {}),
        ...(r.runtime_id ? { runtimeId: r.runtime_id } : {}),
        role: r.role,
        sensitiveActions: r.sensitive_actions ?? []
      }
    }
    documents.push(doc)
    revisions.set(makeResourceKey(doc), r.revision)
  }

  for (const r of servicesRes.rows) {
    const doc: ConfigResourceDocument = {
      apiVersion: CONFIG_API_VERSION,
      kind: 'SharedService',
      metadata: { id: r.id, tenantId: r.provider_tenant_id, environment: r.environment },
      spec: {
        ownerTeamId: r.owner_team_id,
        serviceCategory: r.service_category,
        runtimeId: r.runtime_id,
        component: { kind: r.component_kind, id: r.component_id },
        contractVersion: r.contract_version,
        inputSchemaRef: r.input_schema_ref,
        outputSchemaRef: r.output_schema_ref,
        dataClasses: r.data_classes ?? [],
        visibility: r.visibility,
        allowedTenantIds: r.allowed_tenant_ids ?? [],
        isolation: r.isolation
      }
    }
    documents.push(doc)
    revisions.set(makeResourceKey(doc), r.revision)
  }

  for (const r of subsRes.rows) {
    const doc: ConfigResourceDocument = {
      apiVersion: CONFIG_API_VERSION,
      kind: 'ServiceSubscription',
      metadata: { id: r.id, tenantId: r.consumer_tenant_id, environment: r.environment },
      spec: {
        providerTenantId: r.provider_tenant_id,
        publicationId: r.publication_id,
        contractVersion: r.contract_version,
        consumerRuntimeId: r.consumer_runtime_id,
        workflowId: r.workflow_id,
        stepId: r.step_id,
        actions: r.actions ?? ['invoke'],
        maxConcurrentRuns: r.max_concurrent_runs,
        timeoutSeconds: r.timeout_seconds,
        expiresAt: r.expires_at instanceof Date ? r.expires_at.toISOString() : String(r.expires_at)
      }
    }
    documents.push(doc)
    revisions.set(makeResourceKey(doc), r.revision)
  }

  return { documents, revisions }
}

/**
 * HYB-05: Load the actor's live authorization context from PostgreSQL.
 * Used at plan preview, change submission (re-verified against revocations), and resource YAML access.
 */
export async function loadActorAuthzContext(actorId: string): Promise<ActorAuthzContext | null> {
  const userRes = await cpDb.query<{
    id: string
    username: string
    display_name: string
    status: 'active' | 'disabled'
  }>(`SELECT id, username, display_name, status FROM cp_users WHERE id = $1`, [actorId])
  const u = userRes.rows[0]
  if (!u || u.status !== 'active') return null

  const [teamsRes, tenantsRes, bindingsRes] = await Promise.all([
    cpDb.query<{ team_id: string }>(`SELECT team_id FROM cp_team_members WHERE user_id = $1`, [actorId]),
    cpDb.query<{ tenant_id: string }>(
      `SELECT m.tenant_id
       FROM cp_tenant_members m
       JOIN cp_tenants t ON t.id = m.tenant_id
       WHERE m.user_id = $1 AND t.status = 'active'`,
      [actorId]
    ),
    cpDb.query<{
      id: string
      subject_type: 'user' | 'team'
      subject_id: string
      team_id: string | null
      environment: RuntimeEnvironment | null
      runtime_id: string | null
      role: FixedRole
      sensitive_actions: SensitiveAction[]
      revision: number
    }>(`SELECT id, subject_type, subject_id, team_id, environment, runtime_id, role, sensitive_actions, revision FROM cp_role_bindings`)
  ])

  const teamIds = teamsRes.rows.map((r) => r.team_id)
  const tenantIds = tenantsRes.rows.map((r) => r.tenant_id)
  const bindings: RoleBindingRecord[] = bindingsRes.rows.map((r) => ({
    id: r.id,
    subjectType: r.subject_type,
    subjectId: r.subject_id,
    teamId: r.team_id,
    environment: r.environment,
    runtimeId: r.runtime_id,
    role: r.role,
    sensitiveActions: r.sensitive_actions ?? [],
    revision: r.revision
  }))
  const syntheticPrincipal: Principal = {
    id: u.id,
    username: u.username,
    displayName: u.display_name,
    status: u.status,
    issuer: 'local',
    subject: null,
    teamIds,
    tenantIds,
    sessionId: '',
    expiresAt: '',
    csrfTokenHash: ''
  }

  return {
    isPlatformAdmin: isPlatformAdminFromBindings(syntheticPrincipal, bindings),
    managedScopes: getDelegatedTeamAdminScopes(syntheticPrincipal, bindings),
    teamIds,
    tenantIds
  }
}

/**
 * CFG-03: Create and persist a non-mutating Plan preview.
 */
export async function createConfigPlan(params: {
  scopeType: 'platform' | 'tenant'
  tenantId?: string
  environment?: RuntimeEnvironment
  baseCommit: string
  changes: ProposedChangeItem[]
  actorId: string
  actorVisibleTenantIds?: Set<string>
  actorAuthorization?: ActorAuthzContext
}): Promise<{
  planId: string
  baseCommit: string
  digest: string
  policyVersion: string
  expiresAt: string
  ok: boolean
  diff: unknown[]
  blockingReasons: unknown[]
  approvalRequirements: ApprovalRequirement[]
  affectedTenants: string[]
}> {
  const { documents, revisions } = await loadAppliedConfigSnapshot()
  const opts = loadRuntimeOptions()
  const gitOps = getGitOpsSourceConfig()
  const actorAuthorization = params.actorAuthorization ?? (await loadActorAuthzContext(params.actorId)) ?? undefined

  const evaluation = evaluateConfigPlan({
    baseCommit: params.baseCommit,
    actorId: params.actorId,
    scopeType: params.scopeType,
    tenantId: params.tenantId,
    existingDocuments: documents,
    existingRevisions: revisions,
    changes: params.changes,
    approvedEndpoints: opts.endpoints.length ? opts.endpoints : undefined,
    approvedCredentials: opts.credentials.length ? opts.credentials : undefined,
    requirePlatformAdmin: documents.some((d) => d.kind === 'RoleBinding'),
    actorVisibleTenantIds: params.actorVisibleTenantIds,
    actorAuthorization
  })

  const planId = randomUUID()
  const expiresAt = new Date(Date.now() + gitOps.planTtlSeconds * 1000).toISOString()

  await cpDb.query(
    `INSERT INTO cp_config_plans
      (id, scope_type, tenant_id, environment, base_commit, digest, policy_version,
       changes, diff, blocking_reasons, approval_requirements, created_by, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [
      planId,
      params.scopeType,
      params.tenantId ?? null,
      params.environment ?? null,
      params.baseCommit,
      evaluation.digest,
      gitOps.policyVersion,
      JSON.stringify(params.changes),
      JSON.stringify(evaluation.diff),
      JSON.stringify(evaluation.blockingReasons),
      JSON.stringify(evaluation.approvalRequirements),
      params.actorId,
      expiresAt
    ]
  )

  return {
    planId,
    baseCommit: params.baseCommit,
    digest: evaluation.digest,
    policyVersion: gitOps.policyVersion,
    expiresAt,
    ok: evaluation.ok,
    diff: evaluation.diff,
    blockingReasons: evaluation.blockingReasons,
    approvalRequirements: evaluation.approvalRequirements,
    affectedTenants: evaluation.affectedTenants
  }
}

export type SubmitChangeResult =
  | { ok: true; status: 202; changeId: string; prRef: string; changeStatus: ConfigChangeStatus; deduplicated: boolean }
  | { ok: false; status: 403 | 404 | 409 | 412 | 422; code: string; details?: unknown }

/**
 * CFG-03: Submit a previously computed Plan as a Change Request (PR).
 * Enforces Idempotency-Key deduplication, plan expiry (409), revision/baseCommit conflicts (412),
 * and policy/schema blocking reasons (422).
 */
export async function submitConfigChange(params: {
  scopeType: 'platform' | 'tenant'
  tenantId?: string
  planId: string
  digest: string
  reason: string
  idempotencyKey: string
  actorId: string
  actorName: string
  requestId: string
}): Promise<SubmitChangeResult> {
  // 1. Check idempotency key first
  const existing = await cpDb.query<{
    id: string
    plan_id: string
    digest: string
    status: ConfigChangeStatus
    pr_ref: string | null
  }>(
    `SELECT id, plan_id, digest, status, pr_ref
     FROM cp_config_changes
     WHERE created_by = $1 AND scope_type = $2 AND COALESCE(tenant_id, '') = $3 AND idempotency_key = $4`,
    [params.actorId, params.scopeType, params.tenantId ?? '', params.idempotencyKey]
  )
  if (existing.rows[0]) {
    const row = existing.rows[0]
    if (row.plan_id === params.planId && row.digest === params.digest) {
      return {
        ok: true,
        status: 202,
        changeId: row.id,
        prRef: row.pr_ref ?? `pr/${row.id.slice(0, 8)}`,
        changeStatus: row.status,
        deduplicated: true
      }
    }
    return { ok: false, status: 409, code: 'idempotency_key_conflict' }
  }

  // 2. Load plan & verify scope, digest, expiry
  const planRes = await cpDb.query<{
    id: string
    scope_type: 'platform' | 'tenant'
    tenant_id: string | null
    environment: RuntimeEnvironment | null
    base_commit: string
    digest: string
    changes: ProposedChangeItem[]
    blocking_reasons: unknown[]
    approval_requirements: ApprovalRequirement[]
    created_by: string
    expires_at: Date | string
  }>(
    `SELECT id, scope_type, tenant_id, environment, base_commit, digest,
            changes, blocking_reasons, approval_requirements, created_by, expires_at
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
  if (Array.isArray(plan.blocking_reasons) && plan.blocking_reasons.length > 0) {
    return { ok: false, status: 422, code: 'plan_blocked', details: plan.blocking_reasons }
  }

  // 3. Re-verify current baseCommit, revisions, AND live actor authorization against applied state
  const actorAuthorization = await loadActorAuthzContext(params.actorId)
  if (!actorAuthorization) {
    return { ok: false, status: 403, code: 'forbidden_out_of_scope' }
  }
  const syncState = await getSyncState('global')
  if (syncState.appliedCommit && plan.base_commit !== syncState.appliedCommit) {
    return { ok: false, status: 412, code: 'base_commit_stale' }
  }
  const { documents, revisions } = await loadAppliedConfigSnapshot()
  const recheck = evaluateConfigPlan({
    baseCommit: plan.base_commit,
    actorId: params.actorId,
    scopeType: params.scopeType,
    tenantId: params.tenantId,
    existingDocuments: documents,
    existingRevisions: revisions,
    changes: plan.changes,
    requirePlatformAdmin: documents.some((d) => d.kind === 'RoleBinding'),
    actorAuthorization
  })
  if (!recheck.ok) {
    const hasAuthzErr = recheck.blockingReasons.some((r) =>
      r.code.startsWith('forbidden_')
    )
    if (hasAuthzErr) {
      return {
        ok: false,
        status: 403,
        code: 'forbidden_out_of_scope',
        details: recheck.blockingReasons
      }
    }
    const hasRevConflict = recheck.blockingReasons.some((r) => r.code === 'revision_conflict')
    return {
      ok: false,
      status: hasRevConflict ? 412 : 422,
      code: hasRevConflict ? 'revision_conflict' : 'plan_revalidation_failed',
      details: recheck.blockingReasons
    }
  }

  const changeId = randomUUID()
  const prRef = `pr/${changeId.slice(0, 8)}`
  await cpDb.query(
    `INSERT INTO cp_config_changes
      (id, scope_type, tenant_id, environment, plan_id, digest, idempotency_key,
       reason, status, pr_ref, base_commit, affected_tenants, created_by, request_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'in_review',$9,$10,$11,$12,$13)`,
    [
      changeId,
      params.scopeType,
      params.tenantId ?? null,
      plan.environment,
      params.planId,
      params.digest,
      params.idempotencyKey,
      params.reason,
      prRef,
      plan.base_commit,
      recheck.affectedTenants,
      params.actorId,
      params.requestId
    ]
  )

  await emitAuditEvent({
    actorId: params.actorId,
    actorName: params.actorName,
    action: 'config.change.submit',
    resourceType: 'config_change',
    resourceId: changeId,
    result: 'allow',
    requestId: params.requestId,
    metadata: {
      scopeType: params.scopeType,
      tenantId: params.tenantId ?? null,
      planId: params.planId,
      prRef
    }
  })

  return { ok: true, status: 202, changeId, prRef, changeStatus: 'in_review', deduplicated: false }
}

/**
 * CFG-03 / CFG-04 / CFG-05: Trusted sync worker apply function (NEVER exposed as a browser API).
 * Applies a verified, merged snapshot atomically in a single PostgreSQL transaction with
 * optimistic locking, stale-commit rejection, and idempotent redelivery.
 */
export async function applyTrustedConfigSnapshot(params: {
  scopeKey?: string
  expectedPreviousCommit: string | null
  desiredCommit: string
  documents: ConfigResourceDocument[]
  changeId?: string
  mergeEvidence?: GitMergeEvidence
  approvalRequirements?: ApprovalRequirement[]
  syncActorId: string
  requestId: string
  injectFailureBeforeCommit?: boolean
}): Promise<{ ok: true; appliedCommit: string; idempotent: boolean } | { ok: false; code: string; reasons?: string[] }> {
  const scopeKey = params.scopeKey ?? 'global'
  const gitOps = getGitOpsSourceConfig()

  // Verify merge & approval evidence if provided
  if (params.mergeEvidence) {
    const verified = verifyMergeAndApprovalEvidence({
      trustedRepoId: gitOps.repoId,
      trustedBranch: gitOps.protectedBranch,
      expectedBaseCommit: params.expectedPreviousCommit ?? params.mergeEvidence.baseCommit,
      expectedDigest: params.mergeEvidence.diffDigest,
      requirements: params.approvalRequirements ?? [],
      evidence: params.mergeEvidence
    })
    if (!verified.ok) {
      return { ok: false, code: 'approval_verification_failed', reasons: verified.reasons }
    }
  }

  // Validate full snapshot graph before opening DB transaction
  const graph = validateSnapshotGraph(params.documents)
  if (!graph.ok) {
    return {
      ok: false,
      code: 'snapshot_validation_failed',
      reasons: graph.issues.map((i) => `${i.code}:${i.path}`)
    }
  }

  const snapshotHash = createHash('sha256').update(canonicalJson(params.documents)).digest('hex')

  try {
    const result = await cpDb.withTransaction(async (client: PoolClient) => {
      // Lock sync state row
      await client.query(
        `INSERT INTO cp_config_sync_state (scope_key, sync_state)
         VALUES ($1, 'Unknown')
         ON CONFLICT (scope_key) DO NOTHING`,
        [scopeKey]
      )
      const stateRes = await client.query<{
        applied_commit: string | null
        snapshot_hash: string | null
        revision: number
      }>(
        `SELECT applied_commit, snapshot_hash, revision
         FROM cp_config_sync_state WHERE scope_key = $1 FOR UPDATE`,
        [scopeKey]
      )
      const current = stateRes.rows[0]

      // Idempotent redelivery of same commit & snapshot
      if (current.applied_commit === params.desiredCommit && current.snapshot_hash === snapshotHash) {
        await client.query(
          `UPDATE cp_config_sync_state SET last_checked_at = NOW(), sync_state = 'Synced' WHERE scope_key = $1`,
          [scopeKey]
        )
        return { ok: true as const, appliedCommit: params.desiredCommit, idempotent: true }
      }

      // Reject stale / out-of-order sync job
      if (current.applied_commit !== null && params.expectedPreviousCommit !== current.applied_commit) {
        return {
          ok: false as const,
          code: 'stale_sync_commit',
          reasons: [`Expected previous commit ${params.expectedPreviousCommit}, current applied is ${current.applied_commit}`]
        }
      }

      if (params.changeId) {
        const chRes = await client.query<{ status: ConfigChangeStatus }>(
          `SELECT status FROM cp_config_changes WHERE id = $1 FOR UPDATE`,
          [params.changeId]
        )
        if (chRes.rows[0]?.status === 'withdrawn') {
          return {
            ok: false as const,
            code: 'change_withdrawn',
            reasons: ['Cannot apply a change request that has already been withdrawn.']
          }
        }
      }

      // Upsert Tenants
      for (const doc of params.documents.filter((d) => d.kind === 'Tenant')) {
        await client.query(
          `INSERT INTO cp_tenants (id, org_unit_id, name, isolation_mode, environments, quota, status, applied_commit, revision, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,'active',$7,1,NOW())
           ON CONFLICT (id) DO UPDATE SET
             org_unit_id = EXCLUDED.org_unit_id,
             name = EXCLUDED.name,
             isolation_mode = EXCLUDED.isolation_mode,
             environments = EXCLUDED.environments,
             quota = EXCLUDED.quota,
             applied_commit = EXCLUDED.applied_commit,
             revision = cp_tenants.revision + 1,
             updated_at = NOW()`,
          [
            doc.metadata.id,
            String(doc.spec.orgUnitId),
            String(doc.spec.name),
            String(doc.spec.isolationMode ?? 'dedicated_schema'),
            (doc.spec.environments as string[]) ?? ['DEV', 'UAT', 'PROD'],
            JSON.stringify(doc.spec.quota ?? {}),
            params.desiredCommit
          ]
        )
      }

      // Upsert SharedServices
      for (const doc of params.documents.filter((d) => d.kind === 'SharedService')) {
        const comp = doc.spec.component as { kind: string; id: string }
        await client.query(
          `INSERT INTO cp_shared_services
            (id, provider_tenant_id, environment, owner_team_id, service_category, runtime_id,
             component_kind, component_id, contract_version, input_schema_ref, output_schema_ref,
             data_classes, visibility, allowed_tenant_ids, isolation, status, applied_commit, revision, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'active',$16,1,NOW())
           ON CONFLICT (provider_tenant_id, environment, id) DO UPDATE SET
             owner_team_id = EXCLUDED.owner_team_id,
             service_category = EXCLUDED.service_category,
             runtime_id = EXCLUDED.runtime_id,
             data_classes = EXCLUDED.data_classes,
             visibility = EXCLUDED.visibility,
             allowed_tenant_ids = EXCLUDED.allowed_tenant_ids,
             isolation = EXCLUDED.isolation,
             applied_commit = EXCLUDED.applied_commit,
             revision = cp_shared_services.revision + 1,
             updated_at = NOW()`,
          [
            doc.metadata.id,
            doc.metadata.tenantId!,
            doc.metadata.environment!,
            String(doc.spec.ownerTeamId),
            String(doc.spec.serviceCategory),
            String(doc.spec.runtimeId),
            comp.kind,
            comp.id,
            String(doc.spec.contractVersion),
            String(doc.spec.inputSchemaRef),
            String(doc.spec.outputSchemaRef),
            (doc.spec.dataClasses as string[]) ?? [],
            String(doc.spec.visibility ?? 'private'),
            (doc.spec.allowedTenantIds as string[]) ?? [],
            String(doc.spec.isolation ?? 'consumer-tenant'),
            params.desiredCommit
          ]
        )
      }

      // Upsert ServiceSubscriptions
      for (const doc of params.documents.filter((d) => d.kind === 'ServiceSubscription')) {
        await client.query(
          `INSERT INTO cp_service_subscriptions
            (id, consumer_tenant_id, environment, provider_tenant_id, publication_id, contract_version,
             consumer_runtime_id, workflow_id, step_id, actions, max_concurrent_runs, timeout_seconds,
             expires_at, status, approval_evidence, applied_commit, revision, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'active',$14,$15,1,NOW())
           ON CONFLICT (consumer_tenant_id, environment, id) DO UPDATE SET
             max_concurrent_runs = EXCLUDED.max_concurrent_runs,
             timeout_seconds = EXCLUDED.timeout_seconds,
             expires_at = EXCLUDED.expires_at,
             status = 'active',
             approval_evidence = EXCLUDED.approval_evidence,
             applied_commit = EXCLUDED.applied_commit,
             revision = cp_service_subscriptions.revision + 1,
             updated_at = NOW()`,
          [
            doc.metadata.id,
            doc.metadata.tenantId!,
            doc.metadata.environment!,
            String(doc.spec.providerTenantId),
            String(doc.spec.publicationId),
            String(doc.spec.contractVersion),
            String(doc.spec.consumerRuntimeId),
            String(doc.spec.workflowId),
            String(doc.spec.stepId),
            (doc.spec.actions as string[]) ?? ['invoke'],
            Number(doc.spec.maxConcurrentRuns ?? 5),
            Number(doc.spec.timeoutSeconds ?? 30),
            String(doc.spec.expiresAt),
            JSON.stringify(params.mergeEvidence?.approvals ?? []),
            params.desiredCommit
          ]
        )
      }

      if (params.injectFailureBeforeCommit) {
        throw new Error('simulated_transaction_abort')
      }

      // Update sync state
      await client.query(
        `UPDATE cp_config_sync_state
         SET desired_commit = $1,
             applied_commit = $1,
             last_checked_at = NOW(),
             sync_state = 'Synced',
             drift_items = '[]'::jsonb,
             error_reason = NULL,
             snapshot_hash = $2,
             revision = revision + 1,
             updated_at = NOW()
         WHERE scope_key = $3`,
        [params.desiredCommit, snapshotHash, scopeKey]
      )

      if (params.changeId) {
        await client.query(
          `UPDATE cp_config_changes
           SET status = 'applied',
               desired_commit = $1,
               applied_commit = $1,
               approvals = $2,
               updated_at = NOW()
           WHERE id = $3`,
          [params.desiredCommit, JSON.stringify(params.mergeEvidence?.approvals ?? []), params.changeId]
        )
      }

      return { ok: true as const, appliedCommit: params.desiredCommit, idempotent: false }
    })

    if (result.ok && !result.idempotent) {
      // CFG-05: Invalidate caches immediately after applied snapshot commit
      invalidateFleetCache()
      await emitAuditEvent({
        actorId: params.syncActorId,
        actorName: 'config-sync-controller',
        action: 'config.snapshot.apply',
        resourceType: 'config_sync',
        resourceId: scopeKey,
        result: 'allow',
        requestId: params.requestId,
        metadata: {
          appliedCommit: params.desiredCommit,
          changeId: params.changeId ?? null,
          prRef: params.mergeEvidence?.prRef ?? null
        }
      })
    }
    return result
  } catch (err) {
    return {
      ok: false,
      code: 'apply_transaction_failed',
      reasons: [err instanceof Error ? err.message : 'transaction_aborted']
    }
  }
}

/**
 * CFG-07: Persist an independent emergency suspension.
 * Survives sync, restart, review expiry, and revert PRs.
 */
export async function createEmergencySuspension(params: {
  targetKind: 'Runtime' | 'ServiceSubscription'
  targetId: string
  tenantId: string
  providerTenantId?: string | null
  publicationId?: string | null
  environment: RuntimeEnvironment
  reason: string
  reviewAt: string
  ticketId: string
  actorId: string
  actorName: string
  requestId: string
}): Promise<{ suspensionId: string }> {
  const suspensionId = randomUUID()
  await cpDb.query(
    `INSERT INTO cp_config_suspensions
      (id, target_kind, target_id, tenant_id, provider_tenant_id, publication_id,
       environment, reason, review_at, ticket_id, actor_id, active, request_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,TRUE,$12)`,
    [
      suspensionId,
      params.targetKind,
      params.targetId,
      params.tenantId,
      params.providerTenantId ?? null,
      params.publicationId ?? null,
      params.environment,
      params.reason,
      params.reviewAt,
      params.ticketId,
      params.actorId,
      params.requestId
    ]
  )

  invalidateFleetCache(params.targetKind === 'Runtime' ? params.targetId : undefined)
  await emitAuditEvent({
    actorId: params.actorId,
    actorName: params.actorName,
    action: 'config.suspension.create',
    resourceType: params.targetKind.toLowerCase(),
    resourceId: params.targetId,
    result: 'allow',
    requestId: params.requestId,
    metadata: {
      suspensionId,
      tenantId: params.tenantId,
      environment: params.environment,
      ticketId: params.ticketId
    }
  })
  return { suspensionId }
}

/**
 * CFG-07: Explicit unlock requires independent approver (not the creator) & reason.
 */
export async function unlockEmergencySuspension(params: {
  suspensionId: string
  approverId: string
  approverName: string
  unlockReason: string
  requestId: string
}): Promise<{ ok: true } | { ok: false; code: string }> {
  const res = await cpDb.query<{ id: string; actor_id: string; active: boolean; target_kind: string; target_id: string }>(
    `SELECT id, actor_id, active, target_kind, target_id FROM cp_config_suspensions WHERE id = $1`,
    [params.suspensionId]
  )
  const row = res.rows[0]
  if (!row || !row.active) return { ok: false, code: 'suspension_not_found' }
  if (row.actor_id === params.approverId) {
    return { ok: false, code: 'independent_unlock_approver_required' }
  }
  await cpDb.query(
    `UPDATE cp_config_suspensions
     SET active = FALSE, unlocked_by = $1, unlocked_at = NOW(), unlock_reason = $2
     WHERE id = $3`,
    [params.approverId, params.unlockReason, params.suspensionId]
  )
  invalidateFleetCache(row.target_kind === 'Runtime' ? row.target_id : undefined)
  await emitAuditEvent({
    actorId: params.approverId,
    actorName: params.approverName,
    action: 'config.suspension.unlock',
    resourceType: row.target_kind.toLowerCase(),
    resourceId: row.target_id,
    result: 'allow',
    requestId: params.requestId,
    metadata: { suspensionId: params.suspensionId }
  })
  return { ok: true }
}

export type WithdrawChangeResult =
  | { ok: true; changeId: string; status: 'withdrawn'; idempotent: boolean }
  | { ok: false; status: 403 | 404 | 409; code: string }

/**
 * HYB-07: Withdraw a pending (in_review) config change request.
 * Only the original submitter may withdraw. Idempotent when already withdrawn.
 * Never mutates applied configuration.
 */
export async function withdrawConfigChange(params: {
  scopeType: 'platform' | 'tenant'
  tenantId?: string
  changeId: string
  actorId: string
  actorName: string
  requestId: string
}): Promise<WithdrawChangeResult> {
  const res = await cpDb.query<{
    id: string
    scope_type: 'platform' | 'tenant'
    tenant_id: string | null
    affected_tenants: string[]
    status: ConfigChangeStatus
    created_by: string
    pr_ref: string | null
  }>(
    `SELECT id, scope_type, tenant_id, affected_tenants, status, created_by, pr_ref
     FROM cp_config_changes WHERE id = $1`,
    [params.changeId]
  )
  const row = res.rows[0]
  if (!row) return { ok: false, status: 404, code: 'change_not_found' }

  if (params.scopeType === 'tenant') {
    const inTenant =
      row.tenant_id === params.tenantId ||
      (Array.isArray(row.affected_tenants) && row.affected_tenants.includes(params.tenantId!))
    if (!inTenant) return { ok: false, status: 404, code: 'change_not_found' }
  } else if (row.scope_type !== 'platform') {
    return { ok: false, status: 404, code: 'change_not_found' }
  }

  if (row.created_by !== params.actorId) {
    return { ok: false, status: 403, code: 'forbidden_not_submitter' }
  }

  if (row.status === 'withdrawn') {
    return { ok: true, changeId: row.id, status: 'withdrawn', idempotent: true }
  }

  if (row.status !== 'in_review') {
    return { ok: false, status: 409, code: 'change_not_withdrawable' }
  }

  const upd = await cpDb.query<{ id: string }>(
    `UPDATE cp_config_changes
     SET status = 'withdrawn', updated_at = NOW()
     WHERE id = $1 AND created_by = $2 AND status = 'in_review'
     RETURNING id`,
    [params.changeId, params.actorId]
  )
  if (!upd.rows[0]) {
    // Concurrent transition (e.g. merged/applied) won the race
    return { ok: false, status: 409, code: 'change_not_withdrawable' }
  }

  await emitAuditEvent({
    actorId: params.actorId,
    actorName: params.actorName,
    action: 'config.change.withdraw',
    resourceType: 'config_change',
    resourceId: row.id,
    result: 'allow',
    requestId: params.requestId,
    metadata: {
      scopeType: params.scopeType,
      tenantId: params.tenantId ?? null,
      prRef: row.pr_ref
    }
  })

  return { ok: true, changeId: row.id, status: 'withdrawn', idempotent: false }
}
