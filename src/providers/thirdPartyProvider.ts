import {
  validateMetadataManifest,
  type MetadataManifestV1
} from './manifestSchema'
import { setConnectionManifest } from './store'
import { workItemsProvider } from './workItemsProvider'
import type {
  MetadataProvider,
  ProviderCapabilityDeclaration,
  ProviderOperation,
  ProviderOperationData,
  ProviderOperationInput,
  ProviderResult,
  ProviderScope
} from './types'

export async function loadManifestFromGitProvider(params: {
  connectionId: string
  baseUrl: string
  source: 'github' | 'gitlab'
  target: string
  path: string
  ref?: string
  signal?: AbortSignal
}): Promise<MetadataManifestV1> {
  const origin =
    typeof window === 'undefined' ? 'http://localhost' : window.location.origin
  const url = new URL('/api/providers/manifest', origin)
  url.searchParams.set('source', params.source)
  url.searchParams.set('target', params.target.trim())
  url.searchParams.set('path', params.path.trim())
  if (params.ref?.trim()) url.searchParams.set('ref', params.ref.trim())

  const timeout = AbortSignal.timeout(15_000)
  const combined = params.signal
    ? AbortSignal.any([params.signal, timeout])
    : timeout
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
    const detail =
      typeof payload?.detail === 'string'
        ? payload.detail
        : `${params.source} manifest provider returned HTTP ${response.status}.`
    throw new Error(detail)
  }
  const manifest = validateMetadataManifest(payload)
  setConnectionManifest(params.connectionId, {
    baseUrl: params.baseUrl,
    manifest,
    origin: params.source,
    sourceLocation: `${params.source}:${params.target}:${params.path}@${params.ref || 'main'}`,
    loadedAt: Date.now()
  })
  return manifest
}

/**
 * Reusable third-party adapter façade (GitHub, GitLab, Jira) implementing the
 * unified MetadataProvider interface without touching AgentOS or UI workspaces.
 */
export class ThirdPartyProvider implements MetadataProvider {
  readonly id = 'third-party-provider'
  readonly kind = 'provider' as const
  readonly label = 'Third-Party Provider (GitHub / GitLab / Jira)'

  getCapabilities(_scope: ProviderScope): ProviderCapabilityDeclaration[] {
    void _scope
    return workItemsProvider.getCapabilities()
  }

  read<K extends ProviderOperation>(
    operation: K,
    scope: ProviderScope,
    input: ProviderOperationInput[K],
    signal?: AbortSignal
  ): Promise<ProviderResult<ProviderOperationData[K]>> {
    return workItemsProvider.read(operation, scope, input, signal)
  }
}

export const thirdPartyProvider = new ThirdPartyProvider()
