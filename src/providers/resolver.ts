import type { Connection } from '@/control/connections'
import type {
  AgentRuntimeDetails,
  FactoryAgentDefinition,
  FactoryCatalogSkill,
  FactoryExperimentRunDetail,
  FactoryExperimentRunsPage,
  FactoryRevision,
  FactorySkillCatalog,
  FactoryTeamDefinition,
  TeamRuntimeDetails,
  WorkflowDefinition
} from '@/types/os'
import { derivedMetadataProvider } from './derivedMetadataProvider'
import { langfuseProvider } from './langfuseProvider'
import { legacyFactoryProvider } from './legacyFactoryProvider'
import { manifestProvider } from './manifestProvider'
import { nativeAgnoProvider } from './nativeAgnoProvider'
import {
  buildProviderScope,
  CATEGORY_LABELS,
  makeProviderResult
} from './scope'
import {
  getConnectionSourcePreferences,
  recordProviderDiagnostic,
  recordVerifiedDeployment
} from './store'
import type {
  CombinedAgentDetail,
  CombinedTeamDetail,
  MetadataProvider,
  ProviderCategory,
  ProviderOperation,
  ProviderOperationData,
  ProviderOperationInput,
  ProviderResult,
  ProviderScope,
  ProviderSourceMode,
  WorkItemCollection,
  WorkflowReferenceResult
} from './types'
import { workItemsProvider } from './workItemsProvider'

export function buildScopeFromConnection(
  connection: Connection | undefined,
  extra: Parameters<typeof buildProviderScope>[1] = {}
): ProviderScope | undefined {
  if (!connection) return undefined
  return buildProviderScope(connection, extra)
}

export function getRegisteredProviders(): MetadataProvider[] {
  return [
    nativeAgnoProvider,
    derivedMetadataProvider,
    manifestProvider,
    legacyFactoryProvider,
    workItemsProvider,
    langfuseProvider
  ]
}

export function selectProviderForCategory(
  category: ProviderCategory,
  mode: ProviderSourceMode
): MetadataProvider | null {
  if (mode === 'native') {
    if (category === 'workflowDefinitions') return nativeAgnoProvider
    return null
  }
  if (mode === 'manifest') {
    if (category === 'workItems' || category === 'experiments') return null
    return manifestProvider
  }
  if (mode === 'provider') {
    if (category === 'workItems') return workItemsProvider
    if (category === 'experiments') return langfuseProvider
    return null
  }
  return legacyFactoryProvider
}

function disabledSupplementaryResult<K extends ProviderOperation>(
  category: ProviderCategory
): ProviderResult<ProviderOperationData[K]> {
  return makeProviderResult({
    status: 'unknown',
    sourceKind: 'native',
    providerId: 'native-only',
    providerLabel: 'Native only',
    coverage: 'unknown',
    reason: `${CATEGORY_LABELS[category]} supplementary source is set to Native-only.`,
    reasonCode: 'disabled_by_user',
    retryable: false
  })
}

async function readAndRecord<K extends ProviderOperation>(
  provider: MetadataProvider,
  operation: K,
  scope: ProviderScope,
  input: ProviderOperationInput[K],
  signal?: AbortSignal
): Promise<ProviderResult<ProviderOperationData[K]>> {
  const result = await provider.read(operation, scope, input, signal)
  if (!signal?.aborted) {
    recordProviderDiagnostic(scope.scopeKey, operation, result)
  }
  return result
}

export async function readAgentDetailsCombined(
  scope: ProviderScope,
  agentId: string,
  options: { canReadNativeRuntime: boolean },
  signal?: AbortSignal
): Promise<CombinedAgentDetail> {
  const prefs = getConnectionSourcePreferences(scope.connectionId, scope.extensions)
  const mode = prefs.agentDefinitions

  const runtimePromise = options.canReadNativeRuntime
    ? readAndRecord(
        nativeAgnoProvider,
        'agentDetail',
        scope,
        { id: agentId },
        signal
      )
    : Promise.resolve(
        makeProviderResult<AgentRuntimeDetails>({
          status: 'unsupported',
          sourceKind: 'native',
          providerId: nativeAgnoProvider.id,
          providerLabel: nativeAgnoProvider.label,
          coverage: 'unknown',
          reason: 'Native agent details are not permitted on this connection.',
          reasonCode: 'restricted',
          retryable: false
        })
      )

  const suppProvider = selectProviderForCategory('agentDefinitions', mode)
  const runtimeResult = (await runtimePromise) as ProviderResult<AgentRuntimeDetails>

  // PROV-04: Never let a snapshot or legacy cache bypass a native 403 restriction.
  if (runtimeResult.status === 'restricted') {
    const blocked = makeProviderResult<FactoryAgentDefinition>({
      status: 'restricted',
      sourceKind: suppProvider?.kind ?? 'native',
      providerId: suppProvider?.id ?? nativeAgnoProvider.id,
      providerLabel: suppProvider?.label ?? nativeAgnoProvider.label,
      coverage: 'unknown',
      reason:
        'Native resource is restricted (HTTP 403). Supplementary definitions are withheld.',
      reasonCode: 'restricted',
      retryable: false
    })
    recordProviderDiagnostic(scope.scopeKey, 'agentDetail', runtimeResult)
    return {
      runtime: null,
      design: null,
      runtimeResult,
      designResult: blocked
    }
  }

  const designResult: ProviderResult<FactoryAgentDefinition> = suppProvider
    ? ((await readAndRecord(
        suppProvider,
        'agentDetail',
        scope,
        { id: agentId },
        signal
      )) as ProviderResult<FactoryAgentDefinition>)
    : (disabledSupplementaryResult<'agentDetail'>(
        'agentDefinitions'
      ) as ProviderResult<FactoryAgentDefinition>)

  return {
    runtime: runtimeResult.status === 'available' ? runtimeResult.data ?? null : null,
    design: designResult.status === 'available' ? designResult.data ?? null : null,
    runtimeResult,
    designResult
  }
}

