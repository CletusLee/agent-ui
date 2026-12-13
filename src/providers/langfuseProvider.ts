import type {
  FactoryExperimentRunDetail,
  FactoryExperimentRunsPage
} from '@/types/os'
import { classifyReadError, makeProviderResult } from './scope'
import { useProviderStore } from './store'
import type {
  MetadataProvider,
  ProviderCapabilityDeclaration,
  ProviderOperation,
  ProviderOperationData,
  ProviderOperationInput,
  ProviderResult,
  ProviderScope
} from './types'

const LANGFUSE_CAPABILITIES: ProviderCapabilityDeclaration[] = [
  {
    operation: 'experiments',
    sourceKind: 'provider',
    supported: true,
    requiresConfiguration: true,
    description:
      'Reads dataset experiment runs from the server-side Langfuse integration (/api/providers/langfuse/runs).'
  },
  {
    operation: 'experimentDetail',
    sourceKind: 'provider',
    supported: true,
    requiresConfiguration: true,
    description:
      'Reads paired dataset items, outputs, scores, and trace links from /api/providers/langfuse/runs/{dataset}/{run}.'
  }
]

function validRows(items: unknown): items is { id: string }[] {
  return (
    Array.isArray(items) &&
    items.every((item) => typeof item?.id === 'string' && item.id.trim())
  )
}

export class LangfuseProvider implements MetadataProvider {
  readonly id = 'langfuse-provider'
  readonly kind = 'provider' as const
  readonly label = 'Langfuse Provider (Server)'

  getCapabilities(): ProviderCapabilityDeclaration[] {
    return LANGFUSE_CAPABILITIES
  }

  async read<K extends ProviderOperation>(
    operation: K,
    scope: ProviderScope,
    input: ProviderOperationInput[K],
    signal?: AbortSignal
  ): Promise<ProviderResult<ProviderOperationData[K]>> {
    if (operation !== 'experiments' && operation !== 'experimentDetail') {
      return makeProviderResult({
        status: 'unsupported',
        sourceKind: 'provider',
        providerId: this.id,
        providerLabel: this.label,
        coverage: 'unknown',
        reason: `Langfuse Provider does not handle "${operation}".`,
        reasonCode: 'unsupported',
        retryable: false
      })
    }

    const binding = useProviderStore.getState().bindingsByConnection[scope.connectionId]
    const project = binding?.langfuseProjectId?.trim() || scope.projectId?.trim()

    const origin =
      typeof window === 'undefined' ? 'http://localhost' : window.location.origin
    const path =
      operation === 'experiments'
        ? '/api/providers/langfuse/runs'
        : `/api/providers/langfuse/runs/${encodeURIComponent(
            (input as ProviderOperationInput['experimentDetail']).datasetName
          )}/${encodeURIComponent(
            (input as ProviderOperationInput['experimentDetail']).runName
          )}`

    const url = new URL(path, origin)
    if (project) url.searchParams.set('project', project)

    const timeout = AbortSignal.timeout(15_000)
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout

    try {
      // Third-party integration uses UI server route; NEVER sends AgentOS Bearer
      // and NEVER invalidates AgentOS credentials on 401/403/503.
      const response = await fetch(url.pathname + url.search, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        signal: combined
      })
      const payload = (await response.json().catch(() => null)) as Record<
        string,
        unknown
      > | null

      if (!response.ok) {
        const code = typeof payload?.code === 'string' ? payload.code : undefined
        const detail =
          typeof payload?.detail === 'string'
            ? payload.detail
            : `Langfuse provider returned HTTP ${response.status}.`
        if (response.status === 503 && code === 'not_configured') {
          return makeProviderResult({
            status: 'notConfigured',
            sourceKind: 'provider',
            providerId: this.id,
            providerLabel: this.label,
            coverage: 'unknown',
            reason: detail,
            reasonCode: 'not_configured',
            retryable: false,
            evidence: { source: path, http: 503 }
          })
        }
        return makeProviderResult({
          status:
            response.status === 401 || response.status === 403
              ? 'restricted'
              : response.status === 404
                ? 'unknown'
                : 'error',
          sourceKind: 'provider',
          providerId: this.id,
          providerLabel: this.label,
          coverage: 'unknown',
          reason: detail,
          reasonCode: code ?? `http_${response.status}`,
          retryable: response.status >= 500 || response.status === 404,
          evidence: { source: path, http: response.status }
        })
      }

      if (operation === 'experiments') {
        const data = payload as unknown as FactoryExperimentRunsPage
        if (
          !validRows(data?.data) ||
          !data.meta ||
          data.data.some((run) => !run.dataset_name || !run.name || !run.metadata)
        ) {
          return makeProviderResult({
            status: 'error',
            sourceKind: 'provider',
            providerId: this.id,
            providerLabel: this.label,
            coverage: 'unknown',
            reason: 'Langfuse provider returned an unexpected runs payload.',
            reasonCode: 'invalid_format',
            retryable: true,
            evidence: { source: path, http: 200 }
          })
        }
        return makeProviderResult({
          status: 'available',
          data: data as ProviderOperationData[K],
          sourceKind: 'provider',
          providerId: this.id,
          providerLabel: this.label,
          coverage: data.meta.truncated ? 'partial' : 'complete',
          reason: `Loaded ${data.data.length} experiment runs from Langfuse provider.`,
          reasonCode: data.meta.truncated ? 'partial_coverage' : 'ok',
          evidence: { source: path, http: 200 }
        })
      }

      const detail = payload as unknown as FactoryExperimentRunDetail
      if (
        !Array.isArray(detail?.items) ||
        !detail.meta ||
        detail.items.some(
          (item) => !item?.dataset_item_id || !Array.isArray(item.scores)
        )
      ) {
        return makeProviderResult({
          status: 'error',
          sourceKind: 'provider',
          providerId: this.id,
          providerLabel: this.label,
          coverage: 'unknown',
          reason: 'Langfuse provider returned an unexpected run detail payload.',
          reasonCode: 'invalid_format',
          retryable: true,
          evidence: { source: path, http: 200 }
        })
      }
      return makeProviderResult({
        status: 'available',
        data: detail as ProviderOperationData[K],
        sourceKind: 'provider',
        providerId: this.id,
        providerLabel: this.label,
        coverage: detail.meta.truncated ? 'partial' : 'complete',
        reason: `Loaded ${detail.items.length} dataset items from Langfuse provider.`,
        reasonCode: detail.meta.truncated ? 'partial_coverage' : 'ok',
        evidence: { source: path, http: 200 }
      })
    } catch (error) {
      if (signal?.aborted) throw error
      const classified = classifyReadError(error)
      return makeProviderResult({
        status: classified.status,
        sourceKind: 'provider',
        providerId: this.id,
        providerLabel: this.label,
        coverage: 'unknown',
        reason: classified.reason,
        reasonCode: classified.reasonCode,
        retryable: classified.retryable,
        evidence: { source: path }
      })
    }
  }
}

export const langfuseProvider = new LangfuseProvider()
