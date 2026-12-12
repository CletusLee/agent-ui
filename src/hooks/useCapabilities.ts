import { useMemo } from 'react'
import { useStore } from '@/store'
import { describeAccess } from '@/control/capabilities'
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
  return useMemo(
    () => describeAccess(evidence, enabled ?? [], visibility),
    [evidence, enabled, visibility]
  )
}
