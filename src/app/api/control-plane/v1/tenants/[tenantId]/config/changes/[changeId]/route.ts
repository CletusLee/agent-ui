import { handleGetConfigChangeById } from '@/lib/server/controlPlane/configHandlers'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

type RouteContext = { params: Promise<{ tenantId: string; changeId: string }> }

export async function GET(request: Request, context: RouteContext) {
  const { tenantId, changeId } = await context.params
  return handleGetConfigChangeById(request, { scopeType: 'tenant', pathTenantId: tenantId }, changeId)
}
