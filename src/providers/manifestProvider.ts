import { normalizeBase, type Environment } from '@/control/connections'
import { collectWorkflowReferences } from './derivedMetadataProvider'
import {
  evaluateManifestMatch,
  manifestAgentToDefinition,
  manifestTeamToDefinition,
  manifestToSkillCatalog,
  manifestWorkflowToDefinition,
  MAX_MANIFEST_BYTES,
  parseMetadataManifestText,
  type MetadataManifestV1
} from './manifestSchema'
import { makeProviderResult } from './scope'
import {
  getConnectionManifest,
  setConnectionManifest,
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
  WorkflowReferenceResult
} from './types'

export function normalizeManifestUrl(
  rawUrl: string,
  environment: Environment = 'DEV'
): string {
  const trimmed = rawUrl.trim()
  if (!trimmed || !/^https?:\/\/[^/]/i.test(trimmed)) return ''
  try {
    const parsed = new URL(trimmed)
    if (parsed.username || parsed.password || parsed.hash) return ''
    const base = normalizeBase(parsed.origin, environment)
    if (!base) return ''
    return parsed.href
  } catch {
    return ''
  }
}

export async function fetchManifestFromUrl(
  rawUrl: string,
  environment: Environment,
  signal?: AbortSignal
): Promise<MetadataManifestV1> {
  const safeUrl = normalizeManifestUrl(rawUrl, environment)
  if (!safeUrl) {
    throw new Error(
      'Enter an HTTPS manifest URL without credentials or fragments (HTTP loopback allowed outside PROD).'
    )
  }
  const timeout = AbortSignal.timeout(15_000)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  const response = await fetch(safeUrl, {
    method: 'GET',
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    signal: combined
  })
  if (!response.ok) {
    throw new Error(`Manifest URL returned HTTP ${response.status}.`)
  }
  const contentLength = response.headers.get('content-length')
  if (contentLength && Number(contentLength) > MAX_MANIFEST_BYTES) {
    throw new Error(`Manifest exceeds ${MAX_MANIFEST_BYTES} bytes.`)
  }
  const bytes = await response.arrayBuffer()
  if (bytes.byteLength > MAX_MANIFEST_BYTES) {
    throw new Error(`Manifest exceeds ${MAX_MANIFEST_BYTES} bytes.`)
  }
  const text = new TextDecoder().decode(bytes)
  return parseMetadataManifestText(text)
}

export async function refreshManifestFromUrl(params: {
  connectionId: string
  baseUrl: string
  environment: Environment
  url: string
  signal?: AbortSignal
}): Promise<MetadataManifestV1> {
  const manifest = await fetchManifestFromUrl(
    params.url,
    params.environment,
    params.signal
  )
  // Only replace the stored snapshot after full validation succeeds.
  setConnectionManifest(params.connectionId, {
    baseUrl: params.baseUrl,
    manifest,
    origin: 'url',
    sourceLocation: normalizeManifestUrl(params.url, params.environment),
    loadedAt: Date.now()
  })
  return manifest
}

const MANIFEST_CAPABILITIES: ProviderCapabilityDeclaration[] = [
  {
    operation: 'agentDetail',
    sourceKind: 'manifest',
    supported: true,
    requiresConfiguration: true,
    description: 'Reads Agent design fields from bound Manifest v1 JSON.'
  },
  {
    operation: 'teamDetail',
    sourceKind: 'manifest',
    supported: true,
    requiresConfiguration: true,
    description: 'Reads Team design fields from bound Manifest v1 JSON.'
  },
  {
    operation: 'workflowDetail',
    sourceKind: 'manifest',
    supported: true,
    requiresConfiguration: true,
    description: 'Reads Workflow step tree from bound Manifest v1 JSON.'
  },
  {
    operation: 'workflowReferences',
    sourceKind: 'manifest',
    supported: true,
    requiresConfiguration: true,
    description: 'Computes Workflow references from bound Manifest v1 JSON.'
  },
  {
    operation: 'skillsCatalog',
    sourceKind: 'manifest',
    supported: true,
    requiresConfiguration: true,
    description: 'Reads Skills catalog from bound Manifest v1 JSON.'
  },
  {
    operation: 'revision',
    sourceKind: 'manifest',
    supported: true,
    requiresConfiguration: true,
    description: 'Reads deployment revision & counts from bound Manifest v1 JSON.'
  }
]

export class ManifestProvider implements MetadataProvider {
  readonly id = 'manifest-v1'
  readonly kind = 'manifest' as const
  readonly label = 'Metadata Manifest v1'

  getCapabilities(): ProviderCapabilityDeclaration[] {
    return MANIFEST_CAPABILITIES
  }

