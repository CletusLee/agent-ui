import {
  getWorkflowRuntimeDetailsAPI,
  getWorkflowsAPI
} from '@/api/os'
import type {
  WorkflowDefinition,
  WorkflowStepDefinition,
  WorkflowSummary
} from '@/types/os'
import { classifyReadError, makeProviderResult } from './scope'
import type {
  Coverage,
  MetadataProvider,
  ProviderCapabilityDeclaration,
  ProviderOperation,
  ProviderOperationData,
  ProviderOperationInput,
  ProviderResult,
  ProviderScope,
  WorkflowReferenceMatch,
  WorkflowReferenceResult
} from './types'

const MAX_DERIVED_CONCURRENCY = 4

type ScopeWorkflowCache = {
  workflowsList?: Promise<WorkflowSummary[]>
  workflowDetails: Map<string, Promise<WorkflowDefinition>>
}

const cachesByScope = new Map<string, ScopeWorkflowCache>()

export function clearDerivedCache(scopeKey?: string) {
  if (!scopeKey) {
    cachesByScope.clear()
    return
  }
  cachesByScope.delete(scopeKey)
}

function getScopeCache(scopeKey: string): ScopeWorkflowCache {
  let cache = cachesByScope.get(scopeKey)
  if (!cache) {
    // Keep cache bounded across many connection switches in a long-lived tab.
    if (cachesByScope.size >= 16) {
      const oldestKey = cachesByScope.keys().next().value
      if (oldestKey) cachesByScope.delete(oldestKey)
    }
    cache = { workflowDetails: new Map() }
    cachesByScope.set(scopeKey, cache)
  }
  return cache
}

export async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length)
  let next = 0
  const poolSize = Math.max(1, Math.min(limit, items.length))

  async function runWorker() {
    while (next < items.length) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      const index = next++
      try {
        const value = await worker(items[index], index)
        results[index] = { status: 'fulfilled', value }
      } catch (reason) {
        if (signal?.aborted) throw reason
        results[index] = { status: 'rejected', reason }
      }
    }
  }

  await Promise.all(Array.from({ length: poolSize }, runWorker))
  return results
}

export function collectWorkflowReferences(
  steps: readonly WorkflowStepDefinition[] = [],
  kind: 'agent' | 'team',
  targetId: string
): { matchPaths: string[]; unresolvedStepCount: number } {
  const matchPaths: string[] = []
  let unresolvedStepCount = 0

  const visit = (items: readonly WorkflowStepDefinition[], prefix: string) => {
    for (let index = 0; index < items.length; index += 1) {
      const step = items[index]
      const path = `${prefix}.${index}`
      if (step.type === kind) {
        if (step.ref && step.ref === targetId) {
          matchPaths.push(path)
        } else if (!step.ref) {
          unresolvedStepCount += 1
        }
      } else if (step.type === 'runtime_step' && !step.ref) {
        unresolvedStepCount += 1
      }
      if (step.steps?.length) {
        const branchSuffix =
          step.type === 'condition'
            ? '.then'
            : step.type === 'parallel'
              ? '.parallel'
              : '.steps'
        visit(step.steps, `${path}${branchSuffix}`)
      }
      if (step.else_steps?.length) {
        visit(step.else_steps, `${path}.else`)
      }
    }
  }

  visit(steps, 'root')
  return { matchPaths, unresolvedStepCount }
}

const DERIVED_CAPABILITIES: ProviderCapabilityDeclaration[] = [
  {
    operation: 'workflowReferences',
    sourceKind: 'derived',
    supported: true,
    description:
      'Derives workflow reverse references from visible GET /workflows and GET /workflows/{id} steps.'
  }
]

export class DerivedMetadataProvider implements MetadataProvider {
  readonly id = 'derived-metadata'
  readonly kind = 'derived' as const
  readonly label = 'Frontend Derived'

  getCapabilities(): ProviderCapabilityDeclaration[] {
    return DERIVED_CAPABILITIES
  }

  private async getWorkflowSummaries(
    scope: ProviderScope,
    signal?: AbortSignal
  ): Promise<WorkflowSummary[]> {
    const cache = getScopeCache(scope.scopeKey)
    if (!cache.workflowsList) {
      const promise = getWorkflowsAPI(scope.baseUrl, scope.authToken, signal).catch(
        (error) => {
          // Do not cache rejected list promises so explicit Retry can re-attempt.
          if (cache.workflowsList === promise) cache.workflowsList = undefined
          throw error
        }
      )
      cache.workflowsList = promise
    }
    return cache.workflowsList
  }

