import { emitAuditEvent } from '@/lib/server/controlPlane/audit'
import { cpDb } from '@/lib/server/controlPlane/db'
import { invalidateFleetCache } from '@/lib/server/controlPlane/fleet'
import {
  cpError,
  cpJson,
  cpNoContent,
  handleControlPlaneError,
  newRequestId,
  requireAuthenticated
} from '@/lib/server/controlPlane/http'
import {
  findApprovedCredential,
  findApprovedEndpoint,
  type RuntimeRow
} from '@/lib/server/controlPlane/runtimes'
import { guardLegacyConfigWrite, requireTenantScope } from '@/lib/server/controlPlane/tenants'
import type { RuntimeEnvironment } from '@/lib/server/controlPlane/types'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

type RouteContext = { params: Promise<{ id: string }> }

export async function GET(request: Request, context: RouteContext) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId)
  if (!authResult.ok) return authResult.response

  try {
    const { principal, authz } = authResult
    const tenantScope = await requireTenantScope(request, principal, requestId)
    if (!tenantScope.ok) return tenantScope.response
    const { id } = await context.params

    const res = tenantScope.tenantId
      ? await cpDb.query<RuntimeRow & { team_name: string }>(
          `SELECT r.*, t.name AS team_name
           FROM cp_runtimes r
           JOIN cp_teams t ON t.id = r.team_id
           WHERE r.id = $1 AND r.tenant_id = $2`,
          [id, tenantScope.tenantId]
        )
      : await cpDb.query<RuntimeRow & { team_name: string }>(
          `SELECT r.*, t.name AS team_name
           FROM cp_runtimes r
           JOIN cp_teams t ON t.id = r.team_id
           WHERE r.id = $1`,
          [id]
        )
    const row = res.rows[0]
    if (!row) return cpError(404, 'not_found', requestId)

    const perms = await authz.getRuntimePermissions(principal, {
      id: row.id,
      teamId: row.team_id,
      environment: row.environment
    })
    // MGD-01 / MGD-05: Non-existent and invisible resources uniformly return 404.
    if (!perms.effectiveRoles.length && !perms.conflict) {
      return cpError(404, 'not_found', requestId)
    }

    return cpJson({
      id: row.id,
      name: row.name,
      environment: row.environment,
      teamId: row.team_id,
      teamName: row.team_name,
      endpointId: row.endpoint_id,
      credentialMode: row.credential_mode,
      credentialId: row.credential_id,
      teamCredentials: row.team_credentials ?? {},
      enabled: row.enabled,
      health: row.enabled ? row.health_status : 'disabled',
      version: row.version,
      capabilities: row.capabilities ?? {},
      checkedAt:
        row.last_checked_at instanceof Date
          ? row.last_checked_at.toISOString()
          : row.last_checked_at ?? null,
      lastCheckReport: row.last_check_report ?? null,
      effectiveRoles: perms.effectiveRoles,
      allowedActions: perms.allowedActions,
      conflict: perms.conflict,
      restrictionReasons: perms.restrictionReasons,
      revision: row.revision
    })
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId, { requireCsrf: true })
  if (!authResult.ok) return authResult.response

  try {
    const { principal, authz } = authResult
    const { id } = await context.params
    const decision = await authz.authorize(principal, 'runtimes.manage', {
      type: 'runtime',
      id,
      runtimeId: id
    })
    if (!decision.allow) {
      await emitAuditEvent({
        actorId: principal.id,
        actorName: principal.displayName,
        action: 'runtimes.update',
        resourceType: 'runtime',
        resourceId: id,
        result: 'deny',
        requestId
      })
      return cpError(403, 'forbidden', requestId)
    }

    const gitOpsErr = guardLegacyConfigWrite(requestId, '/api/control-plane/v1/platform/config/plans')
    if (gitOpsErr) return gitOpsErr

    const body = (await request.json().catch(() => null)) as {
      name?: unknown
      environment?: unknown
      teamId?: unknown
      endpointId?: unknown
      credentialMode?: unknown
      credentialId?: unknown
      teamCredentials?: unknown
      enabled?: unknown
      expectedRevision?: unknown
    } | null

    if (typeof body?.expectedRevision !== 'number') {
      return cpError(400, 'expected_revision_required', requestId)
    }

    const existing = (await cpDb.query<RuntimeRow>(`SELECT * FROM cp_runtimes WHERE id = $1`, [id])).rows[0]
    if (!existing) return cpError(404, 'not_found', requestId)

    if (existing.revision !== body.expectedRevision) {
      return cpError(409, 'revision_conflict', requestId, { currentRevision: existing.revision })
    }

    const nextName =
      typeof body.name === 'string' && body.name.trim() ? body.name.trim() : existing.name
    const nextEnv =
      typeof body.environment === 'string' && ['DEV', 'UAT', 'PROD'].includes(body.environment)
        ? (body.environment as RuntimeEnvironment)
        : existing.environment
    const nextTeamId =
      typeof body.teamId === 'string' && body.teamId.trim() ? body.teamId.trim() : existing.team_id
    const nextEndpointId =
      typeof body.endpointId === 'string' && body.endpointId.trim()
        ? body.endpointId.trim()
        : existing.endpoint_id
    const nextCredMode =
      body.credentialMode === 'per_team' || body.credentialMode === 'service_account'
        ? body.credentialMode
        : existing.credential_mode
    const nextCredId =
      body.credentialId === null
        ? null
        : typeof body.credentialId === 'string'
          ? body.credentialId.trim() || null
          : existing.credential_id
    const nextTeamCreds =
      body.teamCredentials && typeof body.teamCredentials === 'object' && !Array.isArray(body.teamCredentials)
        ? (Object.fromEntries(
            Object.entries(body.teamCredentials as Record<string, unknown>).filter(
              ([k, v]) => typeof k === 'string' && typeof v === 'string' && v.trim().length > 0
            )
          ) as Record<string, string>)
        : existing.team_credentials ?? {}
    const nextEnabled = typeof body.enabled === 'boolean' ? body.enabled : existing.enabled

    if (!findApprovedEndpoint(nextEndpointId, nextEnv, nextTeamId)) {
      return cpError(400, 'invalid_endpoint_option', requestId)
    }
    if (nextCredMode === 'service_account' && nextCredId) {
      if (!findApprovedCredential(nextCredId, nextEnv, nextTeamId)) {
        return cpError(400, 'invalid_credential_option', requestId)
      }
    } else if (nextCredMode === 'per_team') {
      for (const [tid, cid] of Object.entries(nextTeamCreds)) {
        if (!findApprovedCredential(cid, nextEnv, tid)) {
          return cpError(400, 'invalid_credential_option', requestId)
        }
      }
    }

    // MGD-06a: Changing destination, env, team, credential, or re-enabling resets check results.
    const invalidated =
      nextEnv !== existing.environment ||
      nextTeamId !== existing.team_id ||
      nextEndpointId !== existing.endpoint_id ||
      nextCredMode !== existing.credential_mode ||
      nextCredId !== existing.credential_id ||
      JSON.stringify(nextTeamCreds) !== JSON.stringify(existing.team_credentials ?? {}) ||
      (nextEnabled && !existing.enabled)

    const upd = await cpDb.query<{ revision: number }>(
      `UPDATE cp_runtimes
       SET name = $1,
           environment = $2,
           team_id = $3,
           endpoint_id = $4,
           credential_mode = $5,
           credential_id = $6,
           team_credentials = $7::jsonb,
           enabled = $8,
           health_status = CASE WHEN $9 THEN 'unchecked' ELSE health_status END,
           version = CASE WHEN $9 THEN NULL ELSE version END,
           last_checked_at = CASE WHEN $9 THEN NULL ELSE last_checked_at END,
           last_check_report = CASE WHEN $9 THEN NULL ELSE last_check_report END,
           revision = revision + 1,
           updated_at = NOW()
       WHERE id = $10 AND revision = $11
       RETURNING revision`,
      [
        nextName,
        nextEnv,
        nextTeamId,
        nextEndpointId,
        nextCredMode,
        nextCredMode === 'service_account' ? nextCredId : null,
        JSON.stringify(nextCredMode === 'per_team' ? nextTeamCreds : {}),
        nextEnabled,
        invalidated,
        id,
        existing.revision
      ]
    )

    if (!upd.rows[0]) return cpError(409, 'revision_conflict', requestId)

    invalidateFleetCache(id)

    await emitAuditEvent({
      actorId: principal.id,
      actorName: principal.displayName,
      teamId: nextTeamId,
      action:
        nextEnabled !== existing.enabled
          ? nextEnabled
            ? 'runtimes.enable'
            : 'runtimes.disable'
          : 'runtimes.update',
      resourceType: 'runtime',
      resourceId: id,
      result: 'allow',
      requestId
    })

    return cpJson({
      id,
      name: nextName,
      environment: nextEnv,
      teamId: nextTeamId,
      endpointId: nextEndpointId,
      credentialMode: nextCredMode,
      enabled: nextEnabled,
      health: !nextEnabled ? 'disabled' : invalidated ? 'unchecked' : existing.health_status,
      checkedAt: invalidated ? null : existing.last_checked_at,
      revision: upd.rows[0].revision
    })
  } catch (err) {
    if (err && typeof err === 'object' && (err as { code?: string }).code === '23505') {
      return cpError(409, 'runtime_name_exists', requestId)
    }
    return handleControlPlaneError(err, requestId)
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId, { requireCsrf: true })
  if (!authResult.ok) return authResult.response

  try {
    const { principal, authz } = authResult
    const { id } = await context.params
    const decision = await authz.authorize(principal, 'runtimes.manage', {
      type: 'runtime',
      id,
      runtimeId: id
    })
    if (!decision.allow) {
      await emitAuditEvent({
        actorId: principal.id,
        actorName: principal.displayName,
        action: 'runtimes.delete',
        resourceType: 'runtime',
        resourceId: id,
        result: 'deny',
        requestId
      })
      return cpError(403, 'forbidden', requestId)
    }

    const gitOpsErr = guardLegacyConfigWrite(requestId, '/api/control-plane/v1/platform/config/plans')
    if (gitOpsErr) return gitOpsErr

    const url = new URL(request.url)
    const revParam = url.searchParams.get('expectedRevision')
    const expectedRevision = revParam !== null ? Number(revParam) : NaN
    if (!Number.isFinite(expectedRevision)) {
      return cpError(400, 'expected_revision_required', requestId)
    }

    const existing = (
      await cpDb.query<{ id: string; team_id: string; revision: number }>(
        `SELECT id, team_id, revision FROM cp_runtimes WHERE id = $1`,
        [id]
      )
    ).rows[0]
    if (!existing) return cpError(404, 'not_found', requestId)
    if (existing.revision !== expectedRevision) {
      return cpError(409, 'revision_conflict', requestId, { currentRevision: existing.revision })
    }

    // MGD-06: Removes platform registration & runtime-scoped bindings (ON DELETE CASCADE); never deletes upstream AgentOS data.
    const del = await cpDb.query(`DELETE FROM cp_runtimes WHERE id = $1 AND revision = $2`, [
      id,
      expectedRevision
    ])
    if (del.rowCount === 0) return cpError(409, 'revision_conflict', requestId)

    invalidateFleetCache(id)

    await emitAuditEvent({
      actorId: principal.id,
      actorName: principal.displayName,
      teamId: existing.team_id,
      action: 'runtimes.delete',
      resourceType: 'runtime',
      resourceId: id,
      result: 'allow',
      requestId
    })

    return cpNoContent()
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}
