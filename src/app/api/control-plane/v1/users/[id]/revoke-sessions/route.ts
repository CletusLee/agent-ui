import { emitAuditEvent } from '@/lib/server/controlPlane/audit'
import { cpDb } from '@/lib/server/controlPlane/db'
import {
  cpError,
  cpJson,
  handleControlPlaneError,
  newRequestId,
  requireAuthenticated
} from '@/lib/server/controlPlane/http'
import { revokeAllUserSessions } from '@/lib/server/controlPlane/providers'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

type RouteContext = { params: Promise<{ id: string }> }

export async function POST(request: Request, context: RouteContext) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId, { requireCsrf: true })
  if (!authResult.ok) return authResult.response

  try {
    const { principal, authz } = authResult
    const { id } = await context.params
    const decision = await authz.authorize(principal, 'users.write', { type: 'user', id })
    if (!decision.allow) {
      await emitAuditEvent({
        actorId: principal.id,
        actorName: principal.displayName,
        action: 'users.revoke_sessions',
        resourceType: 'user',
        resourceId: id,
        result: 'deny',
        requestId
      })
      return cpError(403, 'forbidden', requestId)
    }

    const exists = await cpDb.query<{ id: string }>(`SELECT id FROM cp_users WHERE id = $1`, [id])
    if (!exists.rows[0]) {
      return cpError(404, 'user_not_found', requestId)
    }

    await revokeAllUserSessions(id)

    await emitAuditEvent({
      actorId: principal.id,
      actorName: principal.displayName,
      action: 'users.revoke_sessions',
      resourceType: 'user',
      resourceId: id,
      result: 'allow',
      requestId
    })

    return cpJson({ ok: true })
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}
