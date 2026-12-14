import { useMemo } from 'react'
import { useStore } from '@/store'
import { describeAccess, evidenceForDatabase } from '@/control/capabilities'
import { useSearchParams } from 'next/navigation'
import type { Capability } from '@/control/capabilities'
import type { Extension } from '@/control/connections'
import { APIRoutes } from '@/api/routes'
import {
  CATEGORY_TO_EXTENSION,
  resolveSourcePreferences
} from '@/providers/scope'
import { useProviderStore } from '@/providers/store'
import type { ProviderCategory } from '@/providers/types'

export function useRunRestriction(
  kind: 'agent' | 'team' | 'workflow',
  id?: string | null
) {
  const path = !id
    ? ''
    : kind === 'workflow'
      ? APIRoutes.CreateWorkflowRun('', id)
      : kind === 'team'
        ? APIRoutes.TeamRun('', id)
        : APIRoutes.AgentRun('').replace('{agent_id}', encodeURIComponent(id))
  return useStore((state) => state.blockedRuns.get(path))
}

export function useCapabilities({ unscoped = false }: { unscoped?: boolean } = {}) {
  const evidence = useStore((state) => state.evidence)
  const databaseEvidence = useStore((state) => state.databaseEvidence)
  const db = useSearchParams().get('db_id') ?? ''
  const active = useStore((state) =>
    state.isEndpointActive
      ? state.connections.find((row) => row.id === state.activeId)
      : undefined
  )
  const enabled = active?.extensions
  const providerOverrides = useProviderStore((state) =>
    active ? state.preferencesByConnection[active.id] : undefined
  )
  const visibility = useStore((state) => state.visibility)
  const configuredModels = useStore(
    (state) => state.isEndpointActive && state.configuredModels
  )
  const effectiveEnabled = useMemo(() => {
    const prefs = resolveSourcePreferences(enabled ?? [], providerOverrides)
    const set = new Set<Extension>(enabled ?? [])
    for (const [category, mode] of Object.entries(prefs) as Array<
      [ProviderCategory, string]
    >) {
      const ext = CATEGORY_TO_EXTENSION[category]
      if (mode === 'manifest' || mode === 'provider') {
        set.add(ext)
      } else if (mode === 'native') {
        set.delete(ext)
      }
    }
    return Array.from(set)
  }, [enabled, providerOverrides])

  return useMemo(() => {
    const access = describeAccess(unscoped ? evidence : evidenceForDatabase(evidence, db, databaseEvidence), effectiveEnabled, visibility)
    // The Models workspace also has a separate source in /config. A missing
    // /models endpoint must not hide a readable configuration summary.
    return {
      ...access,
      allowed: (key: Capability) =>
        (key === 'models' && configuredModels) || access.allowed(key),
      visible: (key: Capability) =>
        (key === 'models' && configuredModels) || access.visible(key)
    }
  }, [evidence, databaseEvidence, effectiveEnabled, visibility, configuredModels, db, unscoped])
}
