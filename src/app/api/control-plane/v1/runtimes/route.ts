import { randomUUID } from 'node:crypto'
import { emitAuditEvent } from '@/lib/server/controlPlane/audit'
import { cpDb } from '@/lib/server/controlPlane/db'
import { invalidateFleetCache } from '@/lib/server/controlPlane/fleet'
import {
  cpError,
  cpJson,
  handleControlPlaneError,
  newRequestId,
  requireAuthenticated
} from '@/lib/server/controlPlane/http'
import { resolveRuntimePermissionsBatch } from '@/lib/server/controlPlane/providers'
import {
  findApprovedCredential,
  findApprovedEndpoint,
  type RuntimeRow
} from '@/lib/server/controlPlane/runtimes'
import { guardLegacyConfigWrite, requireTenantScope } from '@/lib/server/controlPlane/tenants'
import type { RuntimeEnvironment } from '@/lib/server/controlPlane/types'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

type RuntimeSortMode = 'fault_first' | 'environment' | 'name' | 'checked_at'

const ENV_RANK: Record<RuntimeEnvironment, number> = {
  PROD: 0,
  UAT: 1,
  DEV: 2
}

const VALID_SORT_MODES = new Set<string>(['fault_first', 'environment', 'name', 'checked_at'])
const VALID_HEALTH_FILTERS = new Set<string>([
  'available',
  'needs_check',
  'offline',
  'error',
  'unauthorized',
  'missing_credential',
  'unchecked',
  'disabled'
])

function parsePositiveInt(raw: string | null, fallback: number, min: number, max: number): number {
  if (!raw || raw.trim() === '') return fallback
  const n = Number(raw)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.floor(n)))
}

function getFaultFirstTier(item: { enabled: boolean; health: string }): number {
  if (!item.enabled || item.health === 'disabled') return 3
  if (
    item.health === 'offline' ||
    item.health === 'error' ||
    item.health === 'unauthorized' ||
    item.health === 'missing_credential'
  ) {
    return 0
  }
  if (item.health === 'available') return 2
  // unchecked (or any other non-available enabled status)
  return 1
}

