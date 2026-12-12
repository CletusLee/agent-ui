import { useMemo } from 'react'
import { useStore } from '@/store'
import { describeAccess } from '@/control/capabilities'
import type { Capability } from '@/control/capabilities'
import { APIRoutes } from '@/api/routes'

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

export function useCapabilities() {
  const evidence = useStore((state) => state.evidence)
  const enabled = useStore((state) =>
    state.isEndpointActive
      ? state.connections.find((row) => row.id === state.activeId)?.extensions
      : undefined
  )
  const visibility = useStore((state) => state.visibility)
  const configuredModels = useStore((state) => state.isEndpointActive && state.configuredModels)
  return useMemo(
    () => {
      const access = describeAccess(evidence, enabled ?? [], visibility)
      // The Models workspace also has a separate source in /config. A missing
      // /models endpoint must not hide a readable configuration summary.
      return {
        ...access,
        allowed: (key: Capability) => (key === 'models' && configuredModels) || access.allowed(key),
        visible: (key: Capability) => (key === 'models' && configuredModels) || access.visible(key)
      }
    },
    [evidence, enabled, visibility, configuredModels]
  )
}
