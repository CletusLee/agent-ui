import { handleTriggerReconcile } from '@/lib/server/controlPlane/configHandlers'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function POST(request: Request) {
  return handleTriggerReconcile(request, { scopeType: 'platform' })
}
