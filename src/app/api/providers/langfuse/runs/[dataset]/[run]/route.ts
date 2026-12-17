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

type RouteContext = {
  params: Promise<{ dataset: string; run: string }>
}

function parseJsonValue(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

function validSegment(value: string): boolean {
  return Boolean(value && value !== '.' && value !== '..' && !value.includes('/'))
}

export async function GET(request: Request, context: RouteContext) {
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

    const { dataset, run: runName } = await context.params
    if (!validSegment(dataset) || !validSegment(runName)) {
      throw new ProviderRouteError(400, 'invalid_params', 'Invalid dataset or run identifier.')
    }

    const baseUrl = safeHttpsOrLoopbackUrl(baseRaw, 'Langfuse')
    const publicBase = (
      process.env.LANGFUSE_PUBLIC_URL?.trim() || baseUrl.origin
    ).replace(/\/+$/, '')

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

    const runDetail = await fetchUpstreamJson<Record<string, unknown>>(
      `${baseUrl.origin}/api/public/datasets/${encodeURIComponent(dataset)}/runs/${encodeURIComponent(runName)}`,
      { method: 'GET', headers, signal: request.signal },
      'Langfuse'
    )

    const runItems = Array.isArray(runDetail.datasetRunItems)
      ? (runDetail.datasetRunItems as Array<Record<string, unknown>>)
      : (
          await fetchUpstreamJson<{ data?: Array<Record<string, unknown>> }>(
            `${baseUrl.origin}/api/public/dataset-run-items?datasetId=${encodeURIComponent(String(runDetail.datasetId || ''))}&runName=${encodeURIComponent(runName)}&page=1&limit=100`,
            { method: 'GET', headers, signal: request.signal },
            'Langfuse'
          )
        )?.data ?? []

    const metadata =
      runDetail.metadata && typeof runDetail.metadata === 'object'
        ? (runDetail.metadata as Record<string, unknown>)
        : {}
    const targetType =
      metadata.target === 'agent' || metadata.target === 'workflow'
        ? metadata.target
        : null

    const items = await Promise.all(
      runItems.slice(0, 100).map(async (runItem) => {
        const datasetItemId = String(runItem.datasetItemId ?? '')
        const traceId =
          typeof runItem.traceId === 'string' ? runItem.traceId : null
        const observationId =
          typeof runItem.observationId === 'string' ? runItem.observationId : null

        const datasetItem = datasetItemId
          ? await fetchUpstreamJson<Record<string, unknown>>(
              `${baseUrl.origin}/api/public/dataset-items/${encodeURIComponent(datasetItemId)}`,
              { method: 'GET', headers, signal: request.signal },
              'Langfuse'
            ).catch(() => null)
          : null

        const trace = traceId
          ? await fetchUpstreamJson<Record<string, unknown>>(
              `${baseUrl.origin}/api/public/traces/${encodeURIComponent(traceId)}`,
              { method: 'GET', headers, signal: request.signal },
              'Langfuse'
            ).catch(() => null)
          : null

        const observations = Array.isArray(trace?.observations)
          ? (trace.observations as Array<Record<string, unknown>>)
          : []
        const scores = Array.isArray(trace?.scores)
          ? (trace.scores as Array<Record<string, unknown>>)
          : []

        const observation =
          observations.find((obs) => obs.id === observationId) ??
          observations.find((obs) => obs.parentObservationId == null) ??
          null
        const output = observation
          ? parseJsonValue(observation.output)
          : trace
            ? parseJsonValue(trace.output)
            : null
        const outputRecord =
          output && typeof output === 'object' && !Array.isArray(output)
            ? (output as Record<string, unknown>)
            : {}

        return {
          dataset_item_id: datasetItemId,
          metadata:
            datasetItem?.metadata && typeof datasetItem.metadata === 'object'
              ? datasetItem.metadata
              : {},
          input: datasetItem?.input ?? null,
          expected_output: datasetItem?.expectedOutput ?? null,
          actual_output: output,
          scores: scores
            .filter(
              (score) =>
                (!score.observationId || score.observationId === observationId) &&
                (!score.datasetRunId || score.datasetRunId === runDetail.id)
            )
            .map((score) => ({
              id: String(score.id ?? ''),
              name: String(score.name ?? ''),
              value: score.value ?? '',
              data_type: typeof score.dataType === 'string' ? score.dataType : undefined,
              comment: typeof score.comment === 'string' ? score.comment : null,
              source: typeof score.source === 'string' ? score.source : undefined,
              created_at:
                typeof score.createdAt === 'string' ? score.createdAt : undefined
            })),
          trace_id: traceId,
          trace_url: traceId
            ? `${publicBase}/trace/${encodeURIComponent(traceId)}`
            : null,
          agno_run_id:
            (outputRecord.agno_run_id as string | undefined) ||
            (outputRecord.run_id as string | undefined) ||
            null,
          session_id: (outputRecord.session_id as string | undefined) || null,
          component_type: targetType,
          component_id:
            (outputRecord.agent_id as string | undefined) ||
            (outputRecord.workflow_id as string | undefined) ||
            (typeof metadata.agent_id === 'string' ? metadata.agent_id : null),
          status: (outputRecord.status as string | undefined) || null
        }
      })
    )

    return Response.json(
      {
        id: runDetail.id,
        name: runDetail.name,
        dataset_id: runDetail.datasetId ?? '',
        dataset_name: runDetail.datasetName ?? dataset,
        created_at: runDetail.createdAt ?? '',
        metadata,
        items,
        meta: {
          returned_count: items.length,
          truncated: runItems.length > 100
        }
      },
      { headers: { 'Cache-Control': 'no-store' } }
    )
  } catch (error) {
    return errorJsonResponse(error)
  }
}
