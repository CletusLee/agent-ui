import {
  getFactoryAgentDefinitionAPI,
  getFactoryExperimentRunAPI,
  getFactoryExperimentRunsAPI,
  getFactoryRevisionAPI,
  getFactorySkillCatalogAPI,
  getFactoryTeamDefinitionAPI,
  getFactoryWorkItemsAPI,
  getFactoryWorkflowDefinitionAPI,
  getWorkflowsAPI
} from '@/api/os'
import type { Extension } from '@/control/connections'
import {
  collectWorkflowReferences,
  runWithConcurrency
} from './derivedMetadataProvider'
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

const LEGACY_CAPABILITIES: ProviderCapabilityDeclaration[] = [
  {
    operation: 'agentDetail',
    sourceKind: 'legacy-extension',
    supported: true,
    requiresConfiguration: true,
    description: 'GET /factory/agents/{id}'
  },
  {
    operation: 'teamDetail',
    sourceKind: 'legacy-extension',
    supported: true,
    requiresConfiguration: true,
    description: 'GET /factory/teams/{id}'
  },
  {
    operation: 'workflowDetail',
    sourceKind: 'legacy-extension',
    supported: true,
    requiresConfiguration: true,
    description: 'GET /factory/workflows/{id}'
  },
  {
    operation: 'workflowReferences',
    sourceKind: 'legacy-extension',
    supported: true,
    requiresConfiguration: true,
    description: 'GET /workflows + GET /factory/workflows/{id}'
  },
  {
    operation: 'revision',
    sourceKind: 'legacy-extension',
    supported: true,
    requiresConfiguration: true,
    description: 'GET /factory/revision'
  },
  {
    operation: 'skillsCatalog',
    sourceKind: 'legacy-extension',
    supported: true,
    requiresConfiguration: true,
    description: 'GET /factory/catalog'
  },
  {
    operation: 'workItems',
    sourceKind: 'legacy-extension',
    supported: true,
    requiresConfiguration: true,
    description: 'GET /factory/work-items'
  },
  {
    operation: 'experiments',
    sourceKind: 'legacy-extension',
    supported: true,
    requiresConfiguration: true,
    description: 'GET /factory/experiments/runs'
  },
  {
    operation: 'experimentDetail',
    sourceKind: 'legacy-extension',
    supported: true,
    requiresConfiguration: true,
    description: 'GET /factory/experiments/runs/{dataset}/{run}'
  }
]

const REQUIRED_EXTENSION: Partial<Record<ProviderOperation, Extension>> = {
  agentDetail: 'agents',
  teamDetail: 'teams',
  workflowDetail: 'workflows',
  workflowReferences: 'workflows',
  revision: 'revision',
  skillsCatalog: 'catalog',
  workItems: 'work-items',
  experiments: 'experiments',
  experimentDetail: 'experiments'
}

export class LegacyFactoryProvider implements MetadataProvider {
  readonly id = 'legacy-factory'
  readonly kind = 'legacy-extension' as const
  readonly label = 'Legacy Factory (/factory/*)'

  getCapabilities(scope: ProviderScope): ProviderCapabilityDeclaration[] {
    const enabled = new Set(scope.extensions ?? [])
    return LEGACY_CAPABILITIES.map((cap) => {
      const ext = REQUIRED_EXTENSION[cap.operation]
      return {
        ...cap,
        supported: !ext || enabled.has(ext)
      }
    })
  }

