import {
  checkFleetRefreshThrottle,
  getFleetSummary,
  recordFleetRefresh
} from '@/lib/server/controlPlane/fleet'
import {
  cpError,
  cpJson,
  handleControlPlaneError,
  newRequestId,
  requireAuthenticated
} from '@/lib/server/controlPlane/http'
import { requireTenantScope } from '@/lib/server/controlPlane/tenants'
import type { RuntimeEnvironment } from '@/lib/server/controlPlane/types'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const MAX_RUNTIME_IDS = 50

export async function POST(request: Request) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId, { requireCsrf: true })
  if (!authResult.ok) return authResult.response

  try {
    const { principal, authz } = authResult
    const tenantScope = await requireTenantScope(request, principal, requestId)
    if (!tenantScope.ok) return tenantScope.response

    const body = (await request.json().catch(() => null)) as {
      environment?: unknown
      teamId?: unknown
      runtimeIds?: unknown
    } | null

    const envRaw = typeof body?.environment === 'string' ? body.environment.trim().toUpperCase() : null
    const environment =
      envRaw && ['DEV', 'UAT', 'PROD'].includes(envRaw) ? (envRaw as RuntimeEnvironment) : null
    const teamId = typeof body?.teamId === 'string' && body.teamId.trim() ? body.teamId.trim() : null

    let runtimeIds: string[] | null = null
    if (body?.runtimeIds !== undefined && body?.runtimeIds !== null) {
      if (!Array.isArray(body.runtimeIds)) {
        return cpError(400, 'invalid_runtime_ids', requestId)
      }
      const parsed = Array.from(
        new Set(
          body.runtimeIds
            .filter((v): v is string => typeof v === 'string')
            .map((v) => v.trim())
            .filter(Boolean)
        )
      )
      if (parsed.length > MAX_RUNTIME_IDS) {
        return cpError(400, 'too_many_runtime_ids', requestId, { maxRuntimeIds: MAX_RUNTIME_IDS })
      }
      runtimeIds = parsed
    }

    const throttle = checkFleetRefreshThrottle(principal.id)
    if (!throttle.allowed) {
      return cpError(
        429,
        'rate_limited',
        requestId,
        { retryAfterSec: throttle.retryAfterSec },
        { 'Retry-After': String(throttle.retryAfterSec) }
      )
    }

    recordFleetRefresh(principal.id)

    const summary = await getFleetSummary({
      principal,
      authz,
      tenantId: tenantScope.tenantId,
      environment,
      teamId,
      runtimeIds,
      forceRefresh: true
    })

    return cpJson(summary)
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}
