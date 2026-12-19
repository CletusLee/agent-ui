import {
  handleListConfigChanges,
  handleSubmitConfigChange
} from '@/lib/server/controlPlane/configHandlers'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(request: Request) {
  return handleListConfigChanges(request, { scopeType: 'platform' })
}

export async function POST(request: Request) {
  return handleSubmitConfigChange(request, { scopeType: 'platform' })
}
