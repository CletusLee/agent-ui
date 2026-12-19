import {
  handleListConfigChanges,
  handleSubmitConfigChange
} from '@/lib/server/controlPlane/configHandlers'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

type RouteContext = { params: Promise<{ tenantId: string }> }

export async function GET(request: Request, context: RouteContext) {
  const { tenantId } = await context.params
  return handleListConfigChanges(request, { scopeType: 'tenant', pathTenantId: tenantId })
}

export async function POST(request: Request, context: RouteContext) {
  const { tenantId } = await context.params
  return handleSubmitConfigChange(request, { scopeType: 'tenant', pathTenantId: tenantId })
}
