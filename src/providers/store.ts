import { create } from 'zustand'
import type { Extension } from '@/control/connections'
import type { MetadataManifestV1, VerifiedDeploymentRecord } from './manifestSchema'
import {
  CATEGORY_TO_EXTENSION,
  EXTENSION_TO_CATEGORY,
  resolveSourcePreferences
} from './scope'
import type {
  ProviderBinding,
  ProviderCategory,
  ProviderOperation,
  ProviderResult,
  ProviderSourceMode,
  SourcePreferences,
  WorkItemSummary
} from './types'

export type StoredManifestRecord = {
  baseUrl: string
  manifest: MetadataManifestV1
  origin: 'file' | 'url' | 'github' | 'gitlab'
  sourceLocation?: string
  loadedAt: number
}

export type StoredWorkItemsRecord = {
  baseUrl: string
  items: WorkItemSummary[]
  sourceLabel: string
  loadedAt: number
}

export type ProviderDiagnosticEntry = {
  operation: ProviderOperation
  status: ProviderResult<unknown>['status']
  sourceKind: ProviderResult<unknown>['sourceKind']
  providerId: string
  providerLabel: string
  coverage: ProviderResult<unknown>['coverage']
  checkedAt: number
  reason: string
  reasonCode: string
  matchStatus?: ProviderResult<unknown>['matchStatus']
  evidence?: ProviderResult<unknown>['evidence']
}

type PersistedConnectionConfig = {
  baseUrl: string
  preferences?: Partial<SourcePreferences>
  binding?: ProviderBinding
  manifest?: StoredManifestRecord
}

type ProviderStoreState = {
  preferencesByConnection: Record<string, Partial<SourcePreferences>>
  bindingsByConnection: Record<string, ProviderBinding>
  manifestsByConnection: Record<string, StoredManifestRecord>
  workItemsByConnection: Record<string, StoredWorkItemsRecord>
  verifiedDeploymentByScope: Record<string, VerifiedDeploymentRecord>
  diagnosticsByScope: Record<string, Partial<Record<ProviderOperation, ProviderDiagnosticEntry>>>
  hydrated: boolean
}

const PROVIDER_STORAGE_KEY = 'agent-ui:provider-config:v1'

function safeReadStorage(): Record<string, PersistedConnectionConfig> {
  try {
    if (typeof localStorage === 'undefined') return {}
    const raw = localStorage.getItem(PROVIDER_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      (parsed as { version?: unknown }).version !== 1 ||
      typeof (parsed as { connections?: unknown }).connections !== 'object'
    ) {
      return {}
    }
    return (parsed as { connections: Record<string, PersistedConnectionConfig> })
      .connections
  } catch {
    return {}
  }
}

function safeWriteStorage(state: ProviderStoreState) {
  try {
    if (typeof localStorage === 'undefined') return
    const connections: Record<string, PersistedConnectionConfig> = {}
    const ids = new Set([
      ...Object.keys(state.preferencesByConnection),
      ...Object.keys(state.bindingsByConnection),
      ...Object.keys(state.manifestsByConnection)
    ])
    for (const id of ids) {
      const manifest = state.manifestsByConnection[id]
      const binding = state.bindingsByConnection[id]
      const preferences = state.preferencesByConnection[id]
      const baseUrl = manifest?.baseUrl ?? ''
      connections[id] = {
        baseUrl,
        ...(preferences ? { preferences } : {}),
        ...(binding ? { binding } : {}),
        ...(manifest ? { manifest } : {})
      }
    }
    localStorage.setItem(
      PROVIDER_STORAGE_KEY,
      JSON.stringify({ version: 1, connections })
    )
  } catch {
    // Keep operating in memory when browser storage is blocked or full.
  }
}

export const useProviderStore = create<ProviderStoreState>()(() => ({
  preferencesByConnection: {},
  bindingsByConnection: {},
  manifestsByConnection: {},
  workItemsByConnection: {},
  verifiedDeploymentByScope: {},
  diagnosticsByScope: {},
  hydrated: false
}))

export function hydrateProviderStore() {
  if (useProviderStore.getState().hydrated) return
  const stored = safeReadStorage()
  const preferencesByConnection: Record<string, Partial<SourcePreferences>> = {}
  const bindingsByConnection: Record<string, ProviderBinding> = {}
  const manifestsByConnection: Record<string, StoredManifestRecord> = {}
  for (const [id, entry] of Object.entries(stored)) {
    if (!entry || typeof entry !== 'object') continue
    if (entry.preferences) preferencesByConnection[id] = entry.preferences
    if (entry.binding) bindingsByConnection[id] = entry.binding
    if (entry.manifest?.manifest) manifestsByConnection[id] = entry.manifest
  }
  useProviderStore.setState({
    preferencesByConnection,
    bindingsByConnection,
    manifestsByConnection,
    hydrated: true
  })
}

export function getConnectionSourcePreferences(
  connectionId: string,
  extensions: readonly Extension[] = []
): SourcePreferences {
  const overrides = useProviderStore.getState().preferencesByConnection[connectionId]
  return resolveSourcePreferences(extensions, overrides)
}

export function setConnectionCategorySource(
  connectionId: string,
  category: ProviderCategory,
  mode: ProviderSourceMode
) {
  useProviderStore.setState((state) => {
    const current = state.preferencesByConnection[connectionId] ?? {}
    const next: ProviderStoreState = {
      ...state,
      preferencesByConnection: {
        ...state.preferencesByConnection,
        [connectionId]: { ...current, [category]: mode }
      }
    }
    safeWriteStorage(next)
    return next
  })
}