export async function GET(request: Request) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId)
  if (!authResult.ok) return authResult.response

  try {
    const { principal, authz } = authResult
    const tenantScope = await requireTenantScope(request, principal, requestId)
    if (!tenantScope.ok) return tenantScope.response

    const url = new URL(request.url)

    const envRaw = url.searchParams.get('environment')?.trim().toUpperCase() || null
    const envFilter = envRaw && ['DEV', 'UAT', 'PROD'].includes(envRaw) ? (envRaw as RuntimeEnvironment) : null
    const teamIdFilter = url.searchParams.get('teamId')?.trim() || null
    const healthRaw = url.searchParams.get('health')?.trim().toLowerCase() || null
    const healthFilter = healthRaw && VALID_HEALTH_FILTERS.has(healthRaw) ? healthRaw : null
    const search = (url.searchParams.get('q') || '').trim().toLowerCase()

    const sortRaw = url.searchParams.get('sort')?.trim().toLowerCase() || 'fault_first'
    const sort: RuntimeSortMode = VALID_SORT_MODES.has(sortRaw)
      ? (sortRaw as RuntimeSortMode)
      : 'fault_first'

    const hasPage = url.searchParams.has('page')
    const hasPageSize = url.searchParams.has('pageSize')
    const page = parsePositiveInt(url.searchParams.get('page'), 1, 1, 100000)
    // Preserve backward compatibility for non-paginated callers (e.g. switcher projection) when neither param is passed,
    // while defaulting to 25 when paginating explicitly.
    const defaultPageSize = !hasPage && !hasPageSize ? 100 : 25
    const pageSize = parsePositiveInt(url.searchParams.get('pageSize'), defaultPageSize, 1, 100)

    const rowsRes = tenantScope.tenantId
      ? await cpDb.query<RuntimeRow & { team_name: string }>(
          `SELECT r.*, t.name AS team_name
           FROM cp_runtimes r
           JOIN cp_teams t ON t.id = r.team_id
           WHERE r.tenant_id = $1
           ORDER BY r.environment ASC, r.name ASC`,
          [tenantScope.tenantId]
        )
      : await cpDb.query<RuntimeRow & { team_name: string }>(
          `SELECT r.*, t.name AS team_name
           FROM cp_runtimes r
           JOIN cp_teams t ON t.id = r.team_id
           ORDER BY r.environment ASC, r.name ASC`
        )

    // FLT-01: Batch-resolve permissions in a single query / controlled batch (zero N+1).
    const permsMap = await resolveRuntimePermissionsBatch(
      authz,
      principal,
      rowsRes.rows.map((row) => ({
        id: row.id,
        teamId: row.team_id,
        environment: row.environment
      }))
    )

    // MGD-06 / MGD-08a / FLT-01: Authorize FIRST, then filter, then compute summary, then sort & slice page.
    const authorizedItems = []
    for (const row of rowsRes.rows) {
      const perms = permsMap.get(row.id)
      if (!perms || (!perms.effectiveRoles.length && !perms.conflict)) continue

      const effectiveHealth = row.enabled ? row.health_status : 'disabled'

      if (envFilter && row.environment !== envFilter) continue
      if (teamIdFilter && row.team_id !== teamIdFilter) continue
      if (healthFilter) {
        if (healthFilter === 'disabled') {
          if (row.enabled) continue
        } else if (healthFilter === 'needs_check') {
          if (!row.enabled || effectiveHealth === 'available') continue
        } else if (healthFilter === 'available') {
          if (!row.enabled || effectiveHealth !== 'available') continue
        } else {
          if (!row.enabled || effectiveHealth !== healthFilter) continue
        }
      }
      if (search && !row.name.toLowerCase().includes(search) && !row.team_name.toLowerCase().includes(search)) {
        continue
      }

      authorizedItems.push({
        ...(row.id === process.env.GW_PROVIDER_RUNTIME_ID?.trim().toLowerCase()
          ? { gateway: await (await import('@/lib/server/controlPlane/gateway')).gatewaySummary(row.id, row.revision) }
          : {}),
        id: row.id,
        name: row.name,
        environment: row.environment,
        teamId: row.team_id,
        teamName: row.team_name,
        tenantId: row.tenant_id ?? null,
        endpointId: row.endpoint_id,
        credentialMode: row.credential_mode,
        credentialId: row.credential_id,
        teamCredentials: row.team_credentials ?? {},
        enabled: row.enabled,
        health: effectiveHealth,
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

    // MGD-08a exact invariant: visible = available + needsCheck + disabled (computed over ALL matching authorized runtimes)
    const visible = authorizedItems.length
    const disabled = authorizedItems.filter((x) => !x.enabled).length
    const available = authorizedItems.filter((x) => x.enabled && x.health === 'available').length
    const needsCheck = authorizedItems.filter((x) => x.enabled && x.health !== 'available').length

    // Sort matching authorized runtimes before slicing page
    authorizedItems.sort((a, b) => {
      if (sort === 'fault_first') {
        const tierDiff = getFaultFirstTier(a) - getFaultFirstTier(b)
        if (tierDiff !== 0) return tierDiff
        const envDiff = (ENV_RANK[a.environment] ?? 9) - (ENV_RANK[b.environment] ?? 9)
        if (envDiff !== 0) return envDiff
        return a.name.localeCompare(b.name)
      }
      if (sort === 'environment') {
        const envDiff = (ENV_RANK[a.environment] ?? 9) - (ENV_RANK[b.environment] ?? 9)
        if (envDiff !== 0) return envDiff
        return a.name.localeCompare(b.name)
      }
      if (sort === 'name') {
        return a.name.localeCompare(b.name)
      }
      // checked_at: most recent first, null last
      const aTs = a.checkedAt ? Date.parse(a.checkedAt) : -1
      const bTs = b.checkedAt ? Date.parse(b.checkedAt) : -1
      const aVal = Number.isFinite(aTs) ? aTs : -1
      const bVal = Number.isFinite(bTs) ? bTs : -1
      if (aVal !== bVal) return bVal - aVal
      return a.name.localeCompare(b.name)
    })

    const totalItems = authorizedItems.length
    const totalPages = Math.max(1, Math.ceil(totalItems / pageSize))
    const startIndex = (page - 1) * pageSize
    const items = authorizedItems.slice(startIndex, startIndex + pageSize)

    return cpJson({
      summary: { visible, available, needsCheck, disabled },
      pagination: { page, pageSize, totalItems, totalPages },
      items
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

    invalidateFleetCache(id)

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
