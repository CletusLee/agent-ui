import { cpDb } from '@/lib/server/controlPlane/db'
import { cpError, cpJson, handleControlPlaneError, newRequestId, requireAuthenticated } from '@/lib/server/controlPlane/http'
import { authorizeTenantMembers } from '@/lib/server/controlPlane/tenantMemberAccess'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
type RouteContext = { params: Promise<{ tenantId: string }> }

export async function GET(request: Request, context: RouteContext) {
  const requestId = newRequestId()
  const auth = await requireAuthenticated(request, requestId)
  if (!auth.ok) return auth.response
  try {
    const { tenantId } = await context.params
    const denied = await authorizeTenantMembers(request, requestId, tenantId, auth.principal, auth.authz)
    if (denied) return denied

    const url = new URL(request.url)
    const statusFilter = url.searchParams.get('status')?.trim() || null
    if (statusFilter && !['in_review', 'applied', 'rejected', 'blocked', 'withdrawn'].includes(statusFilter)) {
      return cpError(400, 'invalid_status_filter', requestId)
    }
    const rawLimit = url.searchParams.get('limit') ?? '50'
    if (!/^[0-9]+$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 100) {
      return cpError(400, 'invalid_pagination', requestId)
    }

    const res = await cpDb.query<{
      id: string
      status: string
      change_revision: number
      reason: string
      created_by: string
      approval_requirements: unknown
      approvals: unknown
      blocked_reasons: unknown
      resource_keys: string[]
      created_at: Date | string
      updated_at: Date | string
      diff: unknown
    }>(
      `SELECT c.id::text AS id, c.status, c.change_revision, c.reason, c.created_by,
              c.approval_requirements, c.approvals, c.blocked_reasons, c.resource_keys,
              c.created_at, c.updated_at, p.diff
       FROM cp_config_changes c
       JOIN cp_config_plans p ON p.id = c.plan_id
       WHERE c.scope_type = 'tenant'
         AND c.tenant_id = $1
         AND p.policy_version = 'tenant-rbac-v1alpha2'
         AND ($2::text IS NULL OR c.status = $2)
       ORDER BY c.created_at DESC
       LIMIT $3`,
      [tenantId, statusFilter, Number(rawLimit)]
    )

    return cpJson({
      items: res.rows.map(row => ({
        changeId: row.id,
        status: row.status,
        changeRevision: row.change_revision,
        reason: row.reason,
        createdBy: row.created_by,
        approvalRequirements: row.approval_requirements,
        approvals: row.approvals,
        blockedReasons: row.blocked_reasons,
        resourceKeys: row.resource_keys,
        diff: row.diff,
        createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
        updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at)
      }))
    })
  } catch (error) {
    return handleControlPlaneError(error, requestId)
  }
}
