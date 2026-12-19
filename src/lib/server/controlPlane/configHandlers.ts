import { emitAuditEvent } from './audit'
import { getConfigManagementMode, isVersionedConfigEnabled } from './config'
import {
  configResourceForReader,
  evaluateResourceAccess,
  makeResourceKey,
  type ApprovalRequirement,
  type ConfigResourceDocument,
  type ResourceKey
} from './configAsCode'
import {
  createConfigPlan,
  createEmergencySuspension,
  getSyncState,
  loadActorAuthzContext,
  loadAppliedConfigSnapshot,
  submitConfigChange,
  withdrawConfigChange
} from './configStore'
import { serializeCanonicalYaml } from './configYaml'
import { cpDb } from './db'
import {
  cpError,
  cpJson,
  handleControlPlaneError,
  newRequestId,
  requireAuthenticated
} from './http'
import { loadUserTenantIds, requireTenantScope } from './tenants'
import type { ConfigChangeDecision, ConfigChangeIntent, ConfigResourceKind, RuntimeEnvironment } from './types'
import {
  commitOrSubmitVersionedChange,
  createVersionedPlan,
  isUserEligibleToReview,
  listConfigRevisions,
  loadTenantQuotaLimitsMap,
  recordVersionedDecision,
  type VersionedProposedChange
} from './versionedStore'

type ScopeInput =
  | { scopeType: 'platform' }
  | { scopeType: 'tenant'; pathTenantId: string }

async function resolveConfigAccess(
  request: Request,
  requestId: string,
  scopeInput: ScopeInput,
  options: { requireCsrf?: boolean; requireAdminForWrite?: boolean } = {}
) {
  const authResult = await requireAuthenticated(request, requestId, {
    requireCsrf: options.requireCsrf
  })
  if (!authResult.ok) return authResult

  const { principal, authz } = authResult
  const summary = await authz.getUserSummary(principal)
  const actorAuthz = await loadActorAuthzContext(principal.id)
  if (!actorAuthz) {
    return { ok: false as const, response: cpError(403, 'forbidden_account_inactive', requestId) }
  }

  if (scopeInput.scopeType === 'platform') {
    if (!summary.isPlatformAdmin) {
      return { ok: false as const, response: cpError(403, 'forbidden_platform_admin_required', requestId) }
    }
    return { ok: true as const, principal, authz, summary, actorAuthz, tenantId: undefined }
  }

  const tenantScope = await requireTenantScope(request, principal, requestId, {
    pathTenantId: scopeInput.pathTenantId,
    required: true
  })
  if (!tenantScope.ok) return tenantScope

  if (options.requireAdminForWrite && !actorAuthz.isPlatformAdmin && actorAuthz.managedScopes.length === 0) {
    return { ok: false as const, response: cpError(403, 'forbidden_proposer_required', requestId) }
  }

  return { ok: true as const, principal, authz, summary, actorAuthz, tenantId: tenantScope.tenantId! }
}

/**
 * GET C/resources (or /platform/config/resources)
 * Authorizes first, filters by environment/kind/id, paginates, and returns applied values & sanitized YAML.
 */
