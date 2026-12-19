import { emitAuditEvent } from '@/lib/server/controlPlane/audit'
import { cpDb } from '@/lib/server/controlPlane/db'
import {
  cpError,
  cpJson,
  handleControlPlaneError,
  newRequestId,
  requireAuthenticated
} from '@/lib/server/controlPlane/http'
import { guardLegacyConfigWrite } from '@/lib/server/controlPlane/tenants'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

type RouteContext = { params: Promise<{ id: string }> }

export async function GET(request: Request, context: RouteContext) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId)
  if (!authResult.ok) return authResult.response

  try {
    const { principal, authz } = authResult
    const { id: teamId } = await context.params
    const decision = await authz.authorize(principal, 'team.members.read', {
      type: 'team',
      id: teamId,
      teamId
    })
    if (!decision.allow) return cpError(403, 'forbidden', requestId)

    const res = await cpDb.query<{
      user_id: string
      username: string
      display_name: string
      status: string
    }>(
      `SELECT u.id AS user_id, u.username, u.display_name, u.status
       FROM cp_team_members m
       JOIN cp_users u ON u.id = m.user_id
       WHERE m.team_id = $1
       ORDER BY LOWER(u.username) ASC`,
      [teamId]
    )

    return cpJson({
      teamId,
      members: res.rows.map((r) => ({
        userId: r.user_id,
        username: r.username,
        displayName: r.display_name,
        status: r.status
      }))
    })
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}

export async function PUT(request: Request, context: RouteContext) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId, { requireCsrf: true })
  if (!authResult.ok) return authResult.response

  try {
    const { principal, authz } = authResult
    const { id: teamId } = await context.params
    const decision = await authz.authorize(principal, 'team.members.write', {
      type: 'team',
      id: teamId,
      teamId
    })
    if (!decision.allow) {
      await emitAuditEvent({
        actorId: principal.id,
        actorName: principal.displayName,
        teamId,
        action: 'team.members.update',
        resourceType: 'team',
        resourceId: teamId,
        result: 'deny',
        requestId
      })
      return cpError(403, 'forbidden', requestId)
    }

    if (!authz.isLocalManaged()) {
      return cpError(403, 'external_authz_readonly', requestId)
    }

    const gitOpsErr = guardLegacyConfigWrite(requestId, '/api/control-plane/v1/platform/config/plans')
    if (gitOpsErr) return gitOpsErr

    const body = (await request.json().catch(() => null)) as { userIds?: unknown } | null
    if (!Array.isArray(body?.userIds)) {
      return cpError(400, 'invalid_members', requestId)
    }
    const nextUserIds = [...new Set(body.userIds.filter((x): x is string => typeof x === 'string' && x.length > 0))]

    const summary = await authz.getUserSummary(principal)

    // Team Admin cannot remove themselves or manipulate platform_admin/team_admin memberships to escalate.
    if (!summary.isPlatformAdmin && !nextUserIds.includes(principal.id)) {
      return cpError(403, 'cannot_modify_self_membership', requestId)
    }

    await cpDb.withTransaction(async (client) => {
      const prevRes = await client.query<{ user_id: string }>(
        `SELECT user_id FROM cp_team_members WHERE team_id = $1`,
        [teamId]
      )
      const prevSet = new Set(prevRes.rows.map((r) => r.user_id))
      const nextSet = new Set(nextUserIds)
      const removed = [...prevSet].filter((uid) => !nextSet.has(uid))

      await client.query(`DELETE FROM cp_team_members WHERE team_id = $1`, [teamId])
      for (const uid of nextSet) {
        await client.query(
          `INSERT INTO cp_team_members (team_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [teamId, uid]
        )
      }
      if (removed.length) {
        await client.query(
          `DELETE FROM cp_role_bindings
           WHERE subject_type = 'user' AND team_id = $1 AND subject_id = ANY($2::uuid[])`,
          [teamId, removed]
        )
      }
    })

    await emitAuditEvent({
      actorId: principal.id,
      actorName: principal.displayName,
      teamId,
      action: 'team.members.update',
      resourceType: 'team',
      resourceId: teamId,
      result: 'allow',
      requestId
    })

    return cpJson({ teamId, memberCount: nextUserIds.length })
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}
