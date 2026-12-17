import { enforceManagedLegacyRoute } from '@/lib/server/controlPlane/http'
import {
  checkProviderServerAuth,
  errorJsonResponse,
  fetchGitManifestFile,
  ProviderRouteError
} from '@/lib/server/thirdPartyAdapters'
import {
  ManifestValidationError,
  parseMetadataManifestText
} from '@/providers/manifestSchema'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(request: Request) {
  const blocked = await enforceManagedLegacyRoute(request, 'provider.read')
  if (blocked) return blocked
  try {
    checkProviderServerAuth(request)
    const incomingUrl = new URL(request.url)
    const source = incomingUrl.searchParams.get('source')?.trim()
    const target = incomingUrl.searchParams.get('target')?.trim() || ''
    const path = incomingUrl.searchParams.get('path')?.trim() || ''
    const ref = incomingUrl.searchParams.get('ref')?.trim() || 'main'

    if (source !== 'github' && source !== 'gitlab') {
      throw new ProviderRouteError(
        400,
        'invalid_source',
        'Manifest provider server route supports github or gitlab only.'
      )
    }

    const rawText = await fetchGitManifestFile(
      source,
      { target, path, ref },
      request.signal
    )
    try {
      const manifest = parseMetadataManifestText(rawText)
      return Response.json(manifest, {
        headers: { 'Cache-Control': 'no-store' }
      })
    } catch (error) {
      if (error instanceof ManifestValidationError) {
        throw new ProviderRouteError(422, 'invalid_manifest', error.message)
      }
      throw error
    }
  } catch (error) {
    return errorJsonResponse(error)
  }
}
