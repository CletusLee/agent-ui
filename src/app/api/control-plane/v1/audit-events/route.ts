import { emitAuditEvent, queryAuditEvents } from '@/lib/server/controlPlane/audit'
import {
  cpError,
  cpJson,
  handleControlPlaneError,
  newRequestId,
  requireAuthenticated
} from '@/lib/server/controlPlane/http'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(request: Request) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId)
  if (!authResult.ok) return authResult.response

  try {
    const { principal, authz } = authResult
    const decision = await authz.authorize(principal, 'audit.read', { type: 'audit' })
    if (!decision.allow) {
      await emitAuditEvent({
        actorId: principal.id,
        actorName: principal.displayName,
        action: 'audit.read',
        resourceType: 'audit',
        result: 'deny',
        requestId
      })
      return cpError(403, 'forbidden', requestId)
    }

    const summary = await authz.getUserSummary(principal)
    const url = new URL(request.url)
    const cursor = url.searchParams.get('cursor')
    const limitRaw = Number(url.searchParams.get('limit') ?? 30)

    const result = await queryAuditEvents({
      isPlatformAdmin: summary.isPlatformAdmin,
      managedTeamIds: summary.managedTeamIds,
      cursor,
      limit: Number.isFinite(limitRaw) ? limitRaw : 30
    })

    return cpJson(result)
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}
