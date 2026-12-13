import {
  getAgentOSConfigSummaryAPI,
  getAgentOSHealthAPI,
  getAgentOSInfoAPI,
  getAgentOSModelsAPI,
  getAgentRuntimeDetailsAPI,
  getAgentsAPI,
  getTeamRuntimeDetailsAPI,
  getTeamsAPI,
  getWorkflowRuntimeDetailsAPI,
  getWorkflowsAPI
} from '@/api/os'
import { classifyReadError, makeProviderResult } from './scope'
import type {
  MetadataProvider,
  ProviderCapabilityDeclaration,
  ProviderOperation,
  ProviderOperationData,
  ProviderOperationInput,
  ProviderResult,
  ProviderScope
} from './types'

const NATIVE_CAPABILITIES: ProviderCapabilityDeclaration[] = [
  {
    operation: 'health',
    sourceKind: 'native',
    supported: true,
    description: 'GET /health'
  },
  {
    operation: 'info',
    sourceKind: 'native',
    supported: true,
    description: 'GET /info'
  },
  {
    operation: 'config',
    sourceKind: 'native',
    supported: true,
    description: 'GET /config'
  },
  {
    operation: 'agents',
    sourceKind: 'native',
    supported: true,
    description: 'GET /agents'
  },
  {
    operation: 'teams',
    sourceKind: 'native',
    supported: true,
    description: 'GET /teams'
  },
  {
    operation: 'workflows',
    sourceKind: 'native',
    supported: true,
    description: 'GET /workflows'
  },
  {
    operation: 'models',
    sourceKind: 'native',
    supported: true,
    description: 'GET /models (or /config.available_models)'
  },
  {
    operation: 'agentDetail',
    sourceKind: 'native',
    supported: true,
    description: 'GET /agents/{agent_id}'
  },
  {
    operation: 'teamDetail',
    sourceKind: 'native',
    supported: true,
    description: 'GET /teams/{team_id}'
  },
  {
    operation: 'workflowDetail',
    sourceKind: 'native',
    supported: true,
    description: 'GET /workflows/{workflow_id}'
  }
]

export class NativeAgnoProvider implements MetadataProvider {
  readonly id = 'native-agno'
  readonly kind = 'native' as const
  readonly label = 'Native AgentOS'

  getCapabilities(): ProviderCapabilityDeclaration[] {
    return NATIVE_CAPABILITIES
  }

