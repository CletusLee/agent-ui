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

export async function PATCH(request: Request, context: RouteContext) {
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
        action: 'users.update',
        resourceType: 'user',
        resourceId: id,
        result: 'deny',
        requestId
      })
      return cpError(403, 'forbidden', requestId)
    }

    const body = (await request.json().catch(() => null)) as {
      status?: unknown
      displayName?: unknown
      teamIds?: unknown
      expectedRevision?: unknown
    } | null

    const status = body?.status
    if (status !== undefined && status !== 'active' && status !== 'disabled') {
      return cpError(400, 'invalid_status', requestId)
    }
    const expectedRevision =
      typeof body?.expectedRevision === 'number' ? body.expectedRevision : undefined

    const existingRes = await cpDb.query<{
      id: string
      username: string
      display_name: string
      status: 'active' | 'disabled'
      revision: number
    }>(`SELECT id, username, display_name, status, revision FROM cp_users WHERE id = $1`, [id])

    const existing = existingRes.rows[0]
    if (!existing) {
      return cpError(404, 'user_not_found', requestId)
    }
    if (expectedRevision !== undefined && existing.revision !== expectedRevision) {
      return cpError(409, 'revision_conflict', requestId, { currentRevision: existing.revision })
    }

    // MGD-04: Prohibit disabling the last active Platform Admin.
    if (status === 'disabled' && existing.status === 'active') {
      const adminCountRes = await cpDb.query<{ count: string }>(
        `SELECT COUNT(DISTINCT u.id)::text AS count
         FROM cp_users u
         JOIN cp_role_bindings b ON b.subject_type = 'user' AND b.subject_id = u.id
         WHERE u.status = 'active'
           AND b.role = 'platform_admin'
           AND b.team_id IS NULL
           AND b.environment IS NULL
           AND b.runtime_id IS NULL
           AND u.id <> $1`,
        [id]
      )
      const isTargetAdminRes = await cpDb.query<{ exists: boolean }>(
        `SELECT EXISTS(
           SELECT 1 FROM cp_role_bindings
           WHERE subject_type = 'user' AND subject_id = $1
             AND role = 'platform_admin' AND team_id IS NULL AND environment IS NULL AND runtime_id IS NULL
         ) AS exists`,
        [id]
      )
      if (isTargetAdminRes.rows[0]?.exists && Number(adminCountRes.rows[0]?.count ?? 0) === 0) {
        return cpError(409, 'last_platform_admin', requestId)
      }
    }

    const nextStatus = (status as 'active' | 'disabled' | undefined) ?? existing.status
    const nextDisplayName =
      typeof body?.displayName === 'string' && body.displayName.trim()
        ? body.displayName.trim()
        : existing.display_name

    const nextTeamIds = Array.isArray(body?.teamIds)
      ? body.teamIds.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      : undefined

    let nextRevision = existing.revision + 1

    await cpDb.withTransaction(async (client) => {
      const upd = await client.query<{ revision: number }>(
        `UPDATE cp_users
         SET status = $1, display_name = $2, revision = revision + 1, updated_at = NOW()
         WHERE id = $3 AND revision = $4
         RETURNING revision`,
        [nextStatus, nextDisplayName, id, existing.revision]
      )
      if (!upd.rows[0]) {
        throw new Error('REVISION_CONFLICT')
      }
      nextRevision = upd.rows[0].revision

      if (nextTeamIds !== undefined) {
        const oldMembers = await client.query<{ team_id: string }>(
          `SELECT team_id FROM cp_team_members WHERE user_id = $1`,
          [id]
        )
        const oldSet = new Set(oldMembers.rows.map((r) => r.team_id))
        const newSet = new Set(nextTeamIds)
        const removedTeams = [...oldSet].filter((t) => !newSet.has(t))

        await client.query(`DELETE FROM cp_team_members WHERE user_id = $1`, [id])
        for (const tid of newSet) {
          await client.query(
            `INSERT INTO cp_team_members (team_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [tid, id]
          )
        }
        // MGD-05b: Removing a user from a team clears old team bindings & sensitive grants immediately.
        if (removedTeams.length) {
          await client.query(
            `DELETE FROM cp_role_bindings
             WHERE subject_type = 'user' AND subject_id = $1 AND team_id = ANY($2::uuid[])`,
            [id, removedTeams]
          )
        }
      }
    })

    if (nextStatus === 'disabled') {
      await revokeAllUserSessions(id)
    }

    await emitAuditEvent({
      actorId: principal.id,
      actorName: principal.displayName,
      action: nextStatus !== existing.status ? `users.${nextStatus}` : 'users.update',
      resourceType: 'user',
      resourceId: id,
      result: 'allow',
      requestId
    })

    return cpJson({
      id,
      username: existing.username,
      displayName: nextDisplayName,
      status: nextStatus,
      revision: nextRevision
    })
  } catch (err) {
    if (err instanceof Error && err.message === 'REVISION_CONFLICT') {
      return cpError(409, 'revision_conflict', requestId)
    }
    return handleControlPlaneError(err, requestId)
  }
}
