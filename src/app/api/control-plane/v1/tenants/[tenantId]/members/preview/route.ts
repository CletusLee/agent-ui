import { cpDb } from '@/lib/server/controlPlane/db'
import { cpError, cpJson, handleControlPlaneError, newRequestId, requireAuthenticated } from '@/lib/server/controlPlane/http'
import { authorizeTenantMembers } from '@/lib/server/controlPlane/tenantMemberAccess'
import { previewTenantRoleChange } from '@/lib/server/controlPlane/tenantRoleWorkflow'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
type RouteContext = { params: Promise<{ tenantId: string }> }

export async function POST(request: Request, context: RouteContext) {
  const requestId = newRequestId()
  const auth = await requireAuthenticated(request, requestId, { requireCsrf: true })
  if (!auth.ok) return auth.response
  try {
    const { tenantId } = await context.params
    const denied = await authorizeTenantMembers(request, requestId, tenantId, auth.principal, auth.authz)
    if (denied) return denied

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!body || typeof body !== 'object') {
      return cpError(400, 'invalid_json', requestId)
    }
    const op = body.op
    const targetUserId = body.targetUserId
    const expectedRevision = body.expectedRevision
    if (
      (op !== 'create' && op !== 'update' && op !== 'delete') ||
      typeof targetUserId !== 'string' ||
      (expectedRevision !== undefined && (!Number.isSafeInteger(expectedRevision) || Number(expectedRevision) < 1))
    ) {
      return cpError(400, 'invalid_role_change_preview', requestId)
    }

    const summary = await auth.authz.getUserSummary(auth.principal)
    // Conservative default: operator requires explicit delegation policy and is
    // not implicitly delegable by Tenant Admin during Phase 2 migration.
    const result = await previewTenantRoleChange(cpDb, {
      op,
      tenantId,
      actorId: auth.principal.id,
      platformAdmin: summary.isPlatformAdmin,
      delegatedRoles: summary.isPlatformAdmin ? ['tenant_admin', 'developer', 'operator', 'viewer'] : ['developer', 'viewer'],
      targetUserId,
      expectedRevision: expectedRevision as number | undefined,
      document: body.document
    })
    return cpJson(result, result.ok ? 200 : 422)
  } catch (error) {
    return handleControlPlaneError(error, requestId)
  }
}
