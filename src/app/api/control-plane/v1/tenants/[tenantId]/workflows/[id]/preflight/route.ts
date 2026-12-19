import { cpDb } from '@/lib/server/controlPlane/db'
import {
  cpError,
  cpJson,
  handleControlPlaneError,
  newRequestId,
  requireAuthenticated
} from '@/lib/server/controlPlane/http'
import { runWorkflowPreflight } from '@/lib/server/controlPlane/hybridExecution'
import { requireTenantScope } from '@/lib/server/controlPlane/tenants'
import type { RuntimeEnvironment } from '@/lib/server/controlPlane/types'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

type RouteContext = { params: Promise<{ tenantId: string; id: string }> }

/**
 * HYB-03: Preflight check before starting a multi-tenant workflow.
 * Returns 200 with { canStart, steps[] }. Never starts a Run or issues tickets.
 */
export async function POST(request: Request, context: RouteContext) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId, { requireCsrf: true })
  if (!authResult.ok) return authResult.response

  try {
    const { tenantId: pathTenantId, id: workflowId } = await context.params
    const scope = await requireTenantScope(request, authResult.principal, requestId, {
      pathTenantId,
      required: true
    })
    if (!scope.ok) return scope.response
    const tenantId = scope.tenantId!

    const body = (await request.json().catch(() => null)) as {
      consumerRuntimeId?: unknown
      environment?: unknown
      version?: unknown
      requiredSteps?: Array<{
        stepId: string
        mode: 'local' | 'remote'
        requiredPublicationId?: string
        requiredContractVersion?: string
      }>
    } | null

    const consumerRuntimeId =
      typeof body?.consumerRuntimeId === 'string' ? body.consumerRuntimeId.trim() : ''
    const envRaw = typeof body?.environment === 'string' ? body.environment.trim().toUpperCase() : ''
    if (!consumerRuntimeId || !['DEV', 'UAT', 'PROD'].includes(envRaw)) {
      return cpError(400, 'invalid_preflight_request', requestId)
    }
    const environment = envRaw as RuntimeEnvironment

    // Verify consumer runtime belongs to this tenant & environment and caller can read it
    const rtRes = await cpDb.query<{ id: string; team_id: string; environment: RuntimeEnvironment }>(
      `SELECT id, team_id, environment FROM cp_runtimes WHERE id = $1 AND tenant_id = $2 AND environment = $3`,
      [consumerRuntimeId, tenantId, environment]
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

    const result = await runWorkflowPreflight({
      consumerTenantId: tenantId,
      consumerRuntimeId,
      environment,
      workflowId,
      version: typeof body?.version === 'string' ? body.version : null,
      requiredSteps: Array.isArray(body?.requiredSteps) ? body.requiredSteps : undefined
    })

    return cpJson({
      workflowId,
      consumerTenantId: tenantId,
      consumerRuntimeId,
      environment,
      canStart: result.canStart,
      steps: result.steps
    })
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}