  private async getWorkflowDetail(
    scope: ProviderScope,
    workflowId: string,
    signal?: AbortSignal
  ): Promise<WorkflowDefinition> {
    const cache = getScopeCache(scope.scopeKey)
    let promise = cache.workflowDetails.get(workflowId)
    if (!promise) {
      promise = getWorkflowRuntimeDetailsAPI(
        scope.baseUrl,
        workflowId,
        scope.authToken,
        signal
      ).catch((error) => {
        if (cache.workflowDetails.get(workflowId) === promise) {
          cache.workflowDetails.delete(workflowId)
        }
        throw error
      })
      cache.workflowDetails.set(workflowId, promise)
    }
    return promise
  }

  async read<K extends ProviderOperation>(
    operation: K,
    scope: ProviderScope,
    input: ProviderOperationInput[K],
    signal?: AbortSignal
  ): Promise<ProviderResult<ProviderOperationData[K]>> {
    if (operation !== 'workflowReferences') {
      return makeProviderResult({
        status: 'unsupported',
        sourceKind: 'derived',
        providerId: this.id,
        providerLabel: this.label,
        coverage: 'unknown',
        reason: `Derived metadata provider does not handle "${operation}".`,
        reasonCode: 'unsupported',
        retryable: false
      })
    }

    if (!scope.baseUrl) {
      return makeProviderResult({
        status: 'notConfigured',
        sourceKind: 'derived',
        providerId: this.id,
        providerLabel: this.label,
        coverage: 'unknown',
        reason: 'Connect to AgentOS to derive workflow references.',
        reasonCode: 'not_configured',
        retryable: false
      })
    }

    const { kind, id } = input as ProviderOperationInput['workflowReferences']
    try {
      const summaries = await this.getWorkflowSummaries(scope, signal)
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')

      const settled = await runWithConcurrency(
        summaries,
        MAX_DERIVED_CONCURRENCY,
        (workflow) => this.getWorkflowDetail(scope, workflow.id, signal),
        signal
      )
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')

      const items: WorkflowReferenceMatch[] = []
      const failures: Array<{ id: string; reason: string }> = []
      let checkedCount = 0
      let unresolvedStepCount = 0

      settled.forEach((result, index) => {
        const summary = summaries[index]
        if (result.status === 'rejected') {
          const classified = classifyReadError(result.reason, scope.authToken)
          failures.push({ id: summary.id, reason: classified.reason })
          return
        }
        checkedCount += 1
        const def = result.value
        const inspection = collectWorkflowReferences(def.steps, kind, id)
        unresolvedStepCount += inspection.unresolvedStepCount
        if (inspection.matchPaths.length > 0) {
          items.push({
            id: def.id,
            name: def.name || summary.name,
            db_id: def.db_id ?? summary.db_id,
            matchPaths: inspection.matchPaths
          })
        }
      })

      const coverage: Coverage =
        failures.length === 0 && unresolvedStepCount === 0
          ? 'complete'
          : 'partial'

      const payload: WorkflowReferenceResult = {
        items,
        checkedCount,
        totalCount: summaries.length,
        failureCount: failures.length,
        unresolvedStepCount,
        listTruncated: false,
        failures
      }

      const reason =
        summaries.length === 0
          ? 'No workflows are registered on this AgentOS.'
          : coverage === 'complete'
            ? `Checked ${checkedCount}/${summaries.length} native workflow definitions.`
            : `Checked ${checkedCount}/${summaries.length} workflows (${failures.length} failed, ${unresolvedStepCount} unresolved steps).`

      return makeProviderResult({
        status: 'available',
        data: payload as ProviderOperationData[K],
        sourceKind: 'derived',
        providerId: this.id,
        providerLabel: this.label,
        coverage,
        reason,
        reasonCode: coverage === 'complete' ? 'ok' : 'partial_coverage',
        retryable: failures.length > 0,
        evidence: {
          source: 'Derived from GET /workflows & GET /workflows/{id}',
          basis: 'ID-matched nested steps and else_steps',
          checkedCount,
          totalCount: summaries.length
        }
      })
    } catch (error) {
      if (signal?.aborted) throw error
      const classified = classifyReadError(error, scope.authToken)
      return makeProviderResult({
        status: classified.status,
        sourceKind: 'derived',
        providerId: this.id,
        providerLabel: this.label,
        coverage: 'unknown',
        reason: classified.reason,
        reasonCode: classified.reasonCode,
        retryable: classified.retryable,
        evidence: {
          source: 'Derived workflow references',
          ...(classified.http ? { http: classified.http } : {})
        },
        authToken: scope.authToken
      })
    }
  }
}

export const derivedMetadataProvider = new DerivedMetadataProvider()
