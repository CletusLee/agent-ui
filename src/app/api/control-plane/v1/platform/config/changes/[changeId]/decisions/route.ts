import { handleRecordConfigDecision } from '@/lib/server/controlPlane/configHandlers'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

type RouteContext = { params: Promise<{ changeId: string }> }

export async function POST(request: Request, context: RouteContext) {
  const { changeId } = await context.params
  return handleRecordConfigDecision(request, { scopeType: 'platform' }, changeId)
}
