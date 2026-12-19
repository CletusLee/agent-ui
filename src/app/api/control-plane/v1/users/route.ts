import { randomUUID } from 'node:crypto'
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
import { getAuthProvider } from '@/lib/server/controlPlane/providers'
import { isFixedRole } from '@/lib/server/controlPlane/rbac'
import { guardLegacyConfigWrite } from '@/lib/server/controlPlane/tenants'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(request: Request) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId)
  if (!authResult.ok) return authResult.response

  try {
    const { principal, authz } = authResult
    const decision = await authz.authorize(principal, 'users.read', { type: 'user' })
    if (!decision.allow) {
      await emitAuditEvent({
        actorId: principal.id,
        actorName: principal.displayName,
        action: 'users.read',
        resourceType: 'user',
        result: 'deny',
        requestId
      })
      return cpError(403, 'forbidden', requestId)
    }

    const summary = await authz.getUserSummary(principal)
    const usersRes = summary.isPlatformAdmin
      ? await cpDb.query<{
          id: string
          username: string
          display_name: string
          status: 'active' | 'disabled'
          auth_issuer: string
          revision: number
          created_at: Date | string
        }>(
          `SELECT id, username, display_name, status, auth_issuer, revision, created_at
           FROM cp_users
           ORDER BY LOWER(username) ASC`
        )
      : await cpDb.query<{
          id: string
          username: string
          display_name: string
          status: 'active' | 'disabled'
          auth_issuer: string
          revision: number
          created_at: Date | string
        }>(
          `SELECT u.id, u.username, u.display_name, u.status, u.auth_issuer, u.revision, u.created_at
           FROM cp_users u
           WHERE EXISTS (
             SELECT 1 FROM cp_team_members m
             WHERE m.user_id = u.id AND m.team_id = ANY($1::uuid[])
           )
           ORDER BY LOWER(u.username) ASC`,
          [summary.managedTeamIds]
        )

    const userIds = usersRes.rows.map((u) => u.id)
    const membersRes = userIds.length
      ? await cpDb.query<{ user_id: string; team_id: string; team_name: string }>(
          `SELECT m.user_id, m.team_id, t.name AS team_name
           FROM cp_team_members m
           JOIN cp_teams t ON t.id = m.team_id
           WHERE m.user_id = ANY($1::uuid[])`,
          [userIds]
        )
      : { rows: [] }

    const bindingsRes = userIds.length
      ? await cpDb.query<{
          id: string
          subject_id: string
          team_id: string | null
          environment: string | null
          runtime_id: string | null
          role: string
          sensitive_actions: string[]
          revision: number
        }>(
          `SELECT id, subject_id, team_id, environment, runtime_id, role, sensitive_actions, revision
           FROM cp_role_bindings
           WHERE subject_type = 'user' AND subject_id = ANY($1::uuid[])`,
          [userIds]
        )
      : { rows: [] }

    const items = usersRes.rows.map((u) => {
      const teams = membersRes.rows
        .filter((m) => m.user_id === u.id)
        .filter((m) => summary.isPlatformAdmin || summary.managedTeamIds.includes(m.team_id))
        .map((m) => ({ id: m.team_id, name: m.team_name }))
      const bindings = bindingsRes.rows
        .filter((b) => b.subject_id === u.id)
        .filter((b) => summary.isPlatformAdmin || (b.team_id && summary.managedTeamIds.includes(b.team_id)))
        .map((b) => ({
          id: b.id,
          teamId: b.team_id,
          environment: b.environment,
          runtimeId: b.runtime_id,
          role: b.role,
          sensitiveActions: b.sensitive_actions ?? [],
          revision: b.revision
        }))
      return {
        id: u.id,
        username: u.username,
        displayName: u.display_name,
        status: u.status,
        authIssuer: u.auth_issuer,
        revision: u.revision,
        createdAt: u.created_at instanceof Date ? u.created_at.toISOString() : String(u.created_at),
        teams,
        bindings
      }
    })

    return cpJson({ items })
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}

export async function POST(request: Request) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId, { requireCsrf: true })
  if (!authResult.ok) return authResult.response

  try {
    const { principal, authz } = authResult
    const decision = await authz.authorize(principal, 'users.write', { type: 'user' })
    if (!decision.allow) {
      await emitAuditEvent({
        actorId: principal.id,
        actorName: principal.displayName,
        action: 'users.create',
        resourceType: 'user',
        result: 'deny',
        requestId
      })
      return cpError(403, 'forbidden', requestId)
    }

    if (!getAuthProvider().isLocalManaged()) {
      return cpError(403, 'local_user_management_disabled', requestId)
    }

    const body = (await request.json().catch(() => null)) as {
      username?: unknown
      displayName?: unknown
      password?: unknown
      teamId?: unknown
      role?: unknown
    } | null

    const username = typeof body?.username === 'string' ? body.username.trim() : ''
    const displayName =
      typeof body?.displayName === 'string' && body.displayName.trim()
        ? body.displayName.trim()
        : username
    const password = typeof body?.password === 'string' ? body.password : ''
    const teamId = typeof body?.teamId === 'string' && body.teamId.trim() ? body.teamId.trim() : null
    const role = body?.role

    // CFG-02: When GitOps Config as Code is active, POST /users with role or teamId MUST fail atomically
    // before creating the user account (pure identity creation remains allowed).
    if (teamId !== null || role !== undefined) {
      const gitOpsErr = guardLegacyConfigWrite(requestId, '/api/control-plane/v1/platform/config/plans')
      if (gitOpsErr) return gitOpsErr
    }

    if (!/^[a-zA-Z0-9._-]{2,64}$/.test(username)) {
      return cpError(400, 'invalid_username', requestId)
    }
    if (password.length < 8) {
      return cpError(400, 'invalid_password', requestId)
    }
    if (role !== undefined && !isFixedRole(role)) {
      return cpError(400, 'invalid_role', requestId)
    }
    if (role && role !== 'platform_admin' && !teamId) {
      return cpError(400, 'team_required_for_role', requestId)
    }

    const passwordHash = await hashPassword(password)
    const userId = randomUUID()

    await cpDb.withTransaction(async (client) => {
      await client.query(
        `INSERT INTO cp_users (id, username, display_name, password_hash, status, auth_issuer)
         VALUES ($1, $2, $3, $4, 'active', 'local')`,
        [userId, username, displayName, passwordHash]
      )
      if (teamId) {
        await client.query(
          `INSERT INTO cp_team_members (team_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [teamId, userId]
        )
      }
      if (role && authz.isLocalManaged()) {
        await client.query(
          `INSERT INTO cp_role_bindings (id, subject_type, subject_id, team_id, environment, runtime_id, role, sensitive_actions)
           VALUES ($1, 'user', $2, $3, NULL, NULL, $4, '{}')`,
          [randomUUID(), userId, role === 'platform_admin' ? null : teamId, role]
        )
      }
    })

    await emitAuditEvent({
      actorId: principal.id,
      actorName: principal.displayName,
      teamId,
      action: 'users.create',
      resourceType: 'user',
      resourceId: userId,
      result: 'allow',
      requestId
    })

    return cpJson({ id: userId, username, displayName, status: 'active', revision: 1 }, 201)
  } catch (err) {
    if (err && typeof err === 'object' && (err as { code?: string }).code === '23505') {
      return cpError(409, 'username_exists', requestId)
    }
    return handleControlPlaneError(err, requestId)
  }
}
