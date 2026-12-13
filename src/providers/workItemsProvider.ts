import { classifyReadError, makeProviderResult } from './scope'
import {
  setConnectionLocalWorkItems,
  useProviderStore
} from './store'
import type {
  MetadataProvider,
  ProviderCapabilityDeclaration,
  ProviderOperation,
  ProviderOperationData,
  ProviderOperationInput,
  ProviderResult,
  ProviderScope,
  WorkItemCollection,
  WorkItemSummary
} from './types'

export function parseWorkItemsJson(rawText: string, sourceLabel = 'Imported JSON'): WorkItemSummary[] {
  const parsed = JSON.parse(rawText) as unknown
  const record =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  const rows = Array.isArray(parsed)
    ? parsed
    : record && Array.isArray(record.work_items)
      ? record.work_items
      : null
  if (!rows) {
    throw new Error('Work items JSON must be an array or { work_items: [...] }.')
  }
  const seen = new Set<string>()
  return rows.map((entry, idx) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`work_items[${idx}] must be an object.`)
    }
    const row = entry as Record<string, unknown>
    if (typeof row.id !== 'string' || !row.id.trim()) {
      throw new Error(`work_items[${idx}].id must be a non-empty string.`)
    }
    if (seen.has(row.id)) {
      throw new Error(`Duplicate work item ID "${row.id}".`)
    }
    seen.add(row.id)
    const scenarios = Array.isArray(row.scenarios)
      ? row.scenarios.map((s, sIdx) => {
          if (!s || typeof s !== 'object' || Array.isArray(s)) {
            throw new Error(`work_items[${idx}].scenarios[${sIdx}] must be an object.`)
          }
          const sr = s as Record<string, unknown>
          if (typeof sr.id !== 'string' || !sr.id.trim()) {
            throw new Error(`work_items[${idx}].scenarios[${sIdx}].id must be a string.`)
          }
          return {
            id: sr.id,
            recommendation:
              typeof sr.recommendation === 'string' ? sr.recommendation : '',
            reason: typeof sr.reason === 'string' ? sr.reason : ''
          }
        })
      : []
    return {
      id: row.id,
      title: typeof row.title === 'string' ? row.title : row.id,
      problem: typeof row.problem === 'string' ? row.problem : '',
      acceptance_criteria: Array.isArray(row.acceptance_criteria)
        ? row.acceptance_criteria.filter((c): c is string => typeof c === 'string')
        : [],
      scenarios,
      sourceLabel:
        typeof row.sourceLabel === 'string' ? row.sourceLabel : sourceLabel,
      externalUrl:
        typeof row.externalUrl === 'string' ? row.externalUrl : undefined
    }
  })
}

export function importConnectionWorkItems(params: {
  connectionId: string
  baseUrl: string
  rawText: string
  sourceLabel?: string
}): WorkItemSummary[] {
  const items = parseWorkItemsJson(params.rawText, params.sourceLabel)
  setConnectionLocalWorkItems(params.connectionId, {
    baseUrl: params.baseUrl,
    items,
    sourceLabel: params.sourceLabel || 'Local work items JSON',
    loadedAt: Date.now()
  })
  return items
}

const WORK_ITEM_CAPABILITIES: ProviderCapabilityDeclaration[] = [
  {
    operation: 'workItems',
    sourceKind: 'provider',
    supported: true,
    requiresConfiguration: true,
    description:
      'Read-only work item and scenario selection from local JSON or configured server integration (Server / GitHub / GitLab / Jira).'
  }
]

export class WorkItemsProvider implements MetadataProvider {
  readonly id = 'work-items-provider'
  readonly kind = 'provider' as const
  readonly label = 'Work Item Provider'

  getCapabilities(): ProviderCapabilityDeclaration[] {
    return WORK_ITEM_CAPABILITIES
  }

