import { emitAuditEvent } from '@/lib/server/controlPlane/audit'
import {
  buildClearCsrfCookieHeader,
  buildClearSessionCookieHeader,
  cpNoContent,
  handleControlPlaneError,
  newRequestId,
  requireAuthenticated
} from '@/lib/server/controlPlane/http'
import { revokeSessionById } from '@/lib/server/controlPlane/providers'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function POST(request: Request) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId, { requireCsrf: true })
  if (!authResult.ok) return authResult.response

  try {
    const { principal } = authResult
    if (!principal.sessionId.startsWith('ext:')) {
      await revokeSessionById(principal.sessionId)
    }

    await emitAuditEvent({
      actorId: principal.id,
      actorName: principal.displayName,
      action: 'auth.logout',
      resourceType: 'session',
      resourceId: principal.sessionId,
      result: 'allow',
      requestId
    })

    const headers = new Headers()
    headers.append('Set-Cookie', buildClearSessionCookieHeader())
    headers.append('Set-Cookie', buildClearCsrfCookieHeader())
    return cpNoContent(headers)
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}
