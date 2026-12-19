import { cpDb } from '@/lib/server/controlPlane/db'
import {
  cpError,
  cpJson,
  handleControlPlaneError,
  newRequestId,
  requireAuthenticated
} from '@/lib/server/controlPlane/http'
import { requireTenantScope } from '@/lib/server/controlPlane/tenants'
import type { RuntimeEnvironment } from '@/lib/server/controlPlane/types'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

type RouteContext = { params: Promise<{ tenantId: string; id: string; runId: string }> }

/**
 * HYB-04: Return cross-tenant step dependencies for a parent Run.
 * If caller lacks read permission on a child runtime, returns only parent-allowed summary (no child Run link).
 */
export async function GET(request: Request, context: RouteContext) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId)
  if (!authResult.ok) return authResult.response

  try {
    const { tenantId: pathTenantId, id: runtimeId, runId } = await context.params
    const scope = await requireTenantScope(request, authResult.principal, requestId, {
      pathTenantId,
      required: true
    })
    if (!scope.ok) return scope.response
    const tenantId = scope.tenantId!

    const rtRes = await cpDb.query<{ id: string; team_id: string; environment: RuntimeEnvironment }>(
      `SELECT id, team_id, environment FROM cp_runtimes WHERE id = $1 AND tenant_id = $2`,
      [runtimeId, tenantId]
    )
    const rt = rtRes.rows[0]
    if (!rt) return cpError(404, 'runtime_not_found', requestId)

    const perms = await authResult.authz.getRuntimePermissions(authResult.principal, {
      id: rt.id,
      teamId: rt.team_id,
      environment: rt.environment
    })
    if (!perms.effectiveRoles.length && !perms.conflict) {
      return cpError(404, 'runtime_not_found', requestId)
    }

    const depsRes = await cpDb.query<{
      id: string
      correlation_id: string
      step_id: string
      binding_id: string | null
      provider_tenant_id: string | null
      publication_id: string | null
      contract_version: string | null
      child_runtime_id: string | null
      child_run_id: string | null
      status: string
      attempt: number
      duration_ms: number | null
      summary: Record<string, unknown>
    }>(
      `SELECT id, correlation_id, step_id, binding_id, provider_tenant_id, publication_id,
              contract_version, child_runtime_id, child_run_id, status, attempt, duration_ms, summary
       FROM cp_workflow_run_dependencies
       WHERE consumer_tenant_id = $1 AND parent_runtime_id = $2 AND parent_run_id = $3
       ORDER BY created_at ASC`,
      [tenantId, runtimeId, runId]
    )

    // Check child runtime read permission separately per step (HYB-04)
    const items = []
    for (const row of depsRes.rows) {
      let canReadChildRun = false
      if (row.child_runtime_id && row.provider_tenant_id === tenantId) {
        const childRt = (
          await cpDb.query<{ id: string; team_id: string; environment: RuntimeEnvironment }>(
            `SELECT id, team_id, environment FROM cp_runtimes WHERE id = $1 AND tenant_id = $2`,
            [row.child_runtime_id, tenantId]
          )
        ).rows[0]
        if (childRt) {
          const childPerms = await authResult.authz.getRuntimePermissions(authResult.principal, {
            id: childRt.id,
            teamId: childRt.team_id,
            environment: childRt.environment
          })
          canReadChildRun =
            childPerms.allowedActions.includes('session.read.team') ||
            childPerms.allowedActions.includes('session.read.all')
        }
      }

      items.push({
        stepId: row.step_id,
        bindingId: row.binding_id,
        providerTenantId: row.provider_tenant_id,
        publicationId: row.publication_id,
        contractVersion: row.contract_version,
        status: row.status,
        attempt: row.attempt,
        durationMs: row.duration_ms,
        // An arbitrary producer-supplied summary can contain child-run payloads.
        // Own-only access cannot be used here without verifying the child owner.
        summary: canReadChildRun ? (row.summary ?? {}) : {},
        canInspectChildRun: canReadChildRun,
        childRunId: canReadChildRun ? row.child_run_id : null,
        availableActions:
          row.status === 'unknown'
            ? ['verify_status']
            : row.status === 'failed'
              ? ['retry_if_safe']
              : []
      })
    }

    return cpJson({
      tenantId,
      parentRuntimeId: runtimeId,
      parentRunId: runId,
      correlationId: depsRes.rows[0]?.correlation_id ?? null,
      steps: items
    })
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}
