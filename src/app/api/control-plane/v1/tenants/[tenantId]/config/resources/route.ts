import { handleGetConfigResources } from '@/lib/server/controlPlane/configHandlers'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

type RouteContext = { params: Promise<{ tenantId: string }> }

export async function GET(request: Request, context: RouteContext) {
  const { tenantId } = await context.params
  return handleGetConfigResources(request, { scopeType: 'tenant', pathTenantId: tenantId })
}
