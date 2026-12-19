import { handleCreateSuspension } from '@/lib/server/controlPlane/configHandlers'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

type RouteContext = { params: Promise<{ tenantId: string }> }

export async function POST(request: Request, context: RouteContext) {
  const { tenantId } = await context.params
  return handleCreateSuspension(request, tenantId)
}
