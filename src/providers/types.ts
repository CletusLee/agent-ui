import type { CapabilityStatus } from '@/control/capabilities'
import type { Extension } from '@/control/connections'
import type {
  AgentDetails,
  AgentOSConfigSummary,
  AgentOSHealth,
  AgentOSInfo,
  AgentOSModelSummary,
  AgentRuntimeDetails,
  FactoryAgentDefinition,
  FactoryCatalogSkill,
  FactoryExperimentRunDetail,
  FactoryExperimentRunsPage,
  FactoryRevision,
  FactorySkillCatalog,
  FactoryTeamDefinition,
  TeamDetails,
  TeamRuntimeDetails,
  WorkflowDefinition,
  WorkflowSummary
} from '@/types/os'
import type { FactoryWorkItem, FactoryWorkItemCatalog } from '@/api/os'

export type SourceKind =
  | 'native'
  | 'derived'
  | 'manifest'
  | 'provider'
  | 'legacy-extension'

export type Coverage = 'complete' | 'partial' | 'unknown'

export type MatchStatus = 'matched' | 'outdated' | 'unverified' | 'missing'

export const PROVIDER_CATEGORIES = [
  'agentDefinitions',
  'teamDefinitions',
  'workflowDefinitions',
  'revision',
  'skills',
  'workItems',
  'experiments'
] as const

export type ProviderCategory = (typeof PROVIDER_CATEGORIES)[number]

export type ProviderSourceMode = 'native' | 'manifest' | 'provider' | 'legacy'

export type WorkItemProviderKind = 'none' | 'local-json' | 'server' | 'github' | 'gitlab' | 'jira'

export type ManifestSourceKind = 'manual' | 'url' | 'github' | 'gitlab'

export type ProviderOperation =
  | 'health'
  | 'info'
  | 'config'
  | 'agents'
  | 'teams'
  | 'workflows'
  | 'models'
  | 'agentDetail'
  | 'teamDetail'
  | 'workflowDetail'
  | 'workflowReferences'
  | 'skillsCatalog'
  | 'revision'
  | 'workItems'
  | 'experiments'
  | 'experimentDetail'

export type ProviderScope = {
  connectionId: string
  baseUrl: string
  credentialVersion: number
  authToken?: string
  anonymous?: boolean
  deploymentId?: string
  projectId?: string
  user?: string
  dataVersion?: string
  dbId?: string
  componentType?: 'agent' | 'team' | 'workflow'
  componentId?: string
  resourceId?: string
  extensions?: readonly Extension[]
  scopeKey: string
}

export type ProviderEvidence = {
  source: string
  http?: number
  basis?: string
  checkedCount?: number
  totalCount?: number
}

export type ProviderResult<T> = {
  status: CapabilityStatus
  data?: T
  sourceKind: SourceKind
  providerId: string
  providerLabel: string
  coverage: Coverage
  checkedAt: number
  reason: string
  reasonCode: string
  retryable: boolean
  matchStatus?: MatchStatus
  evidence?: ProviderEvidence
}

export type ProviderCapabilityDeclaration = {
  operation: ProviderOperation
  sourceKind: SourceKind
  supported: boolean
  requiresConfiguration?: boolean
  description: string
}

export type WorkflowReferenceMatch = {
  id: string
  name?: string
  db_id?: string
  matchPaths: string[]
}

export type WorkflowReferenceResult = {
  items: WorkflowReferenceMatch[]
  checkedCount: number
  totalCount: number
  failureCount: number
  unresolvedStepCount: number
  listTruncated: boolean
  failures: Array<{ id: string; reason: string }>
}

export type CombinedAgentDetail = {
  runtime?: AgentRuntimeDetails | null
  design?: FactoryAgentDefinition | null
  runtimeResult?: ProviderResult<AgentRuntimeDetails>
  designResult?: ProviderResult<FactoryAgentDefinition>
}

export type CombinedTeamDetail = {
  runtime?: TeamRuntimeDetails | null
  design?: FactoryTeamDefinition | null
  runtimeResult?: ProviderResult<TeamRuntimeDetails>
  designResult?: ProviderResult<FactoryTeamDefinition>
}

export type WorkItemSummary = FactoryWorkItem & {
  sourceLabel?: string
  externalUrl?: string
}

export type WorkItemCollection = FactoryWorkItemCatalog & {
  work_items: WorkItemSummary[]
}

export type ProviderOperationInput = {
  health: Record<string, never>
  info: Record<string, never>
  config: Record<string, never>
  agents: Record<string, never>
  teams: Record<string, never>
  workflows: Record<string, never>
  models: Record<string, never>
  agentDetail: { id: string }
  teamDetail: { id: string }
  workflowDetail: { id: string }
  workflowReferences: { kind: 'agent' | 'team'; id: string }
  skillsCatalog: Record<string, never>
  revision: Record<string, never>
  workItems: Record<string, never>
  experiments: Record<string, never>
  experimentDetail: { datasetName: string; runName: string }
}

export type ProviderOperationData = {
  health: AgentOSHealth
  info: AgentOSInfo
  config: AgentOSConfigSummary
  agents: AgentDetails[]
  teams: TeamDetails[]
  workflows: WorkflowSummary[]
  models: AgentOSModelSummary[]
  agentDetail: AgentRuntimeDetails | FactoryAgentDefinition
  teamDetail: TeamRuntimeDetails | FactoryTeamDefinition
  workflowDetail: WorkflowDefinition
  workflowReferences: WorkflowReferenceResult
  skillsCatalog: FactorySkillCatalog & { skills: FactoryCatalogSkill[] }
  revision: FactoryRevision
  workItems: WorkItemCollection
  experiments: FactoryExperimentRunsPage
  experimentDetail: FactoryExperimentRunDetail
}

export interface MetadataProvider {
  readonly id: string
  readonly kind: SourceKind
  readonly label: string
  getCapabilities(scope: ProviderScope): ProviderCapabilityDeclaration[]
  read<K extends ProviderOperation>(
    operation: K,
    scope: ProviderScope,
    input: ProviderOperationInput[K],
    signal?: AbortSignal
  ): Promise<ProviderResult<ProviderOperationData[K]>>
}

export type SourcePreferences = Record<ProviderCategory, ProviderSourceMode>

export type ProviderBinding = {
  deploymentId?: string
  expectedRevision?: string
  langfuseProjectId?: string
  workItemProvider?: WorkItemProviderKind
  workItemTarget?: string
  manifestSourceKind?: ManifestSourceKind
  manifestUrl?: string
  manifestRepo?: string
  manifestPath?: string
  manifestRef?: string
  sendWorkItemHeaders?: boolean
}
