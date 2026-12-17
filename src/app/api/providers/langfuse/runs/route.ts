import { enforceManagedLegacyRoute } from '@/lib/server/controlPlane/http'
import {
  assertAllowedTarget,
  checkProviderServerAuth,
  errorJsonResponse,
  fetchUpstreamJson,
  ProviderRouteError,
  safeHttpsOrLoopbackUrl
} from '@/lib/server/thirdPartyAdapters'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const METADATA_KEYS = new Set([
  'poc',
  'target',
  'dimension',
  'split',
  'variant',
  'agent_id',
  'definition_revision',
  'runtime_versions',
  'langfuse_server_version',
  'langfuse_image_ids',
  'runtime_code_revision',
  'case_file_revision',
  'scenario_revisions',
  'model',
  'model_parameters',
  'cost_source',
  'case_count'
])

function filterMetadata(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const record = value as Record<string, unknown>
  const result: Record<string, unknown> = {}
  for (const key of METADATA_KEYS) {
    if (key in record) result[key] = record[key]
  }
  return result
}

export async function GET(request: Request) {
  const blocked = await enforceManagedLegacyRoute(request, 'provider.read')
  if (blocked) return blocked
  try {
    checkProviderServerAuth(request)

    const pk = process.env.LANGFUSE_PUBLIC_KEY?.trim()
    const sk = process.env.LANGFUSE_SECRET_KEY?.trim()
    const baseRaw = (
      process.env.LANGFUSE_BASE_URL ||
      process.env.LANGFUSE_HOST ||
      ''
    ).trim()
    if (!pk || !sk || !baseRaw) {
      throw new ProviderRouteError(
        503,
        'not_configured',
        'Langfuse provider is not configured on the UI server.'
      )
    }
    const baseUrl = safeHttpsOrLoopbackUrl(baseRaw, 'Langfuse')
    const incomingUrl = new URL(request.url)
    const project = incomingUrl.searchParams.get('project')?.trim() || ''
    if (project) {
      assertAllowedTarget(
        project,
        process.env.LANGFUSE_ALLOWED_PROJECTS || process.env.LANGFUSE_PROJECT_ID,
        'Langfuse project'
      )
    }

    const auth = `Basic ${Buffer.from(`${pk}:${sk}`).toString('base64')}`
    const headers = { Authorization: auth, Accept: 'application/json' }
    const pocFilter = process.env.LANGFUSE_POC_FILTER?.trim()

    const datasetsPage = await fetchUpstreamJson<{
      data?: Array<{ id?: string; name?: string }>
      meta?: { totalItems?: number; totalPages?: number }
    }>(
      `${baseUrl.origin}/api/public/datasets?page=1&limit=100`,
      { method: 'GET', headers, signal: request.signal },
      'Langfuse'
    )

    const datasets = Array.isArray(datasetsPage?.data) ? datasetsPage.data : []
    let truncated = (datasetsPage?.meta?.totalPages ?? 1) > 1
    const runs: Array<Record<string, unknown>> = []

    for (const dataset of datasets) {
      if (!dataset?.name) continue
      const runsPage = await fetchUpstreamJson<{
        data?: Array<Record<string, unknown>>
        meta?: { totalPages?: number }
      }>(
        `${baseUrl.origin}/api/public/datasets/${encodeURIComponent(dataset.name)}/runs?page=1&limit=100`,
        { method: 'GET', headers, signal: request.signal },
        'Langfuse'
      )
      if ((runsPage?.meta?.totalPages ?? 1) > 1) truncated = true
      for (const run of runsPage?.data ?? []) {
        const metadata = filterMetadata(run.metadata)
        if (pocFilter && metadata.poc !== pocFilter) continue
        runs.push({
          id: run.id,
          name: run.name,
          description: run.description ?? null,
          dataset_id: run.datasetId ?? dataset.id ?? '',
          dataset_name: run.datasetName ?? dataset.name,
          created_at: run.createdAt ?? '',
          updated_at: run.updatedAt ?? null,
          metadata
        })
      }
    }

    runs.sort((a, b) =>
      String(b.created_at || '').localeCompare(String(a.created_at || ''))
    )
    const returnedCount = Math.min(runs.length, 500)
    if (runs.length > 500) truncated = true

    return Response.json(
      {
        data: runs.slice(0, 500),
        meta: {
          dataset_count: datasetsPage?.meta?.totalItems ?? datasets.length,
          returned_count: returnedCount,
          truncated
        }
      },
      { headers: { 'Cache-Control': 'no-store' } }
    )
  } catch (error) {
    return errorJsonResponse(error)
  }
}
