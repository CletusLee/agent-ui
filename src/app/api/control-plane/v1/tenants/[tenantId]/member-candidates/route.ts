import { cpDb } from '@/lib/server/controlPlane/db'
import { cpError, cpJson, handleControlPlaneError, newRequestId, requireAuthenticated } from '@/lib/server/controlPlane/http'
import { authorizeTenantMembers } from '@/lib/server/controlPlane/tenantMemberAccess'
import { readTenantMemberCandidates } from '@/lib/server/controlPlane/tenantRoleStore'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
type RouteContext = { params: Promise<{ tenantId: string }> }

export async function GET(request: Request, context: RouteContext) {
  const requestId = newRequestId()
  const auth = await requireAuthenticated(request, requestId)
  if (!auth.ok) return auth.response
  try {
    const { tenantId } = await context.params
    const denied = await authorizeTenantMembers(request, requestId, tenantId, auth.principal, auth.authz)
    if (denied) return denied
    const url = new URL(request.url)
    const cursor = url.searchParams.get('cursor')
    const rawLimit = url.searchParams.get('limit') ?? '50'
    const query = (url.searchParams.get('q') ?? '').trim()
    if (query.length > 100 || !/^[0-9]+$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 100 ||
        (cursor !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cursor))) {
      return cpError(400, 'invalid_pagination', requestId)
    }
    const summary = await auth.authz.getUserSummary(auth.principal)
    return cpJson(await readTenantMemberCandidates(cpDb, {
      tenantId, actorId: auth.principal.id, query, cursor,
      limit: Number(rawLimit), platformAdmin: summary.isPlatformAdmin
    }))
  } catch (error) {
    return handleControlPlaneError(error, requestId)
  }
}
