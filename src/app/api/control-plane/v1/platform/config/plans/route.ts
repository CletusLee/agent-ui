import { handleCreateConfigPlan } from '@/lib/server/controlPlane/configHandlers'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function POST(request: Request) {
  return handleCreateConfigPlan(request, { scopeType: 'platform' })
}
