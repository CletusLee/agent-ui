import { hasDelegatedScope } from '@/lib/server/controlPlane/configAsCode'
import { loadActorAuthzContext } from '@/lib/server/controlPlane/configStore'
import { cpDb } from '@/lib/server/controlPlane/db'
import {
  cpJson,
  handleControlPlaneError,
  newRequestId,
  requireAuthenticated
} from '@/lib/server/controlPlane/http'
import { requireTenantScope } from '@/lib/server/controlPlane/tenants'
import type { RuntimeEnvironment } from '@/lib/server/controlPlane/types'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

type RouteContext = { params: Promise<{ tenantId: string }> }

export async function GET(request: Request, context: RouteContext) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId)
  if (!authResult.ok) return authResult.response

  try {
    const { tenantId: pathTenantId } = await context.params
    const scope = await requireTenantScope(request, authResult.principal, requestId, {
      pathTenantId,
      required: true
    })
    if (!scope.ok) return scope.response
    const tenantId = scope.tenantId!

    const url = new URL(request.url)
    const view = url.searchParams.get('view') === 'owned' ? 'owned' : 'shared'
    const envRaw = url.searchParams.get('environment')?.trim().toUpperCase() || null
    const envFilter =
      envRaw && ['DEV', 'UAT', 'PROD'].includes(envRaw) ? (envRaw as RuntimeEnvironment) : null
    const category = url.searchParams.get('serviceCategory')?.trim().toLowerCase() || null
    const providerTenantFilter = url.searchParams.get('providerTenantId')?.trim() || null
    const kindFilter = url.searchParams.get('kind')?.trim().toLowerCase() || null
    const statusFilter = url.searchParams.get('status')?.trim().toLowerCase() || null
    const q = url.searchParams.get('q')?.trim().toLowerCase() || null
    const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1)
    const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize') ?? 25) || 25))

    const actorAuthz = await loadActorAuthzContext(authResult.principal.id)

    const [rowsRes, subsRes, suspRes, pendingChangesRes, userRuntimesRes] = await Promise.all([
      cpDb.query<{
        id: string
        provider_tenant_id: string
        provider_tenant_name: string
        environment: RuntimeEnvironment
        owner_team_id: string
        owner_team_name: string
        service_category: string
        runtime_id: string
        component_kind: string
        component_id: string
        contract_version: string
        input_schema_ref: string
        output_schema_ref: string
        data_classes: string[]
        visibility: 'private' | 'listed'
        allowed_tenant_ids: string[]
        isolation: string
        revision: number
        applied_commit: string | null
      }>(
        view === 'owned'
          ? `SELECT s.*, t.name AS provider_tenant_name, tm.name AS owner_team_name
             FROM cp_shared_services s
             JOIN cp_tenants t ON t.id = s.provider_tenant_id
             JOIN cp_teams tm ON tm.id = s.owner_team_id
             WHERE s.status = 'active' AND s.provider_tenant_id = $1
             ORDER BY s.environment, s.service_category, s.id`
          : `SELECT s.*, t.name AS provider_tenant_name, tm.name AS owner_team_name
             FROM cp_shared_services s
             JOIN cp_tenants t ON t.id = s.provider_tenant_id
             JOIN cp_teams tm ON tm.id = s.owner_team_id
             WHERE s.status = 'active'
               AND s.visibility = 'listed'
               AND ($1 = ANY(s.allowed_tenant_ids) OR s.provider_tenant_id = $1)
             ORDER BY s.environment, s.service_category, s.id`,
        [tenantId]
      ),
      cpDb.query<{
        id: string
        provider_tenant_id: string
        environment: RuntimeEnvironment
        publication_id: string
        contract_version: string
        consumer_runtime_id: string
        workflow_id: string
        step_id: string
        max_concurrent_runs: number
        timeout_seconds: number
        status: string
        expires_at: Date | string
        revision: number
      }>(
        `SELECT id, provider_tenant_id, environment, publication_id, contract_version,
                consumer_runtime_id, workflow_id, step_id, max_concurrent_runs,
                timeout_seconds, status, expires_at, revision
         FROM cp_service_subscriptions
         WHERE consumer_tenant_id = $1`,
        [tenantId]
      ),
      cpDb.query<{ target_kind: string; target_id: string }>(
        `SELECT target_kind, target_id FROM cp_config_suspensions WHERE active = TRUE`
      ),
      cpDb.query<{
        id: string
        status: string
        pr_ref: string | null
        environment: RuntimeEnvironment | null
        reason: string
        changes: Array<{ kind?: string; id?: string; op?: string; document?: { spec?: { publicationId?: string } } }>
      }>(
        `SELECT c.id, c.status, c.pr_ref, c.environment, c.reason, p.changes
         FROM cp_config_changes c
         JOIN cp_config_plans p ON p.id = c.plan_id
         WHERE c.status IN ('in_review', 'merged', 'applying')
           AND (c.tenant_id = $1 OR $1 = ANY(c.affected_tenants))
         ORDER BY c.created_at DESC LIMIT 100`,
        [tenantId]
      ),
      cpDb.query<{ id: string; team_id: string; environment: RuntimeEnvironment }>(
        `SELECT id, team_id, environment FROM cp_runtimes WHERE tenant_id = $1 AND enabled = TRUE`,
        [tenantId]
      )
    ])

    // Compute per-runtime run permission for the logged-in user (never leaks other users' permissions)
    const runtimesById = new Map<string, { id: string; teamId: string; environment: RuntimeEnvironment }>()
    for (const rt of userRuntimesRes.rows) {
      runtimesById.set(rt.id, { id: rt.id, teamId: rt.team_id, environment: rt.environment })
    }
    const permMap = authResult.authz.getRuntimePermissionsBatch
      ? await authResult.authz.getRuntimePermissionsBatch(authResult.principal, [...runtimesById.values()])
      : new Map()

    const activeSuspSubs = new Set(
      suspRes.rows.filter((s) => s.target_kind === 'ServiceSubscription').map((s) => s.target_id)
    )
    const activeSuspRts = new Set(
      suspRes.rows.filter((s) => s.target_kind === 'Runtime').map((s) => s.target_id)
    )

    // Index pending changes separately so they NEVER overwrite effective applied subscription values
    const pendingByTargetId = new Map<string, { changeId: string; status: string; prRef: string | null; op: string; reason: string }>()
    for (const pc of pendingChangesRes.rows) {
      if (!Array.isArray(pc.changes)) continue
      for (const ch of pc.changes) {
        if (ch.kind === 'ServiceSubscription' && ch.document?.spec?.publicationId) {
          const pubId = String(ch.document.spec.publicationId)
          if (!pendingByTargetId.has(`${pc.environment ?? ''}:${pubId}`)) {
            pendingByTargetId.set(`${pc.environment ?? ''}:${pubId}`, {
              changeId: pc.id,
              status: pc.status,
              prRef: pc.pr_ref,
              op: ch.op ?? 'update',
              reason: pc.reason
            })
          }
        }
        if (ch.id && (ch.kind === 'ServiceSubscription' || ch.kind === 'SharedService')) {
          const k = `${pc.environment ?? ''}:${ch.id}`
          if (!pendingByTargetId.has(k)) {
            pendingByTargetId.set(k, {
              changeId: pc.id,
              status: pc.status,
              prRef: pc.pr_ref,
              op: ch.op ?? 'update',
              reason: pc.reason
            })
          }
        }
      }
    }

    const nowMs = Date.now()
    const subMap = new Map<
      string,
      {
        bindingId: string
        status: string
        expiresAt: string
        consumerRuntimeId: string
        workflowId: string
        stepId: string
        maxConcurrentRuns: number
        timeoutSeconds: number
        revision: number
      }
    >()
    for (const sub of subsRes.rows) {
      const expStr = sub.expires_at instanceof Date ? sub.expires_at.toISOString() : String(sub.expires_at)
      let effectiveStatus = sub.status
      if (effectiveStatus === 'active' && Date.parse(expStr) <= nowMs) {
        effectiveStatus = 'expired'
      } else if (effectiveStatus === 'active' && (activeSuspSubs.has(sub.id) || activeSuspRts.has(sub.consumer_runtime_id))) {
        effectiveStatus = 'emergency_suspended'
      }
      subMap.set(`${sub.provider_tenant_id}:${sub.environment}:${sub.publication_id}:${sub.contract_version}`, {
        bindingId: sub.id,
        status: effectiveStatus,
        expiresAt: expStr,
        consumerRuntimeId: sub.consumer_runtime_id,
        workflowId: sub.workflow_id,
        stepId: sub.step_id,
        maxConcurrentRuns: sub.max_concurrent_runs,
        timeoutSeconds: sub.timeout_seconds,
        revision: sub.revision
      })
    }

    const filteredAll = rowsRes.rows
      .filter((r) => (!envFilter || r.environment === envFilter))
      .filter((r) => (!category || r.service_category.toLowerCase() === category))
      .filter((r) => (!providerTenantFilter || r.provider_tenant_id === providerTenantFilter))
      .filter((r) => (!kindFilter || r.component_kind === kindFilter))
      .filter((r) => {
        if (!q) return true
        return (
          r.id.toLowerCase().includes(q) ||
          r.component_id.toLowerCase().includes(q) ||
          r.provider_tenant_name.toLowerCase().includes(q) ||
          r.owner_team_name.toLowerCase().includes(q) ||
          r.service_category.toLowerCase().includes(q)
        )
      })
      .map((r) => {
        const usage = subMap.get(`${r.provider_tenant_id}:${r.environment}:${r.id}:${r.contract_version}`)
        const pendingChange =
          pendingByTargetId.get(`${r.environment}:${r.id}`) ??
          (usage ? pendingByTargetId.get(`${r.environment}:${usage.bindingId}`) : undefined) ??
          null

        // Compute personal execution permission on the consumer runtime (separate from unit subscription!)
        let canRun = false
        let runReasonCode = 'not_subscribed'
        if (usage && usage.status === 'active') {
          const perm = permMap.get(usage.consumerRuntimeId)
          if (perm && perm.allowedActions.includes('runtime.run')) {
            canRun = true
            runReasonCode = 'allowed'
          } else if (perm && perm.conflict) {
            runReasonCode = 'role_binding_conflict'
          } else {
            runReasonCode = 'personal_role_read_only'
          }
        } else if (usage) {
          runReasonCode = usage.status
        }

        const isOwnerAdmin =
          Boolean(actorAuthz) && hasDelegatedScope(actorAuthz!, r.owner_team_id, r.environment)
        const canProposeConsumer =
          Boolean(actorAuthz) &&
          (actorAuthz!.isPlatformAdmin ||
            actorAuthz!.managedScopes.some((s) => s.environment === null || s.environment === r.environment))

        const availableActions: string[] = ['read']
        if (view === 'shared') {
          if (canProposeConsumer) {
            if (!usage || usage.status !== 'active') availableActions.push('propose_subscribe')
            else availableActions.push('propose_update_subscription', 'propose_revoke_subscription')
          }
        } else if (isOwnerAdmin) {
          availableActions.push('propose_update_publication', 'propose_unpublish', 'view_consumer_bindings')
        }

        // Never leak internal URLs, secrets, or unauthorized tenant lists
        return {
          publicationId: r.id,
          providerTenantId: r.provider_tenant_id,
          providerTenantName: r.provider_tenant_name,
          environment: r.environment,
          ownerTeamId: r.owner_team_id,
          ownerTeamName: r.owner_team_name,
          serviceCategory: r.service_category,
          component: { kind: r.component_kind, id: r.component_id },
          contractVersion: r.contract_version,
          inputSchemaRef: r.input_schema_ref,
          outputSchemaRef: r.output_schema_ref,
          dataClasses: r.data_classes ?? [],
          visibility: r.visibility,
          allowedTenantIds: view === 'owned' && isOwnerAdmin ? r.allowed_tenant_ids ?? [] : undefined,
          isolation: r.isolation,
          revision: r.revision,
          appliedCommit: r.applied_commit,
          subscriptionStatus: usage ? usage.status : 'not_subscribed',
          bindingId: usage?.bindingId ?? null,
          bindingRevision: usage?.revision ?? null,
          consumerRuntimeId: usage?.consumerRuntimeId ?? null,
          workflowId: usage?.workflowId ?? null,
          stepId: usage?.stepId ?? null,
          maxConcurrentRuns: usage?.maxConcurrentRuns ?? null,
          timeoutSeconds: usage?.timeoutSeconds ?? null,
          expiresAt: usage?.expiresAt ?? null,
          personalPermission: {
            canRun,
            reasonCode: runReasonCode
          },
          pendingChange,
          availableActions
        }
      })

    const filtered = filteredAll.filter((item) => {
      if (!statusFilter) return true
      if (statusFilter === 'pending') return item.pendingChange !== null
      return item.subscriptionStatus === statusFilter
    })

    const summary = {
      total: filteredAll.length,
      active: filteredAll.filter((i) => i.subscriptionStatus === 'active').length,
      pending: filteredAll.filter((i) => i.pendingChange !== null).length,
      notSubscribed: filteredAll.filter((i) => i.subscriptionStatus === 'not_subscribed').length
    }

    const totalItems = filtered.length
    const totalPages = Math.max(1, Math.ceil(totalItems / pageSize))
    const start = (page - 1) * pageSize
    const items = filtered.slice(start, start + pageSize)

    return cpJson({
      view,
      tenantId,
      summary,
      pagination: { page, pageSize, totalItems, totalPages },
      items
    })
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}
