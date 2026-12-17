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
import {
  findApprovedCredential,
  findApprovedEndpoint,
  type RuntimeRow
} from '@/lib/server/controlPlane/runtimes'
import type { RuntimeEnvironment } from '@/lib/server/controlPlane/types'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(request: Request) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId)
  if (!authResult.ok) return authResult.response

  try {
    const { principal, authz } = authResult
    const url = new URL(request.url)
    const envFilter = url.searchParams.get('environment')?.toUpperCase() || null
    const search = (url.searchParams.get('q') || '').trim().toLowerCase()

    const rowsRes = await cpDb.query<RuntimeRow & { team_name: string }>(
      `SELECT r.*, t.name AS team_name
       FROM cp_runtimes r
       JOIN cp_teams t ON t.id = r.team_id
       ORDER BY r.environment ASC, r.name ASC`
    )

    // MGD-06 / MGD-08a: Authorize FIRST, then filter and compute summary counts.
    const authorizedItems = []
    for (const row of rowsRes.rows) {
      const perms = await authz.getRuntimePermissions(principal, {
        id: row.id,
        teamId: row.team_id,
        environment: row.environment
      })
      if (!perms.effectiveRoles.length && !perms.conflict) continue
      if (envFilter && row.environment !== envFilter) continue
      if (search && !row.name.toLowerCase().includes(search) && !row.team_name.toLowerCase().includes(search)) {
        continue
      }

      authorizedItems.push({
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
    }

    // MGD-08a exact invariant: visible = available + needsCheck + disabled
    const visible = authorizedItems.length
    const disabled = authorizedItems.filter((x) => !x.enabled).length
    const available = authorizedItems.filter((x) => x.enabled && x.health === 'available').length
    const needsCheck = authorizedItems.filter((x) => x.enabled && x.health !== 'available').length

    return cpJson({
      summary: { visible, available, needsCheck, disabled },
      items: authorizedItems
    })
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
    const decision = await authz.authorize(principal, 'runtimes.manage', { type: 'runtime' })
    if (!decision.allow) {
      await emitAuditEvent({
        actorId: principal.id,
        actorName: principal.displayName,
        action: 'runtimes.create',
        resourceType: 'runtime',
        result: 'deny',
        requestId
      })
      return cpError(403, 'forbidden', requestId)
    }

    const body = (await request.json().catch(() => null)) as {
      name?: unknown
      environment?: unknown
      teamId?: unknown
      endpointId?: unknown
      credentialMode?: unknown
      credentialId?: unknown
      teamCredentials?: unknown
      enabled?: unknown
    } | null

    const name = typeof body?.name === 'string' ? body.name.trim() : ''
    const environment = body?.environment as RuntimeEnvironment
    const teamId = typeof body?.teamId === 'string' ? body.teamId.trim() : ''
    const endpointId = typeof body?.endpointId === 'string' ? body.endpointId.trim() : ''
    const credentialMode =
      body?.credentialMode === 'per_team' ? 'per_team' : 'service_account'
    const credentialId =
      typeof body?.credentialId === 'string' && body.credentialId.trim()
        ? body.credentialId.trim()
        : null
    const teamCredentials: Record<string, string> =
      body?.teamCredentials && typeof body.teamCredentials === 'object' && !Array.isArray(body.teamCredentials)
        ? Object.fromEntries(
            Object.entries(body.teamCredentials as Record<string, unknown>).filter(
              ([k, v]) => typeof k === 'string' && typeof v === 'string' && v.trim().length > 0
            )
          ) as Record<string, string>
        : {}
    const enabled = body?.enabled !== false

    if (!name || name.length > 80) return cpError(400, 'invalid_name', requestId)
    if (!['DEV', 'UAT', 'PROD'].includes(environment)) return cpError(400, 'invalid_environment', requestId)
    if (!teamId) return cpError(400, 'invalid_team', requestId)

    const ep = findApprovedEndpoint(endpointId, environment, teamId)
    if (!ep) return cpError(400, 'invalid_endpoint_option', requestId)

    if (credentialMode === 'service_account' && credentialId) {
      if (!findApprovedCredential(credentialId, environment, teamId)) {
        return cpError(400, 'invalid_credential_option', requestId)
      }
    } else if (credentialMode === 'per_team') {
      for (const [tid, cid] of Object.entries(teamCredentials)) {
        if (!findApprovedCredential(cid, environment, tid)) {
          return cpError(400, 'invalid_credential_option', requestId)
        }
      }
    }

    const id = randomUUID()
    await cpDb.query(
      `INSERT INTO cp_runtimes
         (id, name, environment, team_id, endpoint_id, credential_mode, credential_id, team_credentials, enabled, health_status, last_checked_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, 'unchecked', NULL)`,
      [
        id,
        name,
        environment,
        teamId,
        endpointId,
        credentialMode,
        credentialMode === 'service_account' ? credentialId : null,
        JSON.stringify(credentialMode === 'per_team' ? teamCredentials : {}),
        enabled
      ]
    )

    await emitAuditEvent({
      actorId: principal.id,
      actorName: principal.displayName,
      teamId,
      action: 'runtimes.create',
      resourceType: 'runtime',
      resourceId: id,
      result: 'allow',
      requestId,
      metadata: { environment, credentialMode }
    })

    return cpJson(
      {
        id,
        name,
        environment,
        teamId,
        endpointId,
        credentialMode,
        credentialId: credentialMode === 'service_account' ? credentialId : null,
        teamCredentials: credentialMode === 'per_team' ? teamCredentials : {},
        enabled,
        health: enabled ? 'unchecked' : 'disabled',
        checkedAt: null,
        revision: 1
      },
      201
    )
  } catch (err) {
    if (err && typeof err === 'object' && (err as { code?: string }).code === '23505') {
      return cpError(409, 'runtime_name_exists', requestId)
    }
    return handleControlPlaneError(err, requestId)
  }
}
