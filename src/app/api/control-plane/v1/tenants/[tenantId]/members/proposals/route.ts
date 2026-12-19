import { emitAuditEvent } from '@/lib/server/controlPlane/audit'
import { cpDb } from '@/lib/server/controlPlane/db'
import { cpError, cpJson, handleControlPlaneError, newRequestId, requireAuthenticated } from '@/lib/server/controlPlane/http'
import { authorizeTenantMembers } from '@/lib/server/controlPlane/tenantMemberAccess'
import { submitTenantRoleChangeProposal } from '@/lib/server/controlPlane/tenantRoleWorkflow'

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
    const reason = typeof body.reason === 'string' ? body.reason : ''
    const headerKey = request.headers.get('idempotency-key')?.trim() ?? ''
    const bodyKey = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : ''
    const idempotencyKey = headerKey || bodyKey

    if (
      (op !== 'create' && op !== 'update' && op !== 'delete') ||
      typeof targetUserId !== 'string' ||
      (expectedRevision !== undefined && (!Number.isSafeInteger(expectedRevision) || Number(expectedRevision) < 1))
    ) {
      return cpError(400, 'invalid_role_change_proposal', requestId)
    }

    const summary = await auth.authz.getUserSummary(auth.principal)
    const result = await submitTenantRoleChangeProposal(cpDb, {
      op,
      tenantId,
      actorId: auth.principal.id,
      platformAdmin: summary.isPlatformAdmin,
      delegatedRoles: summary.isPlatformAdmin ? ['tenant_admin', 'developer', 'operator', 'viewer'] : ['developer', 'viewer'],
      targetUserId,
      expectedRevision: expectedRevision as number | undefined,
      document: body.document,
      reason,
      idempotencyKey,
      requestId
    })

    await emitAuditEvent({
      actorId: auth.principal.id,
      actorName: auth.principal.displayName,
      action: 'tenant_role.proposal.submit',
      resourceType: 'tenant_role_binding',
      resourceId: targetUserId,
      result: result.ok ? 'allow' : 'deny',
      requestId,
      metadata: {
        tenantId,
        op,
        changeId: result.ok ? result.changeId : null,
        code: result.ok ? null : result.code
      }
    })

    if (!result.ok) {
      return cpJson({ code: result.code, errors: result.errors ?? [] }, result.status)
    }
    return cpJson(result, result.deduplicated ? 200 : 202)
  } catch (error) {
    return handleControlPlaneError(error, requestId)
  }
}
