import { emitAuditEvent } from '@/lib/server/controlPlane/audit'
import { cpDb } from '@/lib/server/controlPlane/db'
import {
  buildCsrfCookieHeader,
  buildSessionCookieHeader,
  checkLoginRateLimit,
  clearLoginFailures,
  cpError,
  cpJson,
  getClientIp,
  guardManagedRoute,
  handleControlPlaneError,
  newRequestId,
  recordLoginFailure,
  verifyOrigin
} from '@/lib/server/controlPlane/http'
import { verifyPassword } from '@/lib/server/controlPlane/password'
import {
  createLocalSession,
  getAuthProvider,
  getAuthzProvider
} from '@/lib/server/controlPlane/providers'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function POST(request: Request) {
  const requestId = newRequestId()
  const modeErr = guardManagedRoute(requestId)
  if (modeErr) return modeErr

  if (!verifyOrigin(request)) {
    return cpError(403, 'origin_mismatch', requestId)
  }

  try {
    const auth = getAuthProvider()
    if (!auth.isLocalManaged()) {
      await emitAuditEvent({
        actorId: 'anonymous',
        action: 'auth.login',
        resourceType: 'session',
        result: 'deny',
        requestId,
        metadata: { reason: 'local_login_disabled' }
      })
      return cpError(403, 'local_login_disabled', requestId)
    }

    const body = (await request.json().catch(() => null)) as {
      username?: unknown
      password?: unknown
    } | null
    const username = typeof body?.username === 'string' ? body.username.trim() : ''
    const password = typeof body?.password === 'string' ? body.password : ''

    const clientIp = getClientIp(request)
    const rateKey = `${clientIp}:${username.toLowerCase()}`
    const rate = checkLoginRateLimit(rateKey)
    if (!rate.allowed) {
      await emitAuditEvent({
        actorId: 'anonymous',
        action: 'auth.login',
        resourceType: 'session',
        result: 'deny',
        requestId,
        metadata: { reason: 'rate_limited' }
      })
      return cpError(
        429,
        'rate_limited',
        requestId,
        { retryAfterSec: rate.retryAfterSec },
        { 'Retry-After': String(rate.retryAfterSec) }
      )
    }

    if (!username || !password) {
      recordLoginFailure(rateKey)
      return cpError(401, 'invalid_credentials', requestId)
    }

    const userRes = await cpDb.query<{
      id: string
      username: string
      display_name: string
      password_hash: string | null
      status: 'active' | 'disabled'
      auth_issuer: string
      auth_subject: string | null
    }>(
      `SELECT id, username, display_name, password_hash, status, auth_issuer, auth_subject
       FROM cp_users
       WHERE LOWER(username) = LOWER($1) AND auth_issuer = 'local'`,
      [username]
    )

    const user = userRes.rows[0]
    const valid = user && user.status === 'active'
      ? await verifyPassword(password, user.password_hash)
      : false

    if (!user || user.status !== 'active' || !valid) {
      recordLoginFailure(rateKey)
      await emitAuditEvent({
        actorId: user?.id ?? 'anonymous',
        action: 'auth.login',
        resourceType: 'session',
        result: 'deny',
        requestId,
        metadata: { reason: 'invalid_credentials' }
      })
      return cpError(401, 'invalid_credentials', requestId)
    }

    clearLoginFailures(rateKey)
    const session = await createLocalSession(user.id)

    const teamsRes = await cpDb.query<{ team_id: string }>(
      `SELECT team_id FROM cp_team_members WHERE user_id = $1`,
      [user.id]
    )
    const teamIds = teamsRes.rows.map((r) => r.team_id)
    const authz = getAuthzProvider()
    const summary = await authz.getUserSummary({
      id: user.id,
      username: user.username,
      displayName: user.display_name,
      status: user.status,
      issuer: user.auth_issuer,
      subject: user.auth_subject,
      teamIds,
      sessionId: session.sessionId,
      expiresAt: session.expiresAt,
      csrfTokenHash: ''
    })

    await emitAuditEvent({
      actorId: user.id,
      actorName: user.display_name,
      action: 'auth.login',
      resourceType: 'session',
      resourceId: session.sessionId,
      result: 'allow',
      requestId
    })

    const headers = new Headers()
    headers.append('Set-Cookie', buildSessionCookieHeader(session.sessionToken))
    headers.append('Set-Cookie', buildCsrfCookieHeader(session.csrfToken))

    return cpJson(
      {
        user: {
          id: user.id,
          username: user.username,
          displayName: user.display_name,
          teamIds
        },
        expiresAt: session.expiresAt,
        csrfToken: session.csrfToken,
        isPlatformAdmin: summary.isPlatformAdmin,
        managedTeamIds: summary.managedTeamIds,
        allowedNav: summary.allowedNav
      },
      200,
      headers
    )
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}
