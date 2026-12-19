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

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(request: Request) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId)
  if (!authResult.ok) return authResult.response

  try {
    const { principal, authz } = authResult
    const decision = await authz.authorize(principal, 'users.write', { type: 'binding' })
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
       ORDER BY created_at ASC`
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

export async function PUT(request: Request) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId, { requireCsrf: true })
  if (!authResult.ok) return authResult.response

  try {
    const { principal, authz } = authResult
    const decision = await authz.authorize(principal, 'users.write', { type: 'binding' })
    if (!decision.allow) {
      await emitAuditEvent({
        actorId: principal.id,
        actorName: principal.displayName,
        action: 'bindings.update_global',
        resourceType: 'binding',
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

    const normalized: {
      teamId: string | null
      environment: 'DEV' | 'UAT' | 'PROD' | null
      runtimeId: string | null
      role: string
      sensitiveActions: string[]
    }[] = []

    for (const entry of body.bindings) {
      if (!entry || typeof entry !== 'object') return cpError(400, 'invalid_binding_entry', requestId)
      const e = entry as Record<string, unknown>
      if (!isFixedRole(e.role)) return cpError(400, 'invalid_role', requestId)
      const teamId = typeof e.teamId === 'string' && e.teamId.trim() ? e.teamId.trim() : null
      if (e.role !== 'platform_admin' && !teamId) {
        return cpError(400, 'team_required_for_non_platform_role', requestId)
      }
      const env = e.environment == null || e.environment === '' ? null : String(e.environment)
      if (env !== null && env !== 'DEV' && env !== 'UAT' && env !== 'PROD') {
        return cpError(400, 'invalid_environment', requestId)
      }
      const runtimeId =
        typeof e.runtimeId === 'string' && e.runtimeId.trim() ? e.runtimeId.trim() : null
      const sensitiveActions = (Array.isArray(e.sensitiveActions) ? e.sensitiveActions : []).filter(
        isSensitiveAction
      )
      normalized.push({
        teamId: e.role === 'platform_admin' && !teamId ? null : teamId,
        environment: env,
        runtimeId,
        role: e.role,
        sensitiveActions
      })
    }

    // Prevent removing the last active Platform Admin's platform_admin role
    if (subjectType === 'user') {
      const keepsPlatformAdmin = normalized.some(
        (b) => b.role === 'platform_admin' && b.teamId === null && b.environment === null && b.runtimeId === null
      )
      if (!keepsPlatformAdmin) {
        const otherAdmins = await cpDb.query<{ count: string }>(
          `SELECT COUNT(DISTINCT u.id)::text AS count
           FROM cp_users u
           JOIN cp_role_bindings b ON b.subject_type = 'user' AND b.subject_id = u.id
           WHERE u.status = 'active'
             AND b.role = 'platform_admin'
             AND b.team_id IS NULL
             AND b.environment IS NULL
             AND b.runtime_id IS NULL
             AND u.id <> $1`,
          [subjectId]
        )
        const wasAdmin = await cpDb.query<{ exists: boolean }>(
          `SELECT EXISTS(
             SELECT 1 FROM cp_role_bindings
             WHERE subject_type = 'user' AND subject_id = $1
               AND role = 'platform_admin' AND team_id IS NULL AND environment IS NULL AND runtime_id IS NULL
           ) AS exists`,
          [subjectId]
        )
        if (wasAdmin.rows[0]?.exists && Number(otherAdmins.rows[0]?.count ?? 0) === 0) {
          return cpError(409, 'last_platform_admin', requestId)
        }
      }
    }

    await cpDb.withTransaction(async (client) => {
      await client.query(
        `DELETE FROM cp_role_bindings WHERE subject_type = $1 AND subject_id = $2`,
        [subjectType, subjectId]
      )
      for (const b of normalized) {
        await client.query(
          `INSERT INTO cp_role_bindings (id, subject_type, subject_id, team_id, environment, runtime_id, role, sensitive_actions)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text[])`,
          [randomUUID(), subjectType, subjectId, b.teamId, b.environment, b.runtimeId, b.role, b.sensitiveActions]
        )
      }
    })

    await emitAuditEvent({
      actorId: principal.id,
      actorName: principal.displayName,
      action: 'bindings.update_global',
      resourceType: subjectType,
      resourceId: subjectId,
      result: 'allow',
      requestId
    })

    return cpJson({ ok: true, count: normalized.length })
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}
