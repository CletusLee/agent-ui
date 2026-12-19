import { getFleetSummary } from '@/lib/server/controlPlane/fleet'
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
    const environment =
      envRaw && ['DEV', 'UAT', 'PROD'].includes(envRaw) ? (envRaw as RuntimeEnvironment) : null
    const teamId = url.searchParams.get('teamId')?.trim() || null

    const runtimeIdsRaw = url.searchParams.get('runtimeIds')?.trim() || ''
    let runtimeIds: string[] | null = null
    if (runtimeIdsRaw) {
      const parsed = Array.from(
        new Set(
          runtimeIdsRaw
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        )
      )
      if (parsed.length > MAX_RUNTIME_IDS) {
        return cpError(400, 'too_many_runtime_ids', requestId, { maxRuntimeIds: MAX_RUNTIME_IDS })
      }
      runtimeIds = parsed
    }

    const summary = await getFleetSummary({
      principal,
      authz,
      tenantId: tenantScope.tenantId,
      environment,
      teamId,
      runtimeIds
    })

    return cpJson(summary)
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}
