import { emitAuditEvent } from '@/lib/server/controlPlane/audit'
import { cpDb } from '@/lib/server/controlPlane/db'
import { cpError, cpJson, handleControlPlaneError, newRequestId, requireAuthenticated } from '@/lib/server/controlPlane/http'
import { decideTenantRoleChangeInTx } from '@/lib/server/controlPlane/tenantRoleWorkflow'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
type RouteContext = { params: Promise<{ tenantId: string; changeId: string }> }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function POST(request: Request, context: RouteContext) {
  const requestId = newRequestId()
  const auth = await requireAuthenticated(request, requestId, { requireCsrf: true })
  if (!auth.ok) return auth.response
  try {
    const { tenantId, changeId } = await context.params
    if (!tenantId || request.headers.get('x-tenant-id') !== tenantId) {
      return cpError(400, 'tenant_scope_mismatch', requestId)
    }
    if (!UUID_RE.test(changeId)) {
      return cpError(400, 'invalid_change_id', requestId)
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!body || typeof body !== 'object') {
      return cpError(400, 'invalid_json', requestId)
    }
    const decision = body.decision
    const reason = typeof body.reason === 'string' ? body.reason : ''
    const expectedChangeRevision = body.expectedChangeRevision
    const headerKey = request.headers.get('idempotency-key')?.trim() ?? ''
    const bodyKey = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : ''
    const idempotencyKey = headerKey || bodyKey

    if (
      (decision !== 'approve' && decision !== 'reject') ||
      !Number.isSafeInteger(expectedChangeRevision) ||
      Number(expectedChangeRevision) < 1 ||
      !idempotencyKey
    ) {
      return cpError(400, 'invalid_decision_payload', requestId)
    }

    const summary = await auth.authz.getUserSummary(auth.principal)
    const result = await cpDb.withTransaction(client =>
      decideTenantRoleChangeInTx(client, {
        tenantId,
        changeId,
        decision,
        reason,
        expectedChangeRevision: Number(expectedChangeRevision),
        idempotencyKey,
        reviewerId: auth.principal.id,
        reviewerName: auth.principal.displayName,
        reviewerPlatformAdmin: summary.isPlatformAdmin,
        delegatedRoles: summary.isPlatformAdmin ? ['tenant_admin', 'developer', 'operator', 'viewer'] : ['developer', 'viewer'],
        requestId
      })
    )

    await emitAuditEvent({
      actorId: auth.principal.id,
      actorName: auth.principal.displayName,
      action: `tenant_role.proposal.${decision}`,
      resourceType: 'config_change',
      resourceId: changeId,
      result: result.ok ? 'allow' : 'deny',
      requestId,
      metadata: {
        tenantId,
        status: result.ok ? result.status : null,
        code: result.ok ? null : result.code
      }
    })

    if (!result.ok) {
      return cpJson({ code: result.code, errors: result.errors ?? [] }, result.status)
    }
    return cpJson(result, 200)
  } catch (error) {
    return handleControlPlaneError(error, requestId)
  }
}
