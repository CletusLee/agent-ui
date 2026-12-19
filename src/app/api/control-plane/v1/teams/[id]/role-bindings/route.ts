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
import { isFixedRole, isSensitiveAction } from '@/lib/server/controlPlane/rbac'
import { guardLegacyConfigWrite } from '@/lib/server/controlPlane/tenants'
import { DELEGABLE_ROLES } from '@/lib/server/controlPlane/types'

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
    const decision = await authz.authorize(principal, 'bindings.read', {
      type: 'binding',
      teamId
    })
    if (!decision.allow) return cpError(403, 'forbidden', requestId)

    const res = await cpDb.query<{
      id: string
      subject_type: string
      subject_id: string
      team_id: string | null
      environment: string | null
      runtime_id: string | null
      role: string
      sensitive_actions: string[]
      revision: number
    }>(
      `SELECT id, subject_type, subject_id, team_id, environment, runtime_id, role, sensitive_actions, revision
       FROM cp_role_bindings
       WHERE team_id = $1
       ORDER BY created_at ASC`,
      [teamId]
    )

    return cpJson({
      items: res.rows.map((r) => ({
        id: r.id,
        subjectType: r.subject_type,
        subjectId: r.subject_id,
        teamId: r.team_id,
        environment: r.environment,
        runtimeId: r.runtime_id,
        role: r.role,
        sensitiveActions: r.sensitive_actions ?? [],
        revision: r.revision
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
    const decision = await authz.authorize(principal, 'bindings.write', {
      type: 'binding',
      teamId
    })
    if (!decision.allow) {
      await emitAuditEvent({
        actorId: principal.id,
        actorName: principal.displayName,
        teamId,
        action: 'bindings.update_team',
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

    const summary = await authz.getUserSummary(principal)
    const body = (await request.json().catch(() => null)) as {
      subjectType?: unknown
      subjectId?: unknown
      bindings?: unknown
    } | null

    const subjectType = body?.subjectType === 'team' ? 'team' : 'user'
    const subjectId = typeof body?.subjectId === 'string' ? body.subjectId.trim() : ''
    if (!subjectId || !Array.isArray(body?.bindings)) {
      return cpError(400, 'invalid_bindings', requestId)
    }

    // MGD-05a: Team Admin cannot self-grant or edit own bindings.
    if (!summary.isPlatformAdmin && subjectType === 'user' && subjectId === principal.id) {
      await emitAuditEvent({
        actorId: principal.id,
        actorName: principal.displayName,
        teamId,
        action: 'bindings.update_team',
        resourceType: 'user',
        resourceId: subjectId,
        result: 'deny',
        requestId,
        metadata: { reason: 'self_grant_blocked' }
      })
      return cpError(403, 'self_grant_forbidden', requestId)
    }

    // Validate each binding entry
    const normalized: {
      environment: 'DEV' | 'UAT' | 'PROD' | null
      runtimeId: string | null
      role: string
      sensitiveActions: string[]
    }[] = []

    for (const entry of body.bindings) {
      if (!entry || typeof entry !== 'object') return cpError(400, 'invalid_binding_entry', requestId)
      const e = entry as Record<string, unknown>
      if (!isFixedRole(e.role)) return cpError(400, 'invalid_role', requestId)

      // MGD-05a: Team Admin can ONLY delegate developer/operator/viewer, never platform_admin/team_admin.
      if (!summary.isPlatformAdmin && !DELEGABLE_ROLES.includes(e.role)) {
        await emitAuditEvent({
          actorId: principal.id,
          actorName: principal.displayName,
          teamId,
          action: 'bindings.update_team',
          resourceType: 'user',
          resourceId: subjectId,
          result: 'deny',
          requestId,
          metadata: { reason: 'role_escalation_blocked' }
        })
        return cpError(403, 'role_escalation_forbidden', requestId)
      }

      const env = e.environment == null || e.environment === '' ? null : String(e.environment)
      if (env !== null && env !== 'DEV' && env !== 'UAT' && env !== 'PROD') {
        return cpError(400, 'invalid_environment', requestId)
      }
      const runtimeId =
        typeof e.runtimeId === 'string' && e.runtimeId.trim() ? e.runtimeId.trim() : null

      const sensitiveRaw = Array.isArray(e.sensitiveActions) ? e.sensitiveActions : []
      const sensitiveActions = sensitiveRaw.filter(isSensitiveAction)

      // Only Platform Admin can grant sensitive actions
      if (!summary.isPlatformAdmin && sensitiveActions.length > 0) {
        return cpError(403, 'sensitive_grant_requires_platform_admin', requestId)
      }

      normalized.push({ environment: env, runtimeId, role: e.role, sensitiveActions })
    }

    await cpDb.withTransaction(async (client) => {
      // Ensure target user is in this team
      if (subjectType === 'user') {
        const mem = await client.query(
          `SELECT 1 FROM cp_team_members WHERE team_id = $1 AND user_id = $2`,
          [teamId, subjectId]
        )
        if (!mem.rows[0]) {
          throw new Error('NOT_TEAM_MEMBER')
        }
      }
      await client.query(
        `DELETE FROM cp_role_bindings
         WHERE subject_type = $1 AND subject_id = $2 AND team_id = $3`,
        [subjectType, subjectId, teamId]
      )
      for (const b of normalized) {
        await client.query(
          `INSERT INTO cp_role_bindings (id, subject_type, subject_id, team_id, environment, runtime_id, role, sensitive_actions)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text[])`,
          [randomUUID(), subjectType, subjectId, teamId, b.environment, b.runtimeId, b.role, b.sensitiveActions]
        )
      }
    })

    await emitAuditEvent({
      actorId: principal.id,
      actorName: principal.displayName,
      teamId,
      action: 'bindings.update_team',
      resourceType: subjectType,
      resourceId: subjectId,
      result: 'allow',
      requestId
    })

    return cpJson({ ok: true, count: normalized.length })
  } catch (err) {
    if (err instanceof Error && err.message === 'NOT_TEAM_MEMBER') {
      return cpError(400, 'subject_not_in_team', requestId)
    }
    return handleControlPlaneError(err, requestId)
  }
}
