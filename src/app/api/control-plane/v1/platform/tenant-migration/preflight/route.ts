import { cpDb } from '@/lib/server/controlPlane/db'
import { cpError, cpJson, handleControlPlaneError, newRequestId, requireAuthenticated } from '@/lib/server/controlPlane/http'
import { runTenantMigrationPreflightFromDb } from '@/lib/server/controlPlane/tenantMigrationInventory'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * Read-only, secret-free migration preflight inventory for Platform Admins.
 * Never mutates bindings, credentials, or active authorization state.
 */
export async function GET(request: Request) {
  const requestId = newRequestId()
  const auth = await requireAuthenticated(request, requestId)
  if (!auth.ok) return auth.response
  try {
    const summary = await auth.authz.getUserSummary(auth.principal)
    if (!summary.isPlatformAdmin) {
      return cpError(403, 'forbidden_platform_admin_required', requestId)
    }
    const report = await runTenantMigrationPreflightFromDb(cpDb, `preflight-${requestId}`)
    return cpJson(report)
  } catch (error) {
    return handleControlPlaneError(error, requestId)
  }
}
