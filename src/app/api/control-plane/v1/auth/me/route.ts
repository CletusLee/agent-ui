import {
  getConfigManagementMode,
  getTenantRbacMode,
  isMultiTenantEnabled
} from '@/lib/server/controlPlane/config'
import {
  cpError,
  cpJson,
  guardManagedRoute,
  handleControlPlaneError,
  newRequestId
} from '@/lib/server/controlPlane/http'
import { getAuthProvider, getAuthzProvider } from '@/lib/server/controlPlane/providers'
import { loadUserTenants } from '@/lib/server/controlPlane/tenants'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(request: Request) {
  const requestId = newRequestId()
  const modeErr = guardManagedRoute(requestId)
  if (modeErr) return modeErr

  try {
    const auth = getAuthProvider()
    const authz = getAuthzProvider()
    const principal = await auth.authenticate(request)
    if (!principal) {
      // MGD-04a: Do not leak accounts, teams, services, or internal errors before auth.
      return cpError(401, 'unauthenticated', requestId, {
        source: 'platform',
        loginConfig: auth.getLoginConfig()
      })
    }

    const summary = await authz.getUserSummary(principal)
    const multiTenantEnabled = isMultiTenantEnabled()
    const configMode = getConfigManagementMode()
    const tenantRbacMode = getTenantRbacMode()
    const tenants = multiTenantEnabled ? await loadUserTenants(principal.id) : []
    return cpJson({
      user: {
        id: principal.id,
        username: principal.username,
        displayName: principal.displayName,
        teamIds: principal.teamIds,
        tenantIds: principal.tenantIds ?? []
      },
      expiresAt: principal.expiresAt,
      isPlatformAdmin: summary.isPlatformAdmin,
      managedTeamIds: summary.managedTeamIds,
      allowedNav: summary.allowedNav,
      authProvider: auth.kind,
      authzProvider: authz.kind,
      localAuthManaged: auth.isLocalManaged(),
      localAuthzManaged: authz.isLocalManaged(),
      multiTenantEnabled,
      configMode,
      tenantRbacMode,
      tenants
    })
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}
