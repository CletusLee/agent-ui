import { handleWithdrawConfigChange } from '@/lib/server/controlPlane/configHandlers'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

type RouteContext = { params: Promise<{ tenantId: string; changeId: string }> }

export async function POST(request: Request, context: RouteContext) {
  const { tenantId, changeId } = await context.params
  return handleWithdrawConfigChange(request, { scopeType: 'tenant', pathTenantId: tenantId }, changeId)
}