export function syncPreferencesWithExtensions(
  connectionId: string,
  extensions: readonly Extension[]
) {
  useProviderStore.setState((state) => {
    const current = { ...(state.preferencesByConnection[connectionId] ?? {}) }
    for (const [ext, category] of Object.entries(EXTENSION_TO_CATEGORY) as Array<
      [Extension, ProviderCategory]
    >) {
      if (extensions.includes(ext)) {
        if (!current[category] || current[category] === 'native') {
          current[category] = 'legacy'
        }
      } else if (current[category] === 'legacy') {
        current[category] = 'native'
      }
    }
    const next: ProviderStoreState = {
      ...state,
      preferencesByConnection: {
        ...state.preferencesByConnection,
        [connectionId]: current
      }
    }
    safeWriteStorage(next)
    return next
  })
}

export function applyExtensionsFromPreferences(
  preferences: Partial<SourcePreferences>,
  existingExtensions: readonly Extension[] = []
): Extension[] {
  const set = new Set(existingExtensions)
  for (const [category, mode] of Object.entries(preferences) as Array<
    [ProviderCategory, ProviderSourceMode]
  >) {
    const ext = CATEGORY_TO_EXTENSION[category]
    if (mode === 'legacy') set.add(ext)
    else set.delete(ext)
  }
  return Array.from(set)
}

export function setConnectionProviderBinding(
  connectionId: string,
  binding: ProviderBinding
) {
  useProviderStore.setState((state) => {
    const next: ProviderStoreState = {
      ...state,
      bindingsByConnection: {
        ...state.bindingsByConnection,
        [connectionId]: binding
      }
    }
    safeWriteStorage(next)
    return next
  })
}

export function setConnectionManifest(
  connectionId: string,
  record: StoredManifestRecord
) {
  useProviderStore.setState((state) => {
    const next: ProviderStoreState = {
      ...state,
      manifestsByConnection: {
        ...state.manifestsByConnection,
        [connectionId]: record
      }
    }
    safeWriteStorage(next)
    return next
  })
}

export function removeConnectionManifest(connectionId: string) {
  useProviderStore.setState((state) => {
    const manifests = { ...state.manifestsByConnection }
    delete manifests[connectionId]
    const next: ProviderStoreState = {
      ...state,
      manifestsByConnection: manifests
    }
    safeWriteStorage(next)
    return next
  })
}

export function getConnectionManifest(
  connectionId: string,
  baseUrl: string
): StoredManifestRecord | undefined {
  const record = useProviderStore.getState().manifestsByConnection[connectionId]
  if (!record || record.baseUrl !== baseUrl) return undefined
  return record
}

export function setConnectionLocalWorkItems(
  connectionId: string,
  record: StoredWorkItemsRecord
) {
  useProviderStore.setState((state) => ({
    workItemsByConnection: {
      ...state.workItemsByConnection,
      [connectionId]: record
    }
  }))
}

export function removeConnectionLocalWorkItems(connectionId: string) {
  useProviderStore.setState((state) => {
    const next = { ...state.workItemsByConnection }
    delete next[connectionId]
    return { workItemsByConnection: next }
  })
}

export function recordVerifiedDeployment(
  scopeKey: string,
  record: VerifiedDeploymentRecord
) {
  useProviderStore.setState((state) => ({
    verifiedDeploymentByScope: {
      ...state.verifiedDeploymentByScope,
      [scopeKey]: {
        ...state.verifiedDeploymentByScope[scopeKey],
        ...record
      }
    }
  }))
}

export function recordProviderDiagnostic(
  scopeKey: string,
  operation: ProviderOperation,
  result: ProviderResult<unknown>
) {
  const entry: ProviderDiagnosticEntry = {
    operation,
    status: result.status,
    sourceKind: result.sourceKind,
    providerId: result.providerId,
    providerLabel: result.providerLabel,
    coverage: result.coverage,
    checkedAt: result.checkedAt,
    reason: result.reason,
    reasonCode: result.reasonCode,
    ...(result.matchStatus ? { matchStatus: result.matchStatus } : {}),
    ...(result.evidence ? { evidence: result.evidence } : {})
  }
  useProviderStore.setState((state) => ({
    diagnosticsByScope: {
      ...state.diagnosticsByScope,
      [scopeKey]: {
        ...(state.diagnosticsByScope[scopeKey] ?? {}),
        [operation]: entry
      }
    }
  }))
}

export function clearProviderScopeDiagnostics(scopeKey?: string) {
  if (!scopeKey) {
    useProviderStore.setState({
      diagnosticsByScope: {},
      verifiedDeploymentByScope: {}
    })
    return
  }
  useProviderStore.setState((state) => {
    const diagnostics = { ...state.diagnosticsByScope }
    delete diagnostics[scopeKey]
    const verified = { ...state.verifiedDeploymentByScope }
    delete verified[scopeKey]
    return {
      diagnosticsByScope: diagnostics,
      verifiedDeploymentByScope: verified
    }
  })
}

export function purgeConnectionProviderData(connectionId: string) {
  useProviderStore.setState((state) => {
    const preferencesByConnection = { ...state.preferencesByConnection }
    const bindingsByConnection = { ...state.bindingsByConnection }
    const manifestsByConnection = { ...state.manifestsByConnection }
    const workItemsByConnection = { ...state.workItemsByConnection }
    delete preferencesByConnection[connectionId]
    delete bindingsByConnection[connectionId]
    delete manifestsByConnection[connectionId]
    delete workItemsByConnection[connectionId]
    const next: ProviderStoreState = {
      ...state,
      preferencesByConnection,
      bindingsByConnection,
      manifestsByConnection,
      workItemsByConnection
    }
    safeWriteStorage(next)
    return next
  })
}