export async function readTeamDetailsCombined(
  scope: ProviderScope,
  teamId: string,
  options: { canReadNativeRuntime: boolean },
  signal?: AbortSignal
): Promise<CombinedTeamDetail> {
  const prefs = getConnectionSourcePreferences(scope.connectionId, scope.extensions)
  const mode = prefs.teamDefinitions

  const runtimeResult = (options.canReadNativeRuntime
    ? await readAndRecord(
        nativeAgnoProvider,
        'teamDetail',
        scope,
        { id: teamId },
        signal
      )
    : makeProviderResult<TeamRuntimeDetails>({
        status: 'unsupported',
        sourceKind: 'native',
        providerId: nativeAgnoProvider.id,
        providerLabel: nativeAgnoProvider.label,
        coverage: 'unknown',
        reason: 'Native team details are not permitted on this connection.',
        reasonCode: 'restricted',
        retryable: false
      })) as ProviderResult<TeamRuntimeDetails>

  const suppProvider = selectProviderForCategory('teamDefinitions', mode)
  if (runtimeResult.status === 'restricted') {
    const blocked = makeProviderResult<FactoryTeamDefinition>({
      status: 'restricted',
      sourceKind: suppProvider?.kind ?? 'native',
      providerId: suppProvider?.id ?? nativeAgnoProvider.id,
      providerLabel: suppProvider?.label ?? nativeAgnoProvider.label,
      coverage: 'unknown',
      reason:
        'Native resource is restricted (HTTP 403). Supplementary definitions are withheld.',
      reasonCode: 'restricted',
      retryable: false
    })
    recordProviderDiagnostic(scope.scopeKey, 'teamDetail', runtimeResult)
    return {
      runtime: null,
      design: null,
      runtimeResult,
      designResult: blocked
    }
  }

  const designResult = suppProvider
    ? ((await readAndRecord(
        suppProvider,
        'teamDetail',
        scope,
        { id: teamId },
        signal
      )) as ProviderResult<FactoryTeamDefinition>)
    : (disabledSupplementaryResult<'teamDetail'>(
        'teamDefinitions'
      ) as ProviderResult<FactoryTeamDefinition>)

  return {
    runtime: runtimeResult.status === 'available' ? runtimeResult.data ?? null : null,
    design: designResult.status === 'available' ? designResult.data ?? null : null,
    runtimeResult,
    designResult
  }
}

export async function readWorkflowReferencesForComponent(
  scope: ProviderScope,
  kind: 'agent' | 'team',
  id: string,
  options: { canReadNativeWorkflows: boolean },
  signal?: AbortSignal
): Promise<ProviderResult<WorkflowReferenceResult>> {
  const prefs = getConnectionSourcePreferences(scope.connectionId, scope.extensions)
  const mode = prefs.workflowDefinitions

  if (mode === 'legacy') {
    return readAndRecord(
      legacyFactoryProvider,
      'workflowReferences',
      scope,
      { kind, id },
      signal
    )
  }
  if (mode === 'manifest') {
    return readAndRecord(
      manifestProvider,
      'workflowReferences',
      scope,
      { kind, id },
      signal
    )
  }
  if (!options.canReadNativeWorkflows) {
    return makeProviderResult({
      status: 'restricted',
      sourceKind: 'derived',
      providerId: derivedMetadataProvider.id,
      providerLabel: derivedMetadataProvider.label,
      coverage: 'unknown',
      reason: 'Workflow list is unavailable or restricted on this connection.',
      reasonCode: 'restricted',
      retryable: false
    })
  }
  return readAndRecord(
    derivedMetadataProvider,
    'workflowReferences',
    scope,
    { kind, id },
    signal
  )
}