  async read<K extends ProviderOperation>(
    operation: K,
    scope: ProviderScope,
    input: ProviderOperationInput[K],
    signal?: AbortSignal
  ): Promise<ProviderResult<ProviderOperationData[K]>> {
    const requiredExt = REQUIRED_EXTENSION[operation]
    if (!requiredExt) {
      return makeProviderResult({
        status: 'unsupported',
        sourceKind: 'legacy-extension',
        providerId: this.id,
        providerLabel: this.label,
        coverage: 'unknown',
        reason: `Legacy Factory provider does not handle "${operation}".`,
        reasonCode: 'unsupported',
        retryable: false
      })
    }

    if (!scope.extensions?.includes(requiredExt)) {
      return makeProviderResult({
        status: 'unknown',
        sourceKind: 'legacy-extension',
        providerId: this.id,
        providerLabel: this.label,
        coverage: 'unknown',
        reason: `Optional /factory/${requiredExt} extension is disabled for this connection.`,
        reasonCode: 'disabled_by_user',
        retryable: false
      })
    }

    if (!scope.baseUrl) {
      return makeProviderResult({
        status: 'notConfigured',
        sourceKind: 'legacy-extension',
        providerId: this.id,
        providerLabel: this.label,
        coverage: 'unknown',
        reason: 'Connect to AgentOS before reading legacy Factory extensions.',
        reasonCode: 'not_configured',
        retryable: false
      })
    }

    const endpoint = scope.baseUrl
    const token = scope.authToken

    try {
      switch (operation) {
        case 'agentDetail': {
          const { id } = input as ProviderOperationInput['agentDetail']
          const data = await getFactoryAgentDefinitionAPI(endpoint, id, token, signal)
          return makeProviderResult({
            status: 'available',
            data: data as ProviderOperationData[K],
            sourceKind: 'legacy-extension',
            providerId: this.id,
            providerLabel: this.label,
            reason: 'Factory agent definition loaded.',
            reasonCode: 'ok',
            evidence: {
              source: `GET /factory/agents/${encodeURIComponent(id)}`,
              http: 200
            }
          })
        }
        case 'teamDetail': {
          const { id } = input as ProviderOperationInput['teamDetail']
          const data = await getFactoryTeamDefinitionAPI(endpoint, id, token, signal)
          return makeProviderResult({
            status: 'available',
            data: data as ProviderOperationData[K],
            sourceKind: 'legacy-extension',
            providerId: this.id,
            providerLabel: this.label,
            reason: 'Factory team definition loaded.',
            reasonCode: 'ok',
            evidence: {
              source: `GET /factory/teams/${encodeURIComponent(id)}`,
              http: 200
            }
          })
        }
        case 'workflowDetail': {
          const { id } = input as ProviderOperationInput['workflowDetail']
          const data = await getFactoryWorkflowDefinitionAPI(
            endpoint,
            id,
            token,
            signal
          )
          return makeProviderResult({
            status: 'available',
            data: data as ProviderOperationData[K],
            sourceKind: 'legacy-extension',
            providerId: this.id,
            providerLabel: this.label,
            reason: 'Factory workflow definition loaded.',
            reasonCode: 'ok',
            evidence: {
              source: `GET /factory/workflows/${encodeURIComponent(id)}`,
              http: 200
            }
          })
        }
        case 'workflowReferences': {
          const { kind, id } =
            input as ProviderOperationInput['workflowReferences']
          const summaries = await getWorkflowsAPI(endpoint, token, signal)
          if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
          const settled = await runWithConcurrency(
            summaries,
            4,
            (workflow) =>
              getFactoryWorkflowDefinitionAPI(endpoint, workflow.id, token, signal),
            signal
          )
          if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
          const items: WorkflowReferenceMatch[] = []
          const failures: Array<{ id: string; reason: string }> = []
          let checkedCount = 0
          settled.forEach((result, index) => {
            const summary = summaries[index]
            if (result.status === 'rejected') {
              const classified = classifyReadError(result.reason, token)
              failures.push({ id: summary.id, reason: classified.reason })
              return
            }
            checkedCount += 1
            const inspection = collectWorkflowReferences(
              result.value.steps,
              kind,
              id
            )
            if (inspection.matchPaths.length > 0) {
              items.push({
                id: result.value.id,
                name: result.value.name || summary.name,
                db_id: summary.db_id,
                matchPaths: inspection.matchPaths
              })
            }
          })
          const coverage: Coverage = failures.length === 0 ? 'complete' : 'partial'
          const payload: WorkflowReferenceResult = {
            items,
            checkedCount,
            totalCount: summaries.length,
            failureCount: failures.length,
            unresolvedStepCount: 0,
            listTruncated: false,
            failures
          }
          return makeProviderResult({
            status: 'available',
            data: payload as ProviderOperationData[K],
            sourceKind: 'legacy-extension',
            providerId: this.id,
            providerLabel: this.label,
            coverage,
            reason:
              failures.length === 0
                ? `Checked ${checkedCount}/${summaries.length} Factory workflow definitions.`
                : `Checked ${checkedCount}/${summaries.length} Factory workflow definitions (${failures.length} failed).`,
            reasonCode: failures.length === 0 ? 'ok' : 'partial_coverage',
            retryable: failures.length > 0,
            evidence: {
              source: 'GET /workflows & GET /factory/workflows/{workflow_id}',
              checkedCount,
              totalCount: summaries.length
            }
          })
        }
        case 'revision': {
          const data = await getFactoryRevisionAPI(endpoint, token, signal)
          return makeProviderResult({
            status: 'available',
            data: data as ProviderOperationData[K],
            sourceKind: 'legacy-extension',
            providerId: this.id,
            providerLabel: this.label,
            reason: 'Factory revision loaded.',
            reasonCode: 'ok',
            evidence: { source: 'GET /factory/revision', http: 200 }
          })
        }
        case 'skillsCatalog': {
          const data = await getFactorySkillCatalogAPI(endpoint, token, signal)
          return makeProviderResult({
            status: 'available',
            data: data as ProviderOperationData[K],
            sourceKind: 'legacy-extension',
            providerId: this.id,
            providerLabel: this.label,
            reason: `Loaded ${data.skills.length} skills from /factory/catalog.`,
            reasonCode: 'ok',
            evidence: { source: 'GET /factory/catalog', http: 200 }
          })
        }
        case 'workItems': {
          const data = await getFactoryWorkItemsAPI(endpoint, token, signal)
          return makeProviderResult({
            status: 'available',
            data: data as ProviderOperationData[K],
            sourceKind: 'legacy-extension',
            providerId: this.id,
            providerLabel: this.label,
            reason: `Loaded ${data.work_items.length} work items from /factory/work-items.`,
            reasonCode: 'ok',
            evidence: { source: 'GET /factory/work-items', http: 200 }
          })
        }
        case 'experiments': {
          const data = await getFactoryExperimentRunsAPI(endpoint, token, signal)
          return makeProviderResult({
            status: 'available',
            data: data as ProviderOperationData[K],
            sourceKind: 'legacy-extension',
            providerId: this.id,
            providerLabel: this.label,
            coverage: data.meta.truncated ? 'partial' : 'complete',
            reason: `Loaded ${data.data.length} experiment runs from /factory/experiments/runs.`,
            reasonCode: data.meta.truncated ? 'partial_coverage' : 'ok',
            evidence: { source: 'GET /factory/experiments/runs', http: 200 }
          })
        }
        case 'experimentDetail': {
          const { datasetName, runName } =
            input as ProviderOperationInput['experimentDetail']
          const data = await getFactoryExperimentRunAPI(
            endpoint,
            datasetName,
            runName,
            token,
            signal
          )
          return makeProviderResult({
            status: 'available',
            data: data as ProviderOperationData[K],
            sourceKind: 'legacy-extension',
            providerId: this.id,
            providerLabel: this.label,
            coverage: data.meta.truncated ? 'partial' : 'complete',
            reason: 'Loaded experiment run detail.',
            reasonCode: data.meta.truncated ? 'partial_coverage' : 'ok',
            evidence: {
              source: `GET /factory/experiments/runs/${encodeURIComponent(datasetName)}/${encodeURIComponent(runName)}`,
              http: 200
            }
          })
        }
        default:
          return makeProviderResult({
            status: 'unsupported',
            sourceKind: 'legacy-extension',
            providerId: this.id,
            providerLabel: this.label,
            coverage: 'unknown',
            reason: `Legacy Factory provider does not handle "${operation}".`,
            reasonCode: 'unsupported',
            retryable: false
          })
      }
    } catch (error) {
      if (signal?.aborted) throw error
      const classified = classifyReadError(error, token)
      return makeProviderResult({
        status: classified.status,
        sourceKind: 'legacy-extension',
        providerId: this.id,
        providerLabel: this.label,
        coverage: 'unknown',
        reason: classified.reason,
        reasonCode: classified.reasonCode,
        retryable: classified.retryable,
        evidence: {
          source: `Legacy /factory/${requiredExt}`,
          ...(classified.http ? { http: classified.http } : {})
        },
        authToken: token
      })
    }
  }
}

export const legacyFactoryProvider = new LegacyFactoryProvider()
