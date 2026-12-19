import {
  cpJson,
  handleControlPlaneError,
  newRequestId,
  requireAuthenticated
} from '@/lib/server/controlPlane/http'
import { loadUserTenants } from '@/lib/server/controlPlane/tenants'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(request: Request) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId)
  if (!authResult.ok) return authResult.response

  try {
    const tenants = await loadUserTenants(authResult.principal.id)
    return cpJson({
      items: tenants.map((t) => ({
        id: t.id,
        orgUnitId: t.orgUnitId,
        name: t.name,
        environments: t.environments
      }))
    })
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}