  async read<K extends ProviderOperation>(
    operation: K,
    scope: ProviderScope,
    _input: ProviderOperationInput[K],
    signal?: AbortSignal
  ): Promise<ProviderResult<ProviderOperationData[K]>> {
    if (operation !== 'workItems') {
      return makeProviderResult({
        status: 'unsupported',
        sourceKind: 'provider',
        providerId: this.id,
        providerLabel: this.label,
        coverage: 'unknown',
        reason: `Work Item Provider does not handle "${operation}".`,
        reasonCode: 'unsupported',
        retryable: false
      })
    }

    const storeState = useProviderStore.getState()
    const binding = storeState.bindingsByConnection[scope.connectionId]
    const sourceKind = binding?.workItemProvider ?? 'local-json'

    if (sourceKind === 'none') {
      return makeProviderResult({
        status: 'notConfigured',
        sourceKind: 'provider',
        providerId: this.id,
        providerLabel: this.label,
        coverage: 'unknown',
        reason: 'Work Item Provider is not configured for this connection.',
        reasonCode: 'not_configured',
        retryable: false
      })
    }

    if (sourceKind === 'local-json') {
      const local = storeState.workItemsByConnection[scope.connectionId]
      if (!local || local.baseUrl !== scope.baseUrl) {
        return makeProviderResult({
          status: 'notConfigured',
          sourceKind: 'provider',
          providerId: this.id,
          providerLabel: this.label,
          coverage: 'unknown',
          reason:
            'No local work items JSON is loaded. Import work items or enter a manual message.',
          reasonCode: 'not_configured',
          retryable: false
        })
      }
      const catalog: WorkItemCollection = {
        scope: local.sourceLabel,
        work_items: local.items
      }
      return makeProviderResult({
        status: 'available',
        data: catalog as ProviderOperationData[K],
        sourceKind: 'provider',
        providerId: this.id,
        providerLabel: this.label,
        coverage: 'complete',
        reason: `Loaded ${local.items.length} local work items.`,
        reasonCode: 'ok',
        evidence: { source: local.sourceLabel }
      })
    }

    // Server-side Work Item integration (server / github / gitlab / jira).
    // Never sends the AgentOS authToken and never mutates AgentOS credentials on 401.
    const url = new URL('/api/providers/work-items', typeof window === 'undefined' ? 'http://localhost' : window.location.origin)
    url.searchParams.set('source', sourceKind)
    if (binding?.workItemTarget) {
      url.searchParams.set('target', binding.workItemTarget)
    }

    const timeout = AbortSignal.timeout(15_000)
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout

    try {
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
        const code =
          typeof payload?.code === 'string' ? payload.code : undefined
        const detail =
          typeof payload?.detail === 'string'
            ? payload.detail
            : `Work item provider returned HTTP ${response.status}.`
        if (response.status === 503 && code === 'not_configured') {
          return makeProviderResult({
            status: 'notConfigured',
            sourceKind: 'provider',
            providerId: `${sourceKind}-work-items`,
            providerLabel: `Work Items (${sourceKind})`,
            coverage: 'unknown',
            reason: detail,
            reasonCode: 'not_configured',
            retryable: false,
            evidence: { source: `/api/providers/work-items?source=${sourceKind}`, http: 503 }
          })
        }
        return makeProviderResult({
          status:
            response.status === 401 || response.status === 403
              ? 'restricted'
              : 'error',
          sourceKind: 'provider',
          providerId: `${sourceKind}-work-items`,
          providerLabel: `Work Items (${sourceKind})`,
          coverage: 'unknown',
          reason: detail,
          reasonCode: code ?? `http_${response.status}`,
          retryable: response.status >= 500,
          evidence: {
            source: `/api/providers/work-items?source=${sourceKind}`,
            http: response.status
          }
        })
      }

      if (!payload || !Array.isArray(payload.work_items)) {
        return makeProviderResult({
          status: 'error',
          sourceKind: 'provider',
          providerId: `${sourceKind}-work-items`,
          providerLabel: `Work Items (${sourceKind})`,
          coverage: 'unknown',
          reason: 'Unexpected response format from Work Item Provider.',
          reasonCode: 'invalid_format',
          retryable: true,
          evidence: { source: `/api/providers/work-items?source=${sourceKind}`, http: 200 }
        })
      }

      const data = payload as unknown as WorkItemCollection
      return makeProviderResult({
        status: 'available',
        data: data as ProviderOperationData[K],
        sourceKind: 'provider',
        providerId: `${sourceKind}-work-items`,
        providerLabel: `Work Items (${sourceKind})`,
        coverage: 'complete',
        reason: `Loaded ${data.work_items.length} work items from ${sourceKind}.`,
        reasonCode: 'ok',
        evidence: {
          source: `/api/providers/work-items?source=${sourceKind}`,
          http: 200
        }
      })
    } catch (error) {
      if (signal?.aborted) throw error
      const classified = classifyReadError(error)
      return makeProviderResult({
        status: classified.status,
        sourceKind: 'provider',
        providerId: `${sourceKind}-work-items`,
        providerLabel: `Work Items (${sourceKind})`,
        coverage: 'unknown',
        reason: classified.reason,
        reasonCode: classified.reasonCode,
        retryable: classified.retryable,
        evidence: { source: `/api/providers/work-items?source=${sourceKind}` }
      })
    }
  }
}

export const workItemsProvider = new WorkItemsProvider()
