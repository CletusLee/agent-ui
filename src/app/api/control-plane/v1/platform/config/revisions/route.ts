import { handleListConfigRevisions } from '@/lib/server/controlPlane/configHandlers'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(request: Request) {
  return handleListConfigRevisions(request, { scopeType: 'platform' })
}