export async function handleGetConfigResources(request: Request, scopeInput: ScopeInput): Promise<Response> {
  const requestId = newRequestId()
  const access = await resolveConfigAccess(request, requestId, scopeInput)
  if (!access.ok) return access.response

  try {
    const url = new URL(request.url)
    const envRaw = url.searchParams.get('environment')?.trim().toUpperCase() || null
    const envFilter = envRaw && ['DEV', 'UAT', 'PROD'].includes(envRaw) ? (envRaw as RuntimeEnvironment) : null
    const kindFilter = (url.searchParams.get('kind')?.trim() || null) as ConfigResourceKind | null
    const idFilter = url.searchParams.get('id')?.trim() || null
    const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1)
    const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize') ?? 25) || 25))

    const { documents, revisions } = await loadAppliedConfigSnapshot()
    const existingMap = new Map<ResourceKey, ConfigResourceDocument>()
    for (const d of documents) {
      existingMap.set(makeResourceKey(d), d)
    }

    const visibleDocs = documents.filter((doc) => {
      if (scopeInput.scopeType === 'tenant') {
        if (doc.metadata.tenantId !== access.tenantId) return false
      }
      if (envFilter && doc.metadata.environment !== envFilter) return false
      if (kindFilter && doc.kind !== kindFilter) return false
      if (idFilter && doc.metadata.id !== idFilter) return false
      const resAccess = evaluateResourceAccess({ authz: access.actorAuthz, doc, existingMap })
      if (!configResourceForReader(doc, access.principal.id, resAccess.canViewYaml)) return false
      return true
    })

    const totalItems = visibleDocs.length
    const totalPages = Math.max(1, Math.ceil(totalItems / pageSize))
    const start = (page - 1) * pageSize
    const slice = visibleDocs.slice(start, start + pageSize)

    const syncState = await getSyncState('global')
    const configMode = getConfigManagementMode()
    const quotaLimitsMap = configMode === 'versioned' ? await loadTenantQuotaLimitsMap() : null

    return cpJson({
      configMode,
      scopeType: scopeInput.scopeType,
      tenantId: access.tenantId ?? null,
      appliedCommit: syncState.appliedCommit,
      pagination: { page, pageSize, totalItems, totalPages },
      items: slice.map((doc) => {
        const key = makeResourceKey(doc)
        const resAccess = evaluateResourceAccess({
          authz: access.actorAuthz,
          doc,
          existingMap
        })
        return {
          key,
          kind: doc.kind,
          id: doc.metadata.id,
          tenantId: doc.metadata.tenantId ?? null,
          environment: doc.metadata.environment ?? null,
          revision: revisions.get(key) ?? 1,
          applied: configResourceForReader(doc, access.principal.id, resAccess.canViewYaml),
          quotaLimits: doc.kind === 'Tenant' && quotaLimitsMap ? quotaLimitsMap.get(doc.metadata.id) ?? null : undefined,
          yaml: resAccess.canViewYaml ? serializeCanonicalYaml(doc) : null,
          availableActions: resAccess.availableActions
        }
      })
    })
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}

/**
 * POST C/plans (or /platform/config/plans)
 * Non-mutating preview of proposed changes (Form JSON or YAML).
 */