export async function readWorkflowDefinitionCombined(
  scope: ProviderScope,
  workflowId: string,
  options: { canReadNativeGraph: boolean },
  signal?: AbortSignal
): Promise<{
  nativeResult: ProviderResult<WorkflowDefinition>
  supplementaryResult?: ProviderResult<WorkflowDefinition>
}> {
  const prefs = getConnectionSourcePreferences(scope.connectionId, scope.extensions)
  const mode = prefs.workflowDefinitions

  const nativeResult = options.canReadNativeGraph
    ? await readAndRecord(
        nativeAgnoProvider,
        'workflowDetail',
        scope,
        { id: workflowId },
        signal
      )
    : makeProviderResult<WorkflowDefinition>({
        status: 'unsupported',
        sourceKind: 'native',
        providerId: nativeAgnoProvider.id,
        providerLabel: nativeAgnoProvider.label,
        coverage: 'unknown',
        reason: 'Native workflow graph is unavailable for this deployment.',
        reasonCode: 'unsupported',
        retryable: false
      })

  if (nativeResult.status === 'restricted') {
    return { nativeResult }
  }

  if (mode === 'legacy') {
    const supplementaryResult = await readAndRecord(
      legacyFactoryProvider,
      'workflowDetail',
      scope,
      { id: workflowId },
      signal
    )
    return { nativeResult, supplementaryResult }
  }

  if (mode === 'manifest') {
    const supplementaryResult = await readAndRecord(
      manifestProvider,
      'workflowDetail',
      scope,
      { id: workflowId },
      signal
    )
    return { nativeResult, supplementaryResult }
  }

  return { nativeResult }
}

export async function readRevisionByPreference(
  scope: ProviderScope,
  signal?: AbortSignal
): Promise<ProviderResult<FactoryRevision>> {
  const prefs = getConnectionSourcePreferences(scope.connectionId, scope.extensions)
  const mode = prefs.revision
  if (mode === 'legacy') {
    const result = await readAndRecord(
      legacyFactoryProvider,
      'revision',
      scope,
      {},
      signal
    )
    if (result.status === 'available' && result.data?.revision && scope.deploymentId) {
      recordVerifiedDeployment(scope.scopeKey, {
        deploymentId: scope.deploymentId,
        revision: result.data.revision
      })
    }
    return result
  }
  if (mode === 'manifest') {
    return readAndRecord(manifestProvider, 'revision', scope, {}, signal)
  }
  return disabledSupplementaryResult<'revision'>('revision')
}

export async function readSkillsCatalogByPreference(
  scope: ProviderScope,
  signal?: AbortSignal
): Promise<
  ProviderResult<FactorySkillCatalog & { skills: FactoryCatalogSkill[] }>
> {
  const prefs = getConnectionSourcePreferences(scope.connectionId, scope.extensions)
  const mode = prefs.skills
  if (mode === 'legacy') {
    return readAndRecord(legacyFactoryProvider, 'skillsCatalog', scope, {}, signal)
  }
  if (mode === 'manifest') {
    return readAndRecord(manifestProvider, 'skillsCatalog', scope, {}, signal)
  }
  return disabledSupplementaryResult<'skillsCatalog'>('skills')
}

export async function readWorkItemsByPreference(
  scope: ProviderScope,
  signal?: AbortSignal
): Promise<ProviderResult<WorkItemCollection>> {
  const prefs = getConnectionSourcePreferences(scope.connectionId, scope.extensions)
  const mode = prefs.workItems
  if (mode === 'legacy') {
    return readAndRecord(legacyFactoryProvider, 'workItems', scope, {}, signal)
  }
  if (mode === 'provider') {
    return readAndRecord(workItemsProvider, 'workItems', scope, {}, signal)
  }
  return disabledSupplementaryResult<'workItems'>('workItems')
}

export async function readExperimentRunsByPreference(
  scope: ProviderScope,
  signal?: AbortSignal
): Promise<ProviderResult<FactoryExperimentRunsPage>> {
  const prefs = getConnectionSourcePreferences(scope.connectionId, scope.extensions)
  const mode = prefs.experiments
  if (mode === 'legacy') {
    return readAndRecord(legacyFactoryProvider, 'experiments', scope, {}, signal)
  }
  if (mode === 'provider') {
    return readAndRecord(langfuseProvider, 'experiments', scope, {}, signal)
  }
  return disabledSupplementaryResult<'experiments'>('experiments')
}

export async function readExperimentDetailByPreference(
  scope: ProviderScope,
  datasetName: string,
  runName: string,
  signal?: AbortSignal
): Promise<ProviderResult<FactoryExperimentRunDetail>> {
  const prefs = getConnectionSourcePreferences(scope.connectionId, scope.extensions)
  const mode = prefs.experiments
  if (mode === 'legacy') {
    return readAndRecord(
      legacyFactoryProvider,
      'experimentDetail',
      scope,
      { datasetName, runName },
      signal
    )
  }
  if (mode === 'provider') {
    return readAndRecord(
      langfuseProvider,
      'experimentDetail',
      scope,
      { datasetName, runName },
      signal
    )
  }
  return disabledSupplementaryResult<'experimentDetail'>('experiments')
}
