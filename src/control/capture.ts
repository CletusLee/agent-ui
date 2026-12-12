import {
  getAgentOSConfigSummaryAPI,
  getAgentRuntimeDetailsAPI,
  getTeamRuntimeDetailsAPI,
  getWorkflowRuntimeSourceAPI
} from '@/api/os'
import type { Connection } from './connections'
import {
  containsToken,
  visibleComponents,
  keyOf,
  projectEntry,
  type Scope,
  type Snapshot
} from './configDiff'

const readers = {
  agents: getAgentRuntimeDetailsAPI,
  teams: getTeamRuntimeDetailsAPI,
  workflows: getWorkflowRuntimeSourceAPI
}

export async function capture(
  row: Connection,
  scope: Scope,
  signal: AbortSignal
): Promise<Snapshot> {
  const { baseUrl, token, id, name, environment, revision } = row
  const config = await getAgentOSConfigSummaryAPI(baseUrl, token, signal)
  const { components, gaps, incomplete } = visibleComponents(
    config,
    scope,
    token
  )
  const entries: Snapshot['entries'] = []
  let next = 0
  async function worker() {
    while (next < components.length) {
      signal.throwIfAborted()
      const i = next++
      const c = components[i]
      try {
        const raw = await readers[c.kind](baseUrl, c.id, token, signal)
        entries[i] = projectEntry(c, raw, config)
      } catch (error) {
        signal.throwIfAborted()
        const status =
          error instanceof Error &&
          error.message.match(/\b(403|404|5\d\d|timed out|not found)\b/i)?.[0]
        entries[i] = {
          ...c,
          edges: [],
          gap: 'Detail unavailable' + (status ? ' · ' + status : '')
        }
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(4, components.length) }, worker)
  )
  signal.throwIfAborted()
  const covered = new Set(entries.map(keyOf))
  if (entries.some((e) => e.edges.some((edge) => !covered.has(edge.target))))
    gaps.push('References beyond visible scope')
  if (entries.some((e) => e.gap)) gaps.push('Some details incomplete')
  const snapshot = {
    id,
    name,
    environment,
    revision,
    time: Date.now(),
    scope,
    gaps,
    incomplete,
    entries
  }
  if (containsToken(snapshot, token)) throw Error('Unsafe response')
  return snapshot
}
