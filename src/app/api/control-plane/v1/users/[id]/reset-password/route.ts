import { emitAuditEvent } from '@/lib/server/controlPlane/audit'
import { cpDb } from '@/lib/server/controlPlane/db'
import {
  cpError,
  cpJson,
  handleControlPlaneError,
  newRequestId,
  requireAuthenticated
} from '@/lib/server/controlPlane/http'
import { hashPassword } from '@/lib/server/controlPlane/password'
import { getAuthProvider, revokeAllUserSessions } from '@/lib/server/controlPlane/providers'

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
        action: 'users.reset_password',
        resourceType: 'user',
        resourceId: id,
        result: 'deny',
        requestId
      })
      return cpError(403, 'forbidden', requestId)
    }

    if (!getAuthProvider().isLocalManaged()) {
      return cpError(403, 'local_password_management_disabled', requestId)
    }

    const body = (await request.json().catch(() => null)) as { newPassword?: unknown } | null
    const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : ''
    if (newPassword.length < 8) {
      return cpError(400, 'invalid_password', requestId)
    }

    const nextHash = await hashPassword(newPassword)
    const upd = await cpDb.query<{ id: string }>(
      `UPDATE cp_users
       SET password_hash = $1, revision = revision + 1, updated_at = NOW()
       WHERE id = $2 AND auth_issuer = 'local'
       RETURNING id`,
      [nextHash, id]
    )
    if (!upd.rows[0]) {
      return cpError(404, 'user_not_found', requestId)
    }

    // MGD-04: Resetting password immediately revokes all existing sessions.
    await revokeAllUserSessions(id)

    await emitAuditEvent({
      actorId: principal.id,
      actorName: principal.displayName,
      action: 'users.reset_password',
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
