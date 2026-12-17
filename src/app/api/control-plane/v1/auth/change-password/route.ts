import { emitAuditEvent } from '@/lib/server/controlPlane/audit'
import { cpDb } from '@/lib/server/controlPlane/db'
import {
  buildCsrfCookieHeader,
  buildSessionCookieHeader,
  cpError,
  cpJson,
  handleControlPlaneError,
  newRequestId,
  requireAuthenticated
} from '@/lib/server/controlPlane/http'
import { hashPassword, verifyPassword } from '@/lib/server/controlPlane/password'
import {
  createLocalSession,
  getAuthProvider,
  revokeAllUserSessions
} from '@/lib/server/controlPlane/providers'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function POST(request: Request) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId, { requireCsrf: true })
  if (!authResult.ok) return authResult.response

  try {
    if (!getAuthProvider().isLocalManaged()) {
      return cpError(403, 'local_password_management_disabled', requestId)
    }

    const body = (await request.json().catch(() => null)) as {
      currentPassword?: unknown
      newPassword?: unknown
    } | null
    const currentPassword = typeof body?.currentPassword === 'string' ? body.currentPassword : ''
    const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : ''

    if (!currentPassword || newPassword.length < 8) {
      return cpError(400, 'invalid_password', requestId)
    }

    const { principal } = authResult
    const res = await cpDb.query<{ password_hash: string | null }>(
      `SELECT password_hash FROM cp_users WHERE id = $1 AND auth_issuer = 'local'`,
      [principal.id]
    )
    const ok = await verifyPassword(currentPassword, res.rows[0]?.password_hash)
    if (!ok) {
      await emitAuditEvent({
        actorId: principal.id,
        actorName: principal.displayName,
        action: 'auth.change_password',
        resourceType: 'user',
        resourceId: principal.id,
        result: 'deny',
        requestId
      })
      return cpError(401, 'invalid_current_password', requestId)
    }

    const nextHash = await hashPassword(newPassword)
    await cpDb.query(
      `UPDATE cp_users SET password_hash = $1, revision = revision + 1, updated_at = NOW() WHERE id = $2`,
      [nextHash, principal.id]
    )
    // MGD-05a: Changing password revokes all existing sessions; issue a fresh rotated session for caller.
    await revokeAllUserSessions(principal.id)
    const nextSession = await createLocalSession(principal.id)

    await emitAuditEvent({
      actorId: principal.id,
      actorName: principal.displayName,
      action: 'auth.change_password',
      resourceType: 'user',
      resourceId: principal.id,
      result: 'allow',
      requestId
    })

    const headers = new Headers()
    headers.append('Set-Cookie', buildSessionCookieHeader(nextSession.sessionToken))
    headers.append('Set-Cookie', buildCsrfCookieHeader(nextSession.csrfToken))
    return cpJson({ ok: true, csrfToken: nextSession.csrfToken, expiresAt: nextSession.expiresAt }, 200, headers)
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}