export async function handleCreateConfigPlan(request: Request, scopeInput: ScopeInput): Promise<Response> {
  const requestId = newRequestId()
  const access = await resolveConfigAccess(request, requestId, scopeInput, {
    requireCsrf: true,
    requireAdminForWrite: true
  })
  if (!access.ok) return access.response

  try {
    const body = (await request.json().catch(() => null)) as {
      baseCommit?: unknown
      environment?: unknown
      changes?: VersionedProposedChange[]
    } | null

    if (!Array.isArray(body?.changes) || body.changes.length === 0) {
      return cpError(400, 'invalid_plan_request', requestId)
    }
    const envRaw = typeof body.environment === 'string' ? body.environment.trim().toUpperCase() : undefined
    const environment =
      envRaw && ['DEV', 'UAT', 'PROD'].includes(envRaw) ? (envRaw as RuntimeEnvironment) : undefined
    const visibleTenants = new Set(access.principal.tenantIds ?? (await loadUserTenantIds(access.principal.id)))

    if (isVersionedConfigEnabled()) {
      const plan = await createVersionedPlan({
        scopeType: scopeInput.scopeType,
        tenantId: access.tenantId,
        environment,
        changes: body.changes,
        actorId: access.principal.id,
        actorVisibleTenantIds: access.summary.isPlatformAdmin ? undefined : visibleTenants,
        actorAuthorization: access.actorAuthz
      })
      const forbiddenIssues = (plan.blockingReasons as Array<{ code?: string }>).filter(
        (b) => typeof b.code === 'string' && b.code.startsWith('forbidden_')
      )
      if (forbiddenIssues.length > 0) {
        return cpError(403, forbiddenIssues[0].code ?? 'forbidden_out_of_scope', requestId, {
          details: plan.blockingReasons
        })
      }
      return cpJson(plan, 200)
    }

    const baseCommit = typeof body?.baseCommit === 'string' && body.baseCommit.trim() ? body.baseCommit.trim() : ''
    if (!baseCommit) {
      return cpError(400, 'invalid_plan_request', requestId)
    }

    const plan = await createConfigPlan({
      scopeType: scopeInput.scopeType,
      tenantId: access.tenantId,
      environment,
      baseCommit,
      changes: body.changes,
      actorId: access.principal.id,
      actorVisibleTenantIds: access.summary.isPlatformAdmin ? undefined : visibleTenants,
      actorAuthorization: access.actorAuthz
    })

    const forbiddenIssues = (plan.blockingReasons as Array<{ code?: string }>).filter(
      (b) => typeof b.code === 'string' && b.code.startsWith('forbidden_')
    )
    if (forbiddenIssues.length > 0) {
      return cpError(403, forbiddenIssues[0].code ?? 'forbidden_out_of_scope', requestId, {
        details: plan.blockingReasons
      })
    }

    return cpJson(plan, 200)
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}

/**
 * GET C/changes (or /platform/config/changes)
 */
export async function handleListConfigChanges(request: Request, scopeInput: ScopeInput): Promise<Response> {
  const requestId = newRequestId()
  const access = await resolveConfigAccess(request, requestId, scopeInput)
  if (!access.ok) return access.response

  try {
    const url = new URL(request.url)
    const mineOnly = url.searchParams.get('mine') === 'true'
    const reviewableOnly = url.searchParams.get('reviewable') === 'true'
    if (mineOnly && reviewableOnly) {
      return cpError(400, 'invalid_filter_combination', requestId)
    }
    const envRaw = url.searchParams.get('environment')?.trim().toUpperCase() || null
    const envFilter = envRaw && ['DEV', 'UAT', 'PROD'].includes(envRaw) ? envRaw : null
    const statusFilter = url.searchParams.get('status')?.trim().toLowerCase() || (reviewableOnly ? 'in_review' : null)
    const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1)
    const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize') ?? 25) || 25))

    const conditions: string[] = []
    const values: unknown[] = []
    if (scopeInput.scopeType === 'tenant') {
      values.push(access.tenantId)
      conditions.push(`(tenant_id = $${values.length} OR $${values.length} = ANY(affected_tenants))`)
    }
    if (mineOnly) {
      values.push(access.principal.id)
      conditions.push(`created_by = $${values.length}`)
    }
    if (envFilter) {
      values.push(envFilter)
      conditions.push(`environment = $${values.length}`)
    }
    if (statusFilter) {
      values.push(statusFilter)
      conditions.push(`status = $${values.length}`)
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''

    const res = await cpDb.query<{
      id: string
      scope_type: string
      tenant_id: string | null
      environment: string | null
      plan_id: string
      digest: string
      reason: string
      status: string
      change_revision?: number
      approval_requirements?: ApprovalRequirement[]
      pr_ref: string | null
      base_commit: string
      desired_commit: string | null
      applied_commit: string | null
      approvals: unknown[]
      affected_tenants: string[]
      error_summary: string | null
      created_by: string
      request_id: string
      created_at: Date | string
      updated_at: Date | string
    }>(`SELECT * FROM cp_config_changes ${whereClause} ORDER BY created_at DESC LIMIT 500`, values)

    const changeIds = res.rows.map((r) => r.id)
    const decisionsByChange = new Map<string, Array<{ reviewerId: string; reviewerName: string; role: string; tenantId: string | null; decision: 'approve' | 'reject'; reason: string }>>()
    if (isVersionedConfigEnabled() && changeIds.length > 0) {
      const decRes = await cpDb.query<{
        change_id: string
        reviewer_id: string
        reviewer_name: string
        role: string
        tenant_id: string | null
        decision: 'approve' | 'reject'
        reason: string
      }>(
        `SELECT change_id, reviewer_id, reviewer_name, role, tenant_id, decision, reason
         FROM cp_config_change_decisions WHERE change_id = ANY($1::uuid[]) ORDER BY created_at ASC`,
        [changeIds]
      )
      for (const d of decRes.rows) {
        if (!decisionsByChange.has(d.change_id)) decisionsByChange.set(d.change_id, [])
        decisionsByChange.get(d.change_id)!.push({
          reviewerId: d.reviewer_id,
          reviewerName: d.reviewer_name,
          role: d.role,
          tenantId: d.tenant_id,
          decision: d.decision,
          reason: d.reason
        })
      }
    }

    const mapped = res.rows.map((r) => {
      const reqs = Array.isArray(r.approval_requirements) ? r.approval_requirements : []
      const decs = decisionsByChange.get(r.id) ?? []
      const canReview =
        isVersionedConfigEnabled() &&
        r.status === 'in_review' &&
        isUserEligibleToReview({
          actorAuthz: access.actorAuthz,
          actorId: access.principal.id,
          authorId: r.created_by,
          requirements: reqs,
          existingApprovals: decs
        })
      return {
        changeId: r.id,
        changeRevision: r.change_revision ?? 1,
        scopeType: r.scope_type,
        tenantId: r.tenant_id,
        environment: r.environment,
        planId: r.plan_id,
        digest: r.digest,
        reason: r.reason,
        status: r.status,
        approvalRequirements: reqs,
        decisions: decs,
        prRef: r.pr_ref,
        baseCommit: r.base_commit,
        desiredCommit: r.desired_commit,
        appliedCommit: r.applied_commit,
        approvals: Array.isArray(r.approvals) ? r.approvals : [],
        errorSummary: r.error_summary,
        createdBy: r.created_by,
        isMine: r.created_by === access.principal.id,
        canWithdraw: r.created_by === access.principal.id && r.status === 'in_review',
        canReview,
        requestId: r.request_id,
        createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
        updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at)
      }
    })

    const filtered = reviewableOnly ? mapped.filter((m) => m.canReview) : mapped
    const totalItems = filtered.length
    const totalPages = Math.max(1, Math.ceil(totalItems / pageSize))
    const start = (page - 1) * pageSize
    const slice = filtered.slice(start, start + pageSize)

    return cpJson({
      mine: mineOnly,
      reviewable: reviewableOnly,
      pagination: { page, pageSize, totalItems, totalPages },
      items: slice
    })
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}

/**
 * POST C/changes (or /platform/config/changes)
 * Requires Idempotency-Key header. Rejects browser-supplied approved status.
 */
export async function handleSubmitConfigChange(request: Request, scopeInput: ScopeInput): Promise<Response> {
  const requestId = newRequestId()
  const access = await resolveConfigAccess(request, requestId, scopeInput, {
    requireCsrf: true,
    requireAdminForWrite: true
  })
  if (!access.ok) return access.response

  try {
    const idempotencyKey = request.headers.get('idempotency-key')?.trim() || ''
    if (!idempotencyKey || idempotencyKey.length > 128) {
      return cpError(400, 'idempotency_key_required', requestId)
    }

    const body = (await request.json().catch(() => null)) as {
      planId?: unknown
      digest?: unknown
      reason?: unknown
      intent?: unknown
      status?: unknown
      approved?: unknown
    } | null

    // Browser cannot submit pre-approved status
    if (body?.status !== undefined || body?.approved !== undefined) {
      return cpError(422, 'self_declared_approval_forbidden', requestId)
    }

    const planId = typeof body?.planId === 'string' ? body.planId.trim() : ''
    const digest = typeof body?.digest === 'string' ? body.digest.trim() : ''
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : ''

    if (isVersionedConfigEnabled()) {
      const intent: ConfigChangeIntent = body?.intent === 'save' ? 'save' : 'submit'
      if (!planId || !digest || (intent === 'submit' && !reason)) {
        return cpError(400, 'invalid_change_request', requestId)
      }
      const res = await commitOrSubmitVersionedChange({
        scopeType: scopeInput.scopeType,
        tenantId: access.tenantId,
        planId,
        digest,
        intent,
        reason,
        idempotencyKey,
        actorId: access.principal.id,
        actorName: access.principal.displayName,
        requestId
      })
      if (!res.ok) {
        return cpError(res.status, res.code, requestId, res.details ? { details: res.details } : undefined)
      }
      return cpJson(
        {
          changeId: res.changeId,
          changeRevision: res.changeRevision,
          status: res.status,
          results: res.results,
          approvalRequirements: res.approvalRequirements,
          deduplicated: res.deduplicated,
          requestId
        },
        res.httpStatus
      )
    }

    if (!planId || !digest || !reason) {
      return cpError(400, 'invalid_change_request', requestId)
    }

    const result = await submitConfigChange({
      scopeType: scopeInput.scopeType,
      tenantId: access.tenantId,
      planId,
      digest,
      reason,
      idempotencyKey,
      actorId: access.principal.id,
      actorName: access.principal.displayName,
      requestId
    })

    if (!result.ok) {
      return cpError(result.status, result.code, requestId, result.details ? { details: result.details } : undefined)
    }

    return cpJson(
      {
        changeId: result.changeId,
        prRef: result.prRef,
        status: result.changeStatus,
        deduplicated: result.deduplicated,
        requestId
      },
      202
    )
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}

/**
 * GET C/changes/[changeId]
 */
export async function handleGetConfigChangeById(
  request: Request,
  scopeInput: ScopeInput,
  changeId: string
): Promise<Response> {
  const requestId = newRequestId()
  const access = await resolveConfigAccess(request, requestId, scopeInput)
  if (!access.ok) return access.response

  try {
    const res = await cpDb.query<{
      id: string
      scope_type: string
      tenant_id: string | null
      environment: string | null
      plan_id: string
      digest: string
      reason: string
      status: string
      pr_ref: string | null
      base_commit: string
      desired_commit: string | null
      applied_commit: string | null
      approvals: unknown[]
      affected_tenants: string[]
      error_summary: string | null
      created_by: string
      request_id: string
      created_at: Date | string
      updated_at: Date | string
    }>(`SELECT * FROM cp_config_changes WHERE id = $1`, [changeId])
    const r = res.rows[0]
    if (!r) return cpError(404, 'change_not_found', requestId)

    if (
      scopeInput.scopeType === 'tenant' &&
      r.tenant_id !== access.tenantId &&
      !(r.affected_tenants ?? []).includes(access.tenantId!)
    ) {
      return cpError(404, 'change_not_found', requestId)
    }

    return cpJson({
      changeId: r.id,
      scopeType: r.scope_type,
      tenantId: r.tenant_id,
      environment: r.environment,
      planId: r.plan_id,
      digest: r.digest,
      reason: r.reason,
      status: r.status,
      prRef: r.pr_ref,
      baseCommit: r.base_commit,
      desiredCommit: r.desired_commit,
      appliedCommit: r.applied_commit,
      approvals: Array.isArray(r.approvals) ? r.approvals : [],
      errorSummary: r.error_summary,
      createdBy: r.created_by,
      isMine: r.created_by === access.principal.id,
      canWithdraw: r.created_by === access.principal.id && r.status === 'in_review',
      requestId: r.request_id,
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
      updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at)
    })
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}

/**
 * HYB-07: POST C/changes/[changeId]/withdraw (or /platform/config/changes/[changeId]/withdraw)
 * Verifies CSRF, original submitter, target scope, and latest status (in_review only).
 */
export async function handleWithdrawConfigChange(
  request: Request,
  scopeInput: ScopeInput,
  changeId: string
): Promise<Response> {
  const requestId = newRequestId()
  const access = await resolveConfigAccess(request, requestId, scopeInput, {
    requireCsrf: true
  })
  if (!access.ok) return access.response

  try {
    const result = await withdrawConfigChange({
      scopeType: scopeInput.scopeType,
      tenantId: access.tenantId,
      changeId,
      actorId: access.principal.id,
      actorName: access.principal.displayName,
      requestId
    })
    if (!result.ok) {
      return cpError(result.status, result.code, requestId)
    }
    return cpJson({
      changeId: result.changeId,
      status: result.status,
      idempotent: result.idempotent,
      requestId
    })
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}

/**
 * CFG-12: POST C/changes/[changeId]/decisions
 * Record an in-platform approve or reject decision (requires CSRF + Idempotency-Key + expectedChangeRevision).
 */
export async function handleRecordConfigDecision(
  request: Request,
  scopeInput: ScopeInput,
  changeId: string
): Promise<Response> {
  const requestId = newRequestId()
  if (!isVersionedConfigEnabled()) {
    return cpError(404, 'not_found', requestId)
  }
  const access = await resolveConfigAccess(request, requestId, scopeInput, {
    requireCsrf: true
  })
  if (!access.ok) return access.response

  try {
    const idempotencyKey = request.headers.get('idempotency-key')?.trim() || ''
    if (!idempotencyKey || idempotencyKey.length > 128) {
      return cpError(400, 'idempotency_key_required', requestId)
    }
    const body = (await request.json().catch(() => null)) as {
      decision?: unknown
      reason?: unknown
      expectedChangeRevision?: unknown
    } | null

    const decision: ConfigChangeDecision | null =
      body?.decision === 'approve' || body?.decision === 'reject' ? body.decision : null
    const expectedChangeRevision = Number(body?.expectedChangeRevision)
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : ''

    if (!decision || !Number.isInteger(expectedChangeRevision) || expectedChangeRevision < 1) {
      return cpError(400, 'invalid_decision_request', requestId)
    }

    const result = await recordVersionedDecision({
      scopeType: scopeInput.scopeType,
      tenantId: access.tenantId,
      changeId,
      decision,
      reason,
      expectedChangeRevision,
      idempotencyKey,
      reviewerId: access.principal.id,
      reviewerName: access.principal.displayName,
      requestId
    })
    if (!result.ok) {
      return cpError(result.status, result.code, requestId, result.details ? { details: result.details } : undefined)
    }
    return cpJson({
      changeId: result.changeId,
      status: result.status,
      changeRevision: result.changeRevision,
      missingApprovals: result.missingApprovals,
      results: result.results,
      idempotent: result.idempotent,
      requestId
    })
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}

/**
 * CFG-11 / CFG-15: GET C/revisions
 */
export async function handleListConfigRevisions(
  request: Request,
  scopeInput: ScopeInput
): Promise<Response> {
  const requestId = newRequestId()
  const access = await resolveConfigAccess(request, requestId, scopeInput)
  if (!access.ok) return access.response

  try {
    const url = new URL(request.url)
    const kindFilter = (url.searchParams.get('kind')?.trim() || null) as ConfigResourceKind | null
    const resourceId = url.searchParams.get('id')?.trim() || null
    const envRaw = url.searchParams.get('environment')?.trim().toUpperCase() || null
    const envFilter = envRaw && ['DEV', 'UAT', 'PROD'].includes(envRaw) ? (envRaw as RuntimeEnvironment) : null
    const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1)
    const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize') ?? 25) || 25))

    const result = await listConfigRevisions({
      scopeType: scopeInput.scopeType,
      tenantId: access.tenantId,
      kind: kindFilter,
      resourceId,
      environment: envFilter,
      page,
      pageSize
    })
    return cpJson(result)
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}

/**
 * GET C/sync (or /platform/config/sync)
 */
export async function handleGetConfigSync(request: Request, scopeInput: ScopeInput): Promise<Response> {
  const requestId = newRequestId()
  const access = await resolveConfigAccess(request, requestId, scopeInput)
  if (!access.ok) return access.response

  try {
    const syncState = await getSyncState('global')
    const suspRes =
      scopeInput.scopeType === 'platform'
        ? await cpDb.query<{
            id: string
            target_kind: string
            target_id: string
            tenant_id: string
            environment: string
            reason: string
            review_at: Date | string
            ticket_id: string
            actor_id: string
            active: boolean
            created_at: Date | string
          }>(`SELECT * FROM cp_config_suspensions WHERE active = TRUE ORDER BY created_at DESC`)
        : await cpDb.query<{
            id: string
            target_kind: string
            target_id: string
            tenant_id: string
            environment: string
            reason: string
            review_at: Date | string
            ticket_id: string
            actor_id: string
            active: boolean
            created_at: Date | string
          }>(
            `SELECT * FROM cp_config_suspensions
             WHERE active = TRUE AND (tenant_id = $1 OR provider_tenant_id = $1)
             ORDER BY created_at DESC`,
            [access.tenantId]
          )

    return cpJson({
      scopeType: scopeInput.scopeType,
      tenantId: access.tenantId ?? null,
      desiredCommit: syncState.desiredCommit,
      appliedCommit: syncState.appliedCommit,
      lastCheckedAt: syncState.lastCheckedAt,
      syncState: syncState.syncState,
      driftItems: syncState.driftItems,
      errorReason: syncState.errorReason,
      activeSuspensions: suspRes.rows.map((s) => ({
        suspensionId: s.id,
        targetKind: s.target_kind,
        targetId: s.target_id,
        tenantId: s.tenant_id,
        environment: s.environment,
        reason: s.reason,
        reviewAt: s.review_at instanceof Date ? s.review_at.toISOString() : String(s.review_at),
        ticketId: s.ticket_id,
        actorId: s.actor_id,
        reviewOverdue: Date.parse(s.review_at instanceof Date ? s.review_at.toISOString() : String(s.review_at)) < Date.now(),
        createdAt: s.created_at instanceof Date ? s.created_at.toISOString() : String(s.created_at)
      }))
    })
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}

/**
 * POST C/reconcile (or /platform/config/reconcile)
 * Notifies sync worker to re-check pre-approved source; NEVER accepts arbitrary repo/branch/commit/YAML!
 */
export async function handleTriggerReconcile(request: Request, scopeInput: ScopeInput): Promise<Response> {
  const requestId = newRequestId()
  const access = await resolveConfigAccess(request, requestId, scopeInput, {
    requireCsrf: true,
    requireAdminForWrite: true
  })
  if (!access.ok) return access.response

  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    // Reject any attempt to supply arbitrary source, branch, commit, or YAML
    for (const forbidden of ['repo', 'repoUrl', 'branch', 'commit', 'yaml', 'documents']) {
      if (body && body[forbidden] !== undefined) {
        return cpError(400, 'arbitrary_source_forbidden', requestId)
      }
    }
    const reason = typeof body?.reason === 'string' && body.reason.trim() ? body.reason.trim() : 'manual_reconcile'

    await emitAuditEvent({
      actorId: access.principal.id,
      actorName: access.principal.displayName,
      action: 'config.sync.reconcile_requested',
      resourceType: 'config_sync',
      resourceId: access.tenantId ?? 'global',
      result: 'allow',
      requestId,
      metadata: { reason, scopeType: scopeInput.scopeType }
    })

    return cpJson({ status: 'reconcile_queued', requestId }, 202)
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}

/**
 * POST /tenants/[tenantId]/config/suspensions
 * Emergency suspension for a Runtime or ServiceSubscription.
 * Survives sync, restart, review expiry, and revert PRs.
 */
export async function handleCreateSuspension(request: Request, pathTenantId: string): Promise<Response> {
  const requestId = newRequestId()
  const access = await resolveConfigAccess(
    request,
    requestId,
    { scopeType: 'tenant', pathTenantId },
    { requireCsrf: true, requireAdminForWrite: true }
  )
  if (!access.ok) return access.response

  try {
    const body = (await request.json().catch(() => null)) as {
      targetKind?: unknown
      targetId?: unknown
      environment?: unknown
      reason?: unknown
      reviewAt?: unknown
      ticketId?: unknown
      publicationId?: unknown
      consumerTenantId?: unknown
    } | null

    const targetKind = body?.targetKind === 'Runtime' || body?.targetKind === 'ServiceSubscription' ? body.targetKind : null
    const targetId = typeof body?.targetId === 'string' ? body.targetId.trim() : ''
    const envRaw = typeof body?.environment === 'string' ? body.environment.trim().toUpperCase() : ''
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : ''
    const reviewAt = typeof body?.reviewAt === 'string' ? body.reviewAt.trim() : ''
    const ticketId = typeof body?.ticketId === 'string' ? body.ticketId.trim() : ''

    if (!targetKind || !targetId || !['DEV', 'UAT', 'PROD'].includes(envRaw) || !reason || !ticketId || Number.isNaN(Date.parse(reviewAt))) {
      return cpError(400, 'invalid_suspension_request', requestId)
    }
    const environment = envRaw as RuntimeEnvironment

    // Platform ops required to suspend a Runtime
    if (targetKind === 'Runtime') {
      if (!access.summary.isPlatformAdmin) {
        return cpError(403, 'forbidden_platform_ops_required', requestId)
      }
      const rtCheck = await cpDb.query<{ id: string }>(
        `SELECT id FROM cp_runtimes WHERE id = $1 AND tenant_id = $2 AND environment = $3`,
        [targetId, access.tenantId, environment]
      )
      if (!rtCheck.rows[0]) return cpError(404, 'runtime_not_found', requestId)

      const { suspensionId } = await createEmergencySuspension({
        targetKind: 'Runtime',
        targetId,
        tenantId: access.tenantId!,
        environment,
        reason,
        reviewAt,
        ticketId,
        actorId: access.principal.id,
        actorName: access.principal.displayName,
        requestId
      })
      return cpJson({ suspensionId, targetKind, targetId, active: true, requestId }, 201)
    }

    // ServiceSubscription suspension: either consumer OR provider may immediately suspend
    const publicationId = typeof body?.publicationId === 'string' ? body.publicationId.trim() : null
    const consumerTenantId = typeof body?.consumerTenantId === 'string' ? body.consumerTenantId.trim() : access.tenantId!

    const subRes = await cpDb.query<{
      id: string
      consumer_tenant_id: string
      provider_tenant_id: string
      publication_id: string
    }>(
      `SELECT id, consumer_tenant_id, provider_tenant_id, publication_id
       FROM cp_service_subscriptions
       WHERE id = $1 AND environment = $2
         AND (consumer_tenant_id = $3 OR (provider_tenant_id = $3 AND publication_id = $4 AND consumer_tenant_id = $5))`,
      [targetId, environment, access.tenantId, publicationId ?? '', consumerTenantId]
    )
    const sub = subRes.rows[0]
    if (!sub) return cpError(404, 'subscription_not_found', requestId)

    const { suspensionId } = await createEmergencySuspension({
      targetKind: 'ServiceSubscription',
      targetId: sub.id,
      tenantId: sub.consumer_tenant_id,
      providerTenantId: sub.provider_tenant_id,
      publicationId: sub.publication_id,
      environment,
      reason,
      reviewAt,
      ticketId,
      actorId: access.principal.id,
      actorName: access.principal.displayName,
      requestId
    })
    return cpJson({ suspensionId, targetKind, targetId: sub.id, active: true, requestId }, 201)
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}