  async read<K extends ProviderOperation>(
    operation: K,
    scope: ProviderScope,
    input: ProviderOperationInput[K]
  ): Promise<ProviderResult<ProviderOperationData[K]>> {
    const storeState = useProviderStore.getState()
    const stored = getConnectionManifest(scope.connectionId, scope.baseUrl)
    const binding = storeState.bindingsByConnection[scope.connectionId]
    const verified = storeState.verifiedDeploymentByScope[scope.scopeKey]

    const match = evaluateManifestMatch(
      stored?.manifest,
      binding?.deploymentId,
      verified
    )

    if (!stored) {
      return makeProviderResult({
        status: 'notConfigured',
        sourceKind: 'manifest',
        providerId: this.id,
        providerLabel: this.label,
        coverage: 'unknown',
        matchStatus: 'missing',
        reason: match.reason,
        reasonCode: 'not_configured',
        retryable: false,
        evidence: { source: 'Manifest v1 store' }
      })
    }

    const { manifest } = stored
    if (binding?.deploymentId && manifest.deployment_id !== binding.deploymentId) {
      return makeProviderResult({
        status: 'error',
        sourceKind: 'manifest',
        providerId: this.id,
        providerLabel: this.label,
        coverage: 'unknown',
        matchStatus: 'outdated',
        reason: match.reason,
        reasonCode: 'deployment_mismatch',
        retryable: false,
        evidence: {
          source: `Manifest v${manifest.schema_version} (${manifest.deployment_id})`,
          basis: match.status
        }
      })
    }

    const provenanceNote =
      match.status === 'matched'
        ? `Matched ${manifest.deployment_id}@${manifest.revision}`
        : match.status === 'outdated'
          ? `Outdated (${manifest.revision}) — inspect separately`
          : `Unverified design reference (${manifest.deployment_id}@${manifest.revision})`

    switch (operation) {
      case 'agentDetail': {
        const { id } = input as ProviderOperationInput['agentDetail']
        if (manifest.agents === undefined) {
          return makeProviderResult({
            status: 'unknown',
            sourceKind: 'manifest',
            providerId: this.id,
            providerLabel: this.label,
            coverage: 'unknown',
            matchStatus: match.status,
            reason: `Manifest omits the "agents" collection (${provenanceNote}).`,
            reasonCode: 'partial_coverage',
            retryable: false,
            evidence: { source: provenanceNote }
          })
        }
        const entry = manifest.agents.find((agent) => agent.id === id)
        if (!entry) {
          return makeProviderResult({
            status: 'unknown',
            sourceKind: 'manifest',
            providerId: this.id,
            providerLabel: this.label,
            coverage: 'complete',
            matchStatus: match.status,
            reason: `Agent "${id}" is not listed in the loaded manifest (${provenanceNote}).`,
            reasonCode: 'not_found',
            retryable: false,
            evidence: { source: provenanceNote }
          })
        }
        return makeProviderResult({
          status: 'available',
          data: manifestAgentToDefinition(manifest, entry) as ProviderOperationData[K],
          sourceKind: 'manifest',
          providerId: this.id,
          providerLabel: this.label,
          coverage: manifest.skills === undefined ? 'partial' : 'complete',
          matchStatus: match.status,
          reason: provenanceNote,
          reasonCode: 'ok',
          evidence: { source: provenanceNote, basis: `generated_at ${manifest.generated_at}` }
        })
      }

      case 'teamDetail': {
        const { id } = input as ProviderOperationInput['teamDetail']
        if (manifest.teams === undefined) {
          return makeProviderResult({
            status: 'unknown',
            sourceKind: 'manifest',
            providerId: this.id,
            providerLabel: this.label,
            coverage: 'unknown',
            matchStatus: match.status,
            reason: `Manifest omits the "teams" collection (${provenanceNote}).`,
            reasonCode: 'partial_coverage',
            retryable: false,
            evidence: { source: provenanceNote }
          })
        }
        const entry = manifest.teams.find((team) => team.id === id)
        if (!entry) {
          return makeProviderResult({
            status: 'unknown',
            sourceKind: 'manifest',
            providerId: this.id,
            providerLabel: this.label,
            coverage: 'complete',
            matchStatus: match.status,
            reason: `Team "${id}" is not listed in the loaded manifest (${provenanceNote}).`,
            reasonCode: 'not_found',
            retryable: false,
            evidence: { source: provenanceNote }
          })
        }
        return makeProviderResult({
          status: 'available',
          data: manifestTeamToDefinition(manifest, entry) as ProviderOperationData[K],
          sourceKind: 'manifest',
          providerId: this.id,
          providerLabel: this.label,
          coverage: entry.members === undefined ? 'partial' : 'complete',
          matchStatus: match.status,
          reason: provenanceNote,
          reasonCode: 'ok',
          evidence: { source: provenanceNote, basis: `generated_at ${manifest.generated_at}` }
        })
      }

      case 'workflowDetail': {
        const { id } = input as ProviderOperationInput['workflowDetail']
        if (manifest.workflows === undefined) {
          return makeProviderResult({
            status: 'unknown',
            sourceKind: 'manifest',
            providerId: this.id,
            providerLabel: this.label,
            coverage: 'unknown',
            matchStatus: match.status,
            reason: `Manifest omits the "workflows" collection (${provenanceNote}).`,
            reasonCode: 'partial_coverage',
            retryable: false,
            evidence: { source: provenanceNote }
          })
        }
        const entry = manifest.workflows.find((workflow) => workflow.id === id)
        if (!entry) {
          return makeProviderResult({
            status: 'unknown',
            sourceKind: 'manifest',
            providerId: this.id,
            providerLabel: this.label,
            coverage: 'complete',
            matchStatus: match.status,
            reason: `Workflow "${id}" is not listed in the loaded manifest (${provenanceNote}).`,
            reasonCode: 'not_found',
            retryable: false,
            evidence: { source: provenanceNote }
          })
        }
        return makeProviderResult({
          status: 'available',
          data: manifestWorkflowToDefinition(manifest, entry) as ProviderOperationData[K],
          sourceKind: 'manifest',
          providerId: this.id,
          providerLabel: this.label,
          coverage: 'complete',
          matchStatus: match.status,
          reason: provenanceNote,
          reasonCode: 'ok',
          evidence: { source: provenanceNote, basis: `generated_at ${manifest.generated_at}` }
        })
      }

      case 'workflowReferences': {
        const { kind, id } = input as ProviderOperationInput['workflowReferences']
        if (manifest.workflows === undefined) {
          return makeProviderResult({
            status: 'unknown',
            sourceKind: 'manifest',
            providerId: this.id,
            providerLabel: this.label,
            coverage: 'unknown',
            matchStatus: match.status,
            reason: `Manifest omits "workflows"; workflow references cannot be checked (${provenanceNote}).`,
            reasonCode: 'partial_coverage',
            retryable: false,
            evidence: { source: provenanceNote }
          })
        }
        const items = manifest.workflows.flatMap((workflow) => {
          const inspection = collectWorkflowReferences(workflow.steps, kind, id)
          if (!inspection.matchPaths.length) return []
          return [
            {
              id: workflow.id,
              name: workflow.name || workflow.id,
              matchPaths: inspection.matchPaths
            }
          ]
        })
        const payload: WorkflowReferenceResult = {
          items,
          checkedCount: manifest.workflows.length,
          totalCount: manifest.workflows.length,
          failureCount: 0,
          unresolvedStepCount: 0,
          listTruncated: false,
          failures: []
        }
        return makeProviderResult({
          status: 'available',
          data: payload as ProviderOperationData[K],
          sourceKind: 'manifest',
          providerId: this.id,
          providerLabel: this.label,
          coverage: 'complete',
          matchStatus: match.status,
          reason: `Checked ${manifest.workflows.length} workflow definitions in manifest (${provenanceNote}).`,
          reasonCode: 'ok',
          evidence: {
            source: provenanceNote,
            checkedCount: manifest.workflows.length,
            totalCount: manifest.workflows.length
          }
        })
      }

      case 'skillsCatalog': {
        const catalog = manifestToSkillCatalog(manifest)
        if (!catalog) {
          return makeProviderResult({
            status: 'unknown',
            sourceKind: 'manifest',
            providerId: this.id,
            providerLabel: this.label,
            coverage: 'unknown',
            matchStatus: match.status,
            reason: `Manifest omits the "skills" collection (${provenanceNote}).`,
            reasonCode: 'partial_coverage',
            retryable: false,
            evidence: { source: provenanceNote }
          })
        }
        return makeProviderResult({
          status: 'available',
          data: catalog as ProviderOperationData[K],
          sourceKind: 'manifest',
          providerId: this.id,
          providerLabel: this.label,
          coverage: manifest.agents === undefined ? 'partial' : 'complete',
          matchStatus: match.status,
          reason: `Loaded ${catalog.skills.length} skills from manifest (${provenanceNote}).`,
          reasonCode: 'ok',
          evidence: { source: provenanceNote }
        })
      }

      case 'revision': {
        return makeProviderResult({
          status: 'available',
          data: {
            revision: manifest.revision,
            agents: manifest.agents?.length,
            teams: manifest.teams?.length,
            workflows: manifest.workflows?.length ?? 0
          } as ProviderOperationData[K],
          sourceKind: 'manifest',
          providerId: this.id,
          providerLabel: this.label,
          coverage:
            manifest.agents !== undefined &&
            manifest.teams !== undefined &&
            manifest.workflows !== undefined
              ? 'complete'
              : 'partial',
          matchStatus: match.status,
          reason: provenanceNote,
          reasonCode: 'ok',
          evidence: {
            source: provenanceNote,
            basis: `generated_at ${manifest.generated_at}`
          }
        })
      }

      default:
        return makeProviderResult({
          status: 'unsupported',
          sourceKind: 'manifest',
          providerId: this.id,
          providerLabel: this.label,
          coverage: 'unknown',
          matchStatus: match.status,
          reason: `Manifest provider does not handle "${operation}".`,
          reasonCode: 'unsupported',
          retryable: false
        })
    }
  }
}

export const manifestProvider = new ManifestProvider()
