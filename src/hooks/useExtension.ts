import { useCapabilities } from './useCapabilities'
import type { Extension } from '@/control/connections'

const definitions = {
  agents: 'factoryAgents',
  teams: 'factoryTeams',
  workflows: 'factoryWorkflows'
} as const

export function useExtension(key: Extension) {
  const caps = useCapabilities()
  return caps.allowed(
    key === 'agents' || key === 'teams' || key === 'workflows'
      ? definitions[key]
      : key
  )
}
