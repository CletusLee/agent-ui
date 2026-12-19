import { emitAuditEvent } from '@/lib/server/controlPlane/audit'
import { cpDb } from '@/lib/server/controlPlane/db'
import { invalidateFleetCache } from '@/lib/server/controlPlane/fleet'
import {
  cpError,
  cpJson,
  handleControlPlaneError,
  newRequestId,
  requireAuthenticated
} from '@/lib/server/controlPlane/http'
import { runRuntimeThreeStepCheck, type RuntimeRow } from '@/lib/server/controlPlane/runtimes'
import { requireTenantScope } from '@/lib/server/controlPlane/tenants'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

type RouteContext = { params: Promise<{ id: string }> }

export async function POST(request: Request, context: RouteContext) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId, { requireCsrf: true })
  if (!authResult.ok) return authResult.response

  try {
    const { principal, authz } = authResult
    const tenantScope = await requireTenantScope(request, principal, requestId)
    if (!tenantScope.ok) return tenantScope.response
    const { id } = await context.params

    const row = tenantScope.tenantId
      ? (await cpDb.query<RuntimeRow>(`SELECT * FROM cp_runtimes WHERE id = $1 AND tenant_id = $2`, [id, tenantScope.tenantId])).rows[0]
      : (await cpDb.query<RuntimeRow>(`SELECT * FROM cp_runtimes WHERE id = $1`, [id])).rows[0]
    if (!row) return cpError(404, 'not_found', requestId)

    const perms = await authz.getRuntimePermissions(principal, {
      id: row.id,
      teamId: row.team_id,
      environment: row.environment
    })
    if (!perms.effectiveRoles.length && !perms.conflict) {
      return cpError(404, 'not_found', requestId)
    }

    const decision = await authz.authorize(principal, 'runtime.test', {
      type: 'runtime',
      id: row.id,
      runtimeId: row.id,
      teamId: row.team_id,
      environment: row.environment
    })
    if (!decision.allow) {
      await emitAuditEvent({
        actorId: principal.id,
        actorName: principal.displayName,
        teamId: row.team_id,
        action: 'runtimes.test',
        resourceType: 'runtime',
        resourceId: row.id,
        result: 'deny',
        requestId
      })
      return cpError(403, 'forbidden', requestId)
    }

    if (!row.enabled) {
      return cpError(409, 'runtime_disabled', requestId)
    }

    const summary = await authz.getUserSummary(principal)
    const report = await runRuntimeThreeStepCheck(row, principal, summary.isPlatformAdmin)

    // MGD-06a: Only apply check result if revision has not changed during the probe.
    await cpDb.query(
      `UPDATE cp_runtimes
       SET health_status = $1,
           version = $2,
           last_checked_at = $3,
           last_check_report = $4::jsonb
       WHERE id = $5 AND revision = $6`,
      [
        report.health,
        report.version,
        report.checkedAt,
        JSON.stringify(report),
        row.id,
        row.revision
      ]
    )

    invalidateFleetCache(row.id)

    await emitAuditEvent({
      actorId: principal.id,
      actorName: principal.displayName,
      teamId: row.team_id,
      action: 'runtimes.test',
      resourceType: 'runtime',
      resourceId: row.id,
      result: 'allow',
      requestId,
      metadata: { health: report.health }
    })

    return cpJson(report)
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}