  async read<K extends ProviderOperation>(
    operation: K,
    scope: ProviderScope,
    input: ProviderOperationInput[K],
    signal?: AbortSignal
  ): Promise<ProviderResult<ProviderOperationData[K]>> {
    const endpoint = scope.baseUrl
    const token = scope.authToken

    if (!endpoint) {
      return makeProviderResult({
        status: 'notConfigured',
        sourceKind: 'native',
        providerId: this.id,
        providerLabel: this.label,
        coverage: 'unknown',
        reason: 'Connect to an AgentOS deployment first.',
        reasonCode: 'not_configured',
        retryable: false
      })
    }

    try {
      switch (operation) {
        case 'health': {
          const data = await getAgentOSHealthAPI(endpoint, token, signal)
          return makeProviderResult({
            status: 'available',
            data: data as ProviderOperationData[K],
            sourceKind: 'native',
            providerId: this.id,
            providerLabel: this.label,
            reason: 'Health read succeeded.',
            reasonCode: 'ok',
            evidence: { source: 'GET /health', http: 200 }
          })
        }
        case 'info': {
          const data = await getAgentOSInfoAPI(endpoint, token, signal)
          return makeProviderResult({
            status: 'available',
            data: data as ProviderOperationData[K],
            sourceKind: 'native',
            providerId: this.id,
            providerLabel: this.label,
            reason: 'Runtime info read succeeded.',
            reasonCode: 'ok',
            evidence: { source: 'GET /info', http: 200 }
          })
        }
        case 'config': {
          const data = await getAgentOSConfigSummaryAPI(endpoint, token, signal)
          return makeProviderResult({
            status: 'available',
            data: data as ProviderOperationData[K],
            sourceKind: 'native',
            providerId: this.id,
            providerLabel: this.label,
            coverage: data.incomplete?.length ? 'partial' : 'complete',
            reason: data.incomplete?.length
              ? 'Configuration summary read succeeded with incomplete component summaries.'
              : 'Configuration summary read succeeded.',
            reasonCode: data.incomplete?.length ? 'partial_coverage' : 'ok',
            evidence: { source: 'GET /config', http: 200 }
          })
        }
        case 'agents': {
          const data = await getAgentsAPI(endpoint, token, signal)
          return makeProviderResult({
            status: 'available',
            data: data as ProviderOperationData[K],
            sourceKind: 'native',
            providerId: this.id,
            providerLabel: this.label,
            reason: `Loaded ${data.length} native agents.`,
            reasonCode: 'ok',
            evidence: { source: 'GET /agents', http: 200 }
          })
        }
        case 'teams': {
          const data = await getTeamsAPI(endpoint, token, signal)
          return makeProviderResult({
            status: 'available',
            data: data as ProviderOperationData[K],
            sourceKind: 'native',
            providerId: this.id,
            providerLabel: this.label,
            reason: `Loaded ${data.length} native teams.`,
            reasonCode: 'ok',
            evidence: { source: 'GET /teams', http: 200 }
          })
        }
        case 'workflows': {
          const data = await getWorkflowsAPI(endpoint, token, signal)
          return makeProviderResult({
            status: 'available',
            data: data as ProviderOperationData[K],
            sourceKind: 'native',
            providerId: this.id,
            providerLabel: this.label,
            reason: `Loaded ${data.length} native workflows.`,
            reasonCode: 'ok',
            evidence: { source: 'GET /workflows', http: 200 }
          })
        }
        case 'models': {
          const data = await getAgentOSModelsAPI(endpoint, token, signal)
          return makeProviderResult({
            status: 'available',
            data: data as ProviderOperationData[K],
            sourceKind: 'native',
            providerId: this.id,
            providerLabel: this.label,
            reason: `Loaded ${data.length} model summaries.`,
            reasonCode: 'ok',
            evidence: { source: 'GET /models', http: 200 }
          })
        }
        case 'agentDetail': {
          const { id } = input as ProviderOperationInput['agentDetail']
          const data = await getAgentRuntimeDetailsAPI(endpoint, id, token, signal)
          return makeProviderResult({
            status: 'available',
            data: data as ProviderOperationData[K],
            sourceKind: 'native',
            providerId: this.id,
            providerLabel: this.label,
            coverage: 'complete',
            reason: 'Native Agent runtime details loaded.',
            reasonCode: 'ok',
            evidence: {
              source: `GET /agents/${encodeURIComponent(id)}`,
              http: 200
            }
          })
        }
        case 'teamDetail': {
          const { id } = input as ProviderOperationInput['teamDetail']
          const data = await getTeamRuntimeDetailsAPI(endpoint, id, token, signal)
          const hasMembers = Array.isArray(data.members)
          return makeProviderResult({
            status: 'available',
            data: data as ProviderOperationData[K],
            sourceKind: 'native',
            providerId: this.id,
            providerLabel: this.label,
            coverage: hasMembers ? 'complete' : 'partial',
            reason: hasMembers
              ? 'Native Team runtime details loaded.'
              : 'Team runtime loaded; member list was omitted by AgentOS.',
            reasonCode: hasMembers ? 'ok' : 'partial_coverage',
            evidence: {
              source: `GET /teams/${encodeURIComponent(id)}`,
              http: 200
            }
          })
        }
        case 'workflowDetail': {
          const { id } = input as ProviderOperationInput['workflowDetail']
          const data = await getWorkflowRuntimeDetailsAPI(endpoint, id, token, signal)
          return makeProviderResult({
            status: 'available',
            data: data as ProviderOperationData[K],
            sourceKind: 'native',
            providerId: this.id,
            providerLabel: this.label,
            coverage: data.steps.length > 0 ? 'complete' : 'partial',
            reason: 'Native Workflow runtime graph loaded.',
            reasonCode: 'ok',
            evidence: {
              source: `GET /workflows/${encodeURIComponent(id)}`,
              http: 200
            }
          })
        }
        default:
          return makeProviderResult({
            status: 'unsupported',
            sourceKind: 'native',
            providerId: this.id,
            providerLabel: this.label,
            coverage: 'unknown',
            reason: `Native AgentOS does not provide "${operation}" directly.`,
            reasonCode: 'unsupported',
            retryable: false
          })
      }
    } catch (error) {
      if (signal?.aborted) throw error
      const classified = classifyReadError(error, token)
      return makeProviderResult({
        status: classified.status,
        sourceKind: 'native',
        providerId: this.id,
        providerLabel: this.label,
        coverage: 'unknown',
        reason: classified.reason,
        reasonCode: classified.reasonCode,
        retryable: classified.retryable,
        evidence: {
          source: `Native ${operation}`,
          ...(classified.http ? { http: classified.http } : {})
        },
        authToken: token
      })
    }
  }
}

export const nativeAgnoProvider = new NativeAgnoProvider()
