import { commitConnections, previousResource, useStore } from '@/store'
import type { Connection } from './connections'

export const directOptions: RequestInit = {
  credentials: 'omit',
  redirect: 'error',
  cache: 'no-store',
  referrerPolicy: 'no-referrer'
}

export function invalidateToken(
  snapshot: Connection,
  source: 'config' | 'resource'
) {
  const { connections, activeId, selectedId } = useStore.getState()
  const index = connections.findIndex(
    (row) =>
      row.id === snapshot.id &&
      row.baseUrl === snapshot.baseUrl &&
      row.revision === snapshot.revision
  )
  if (index < 0) return
  const rows = [...connections]
  const { health, info } = rows[index].checks
  rows[index] = {
    ...rows[index],
    token: '',
    revision: snapshot.revision + 1,
    checks: {
      health: health?.pending ? undefined : health,
      info: info?.pending ? undefined : info,
      // A resource rejection revokes access without inventing a /config probe.
      config:
        source === 'config'
          ? { label: 'Token rejected', status: 401, time: Date.now() }
          : { label: 'Token rejected' }
    }
  }
  commitConnections(rows, activeId, selectedId)
}

// All workspace requests, including streamed POSTs, belong to one activation.
// Explicit tests of an inactive profile use their own short-lived controller.
export async function workspaceFetch(
  input: RequestInfo | URL,
  init: RequestInit = {}
) {
  const state = useStore.getState()
  const profile = state.connections.find((row) => row.id === state.activeId)
  const url = new URL(input instanceof Request ? input.url : input.toString())
  const headers = new Headers(init.headers)
  if (
    !profile ||
    !state.isEndpointActive ||
    previousResource(state.cursorScope) ||
    state.routeFence !== null ||
    state.blockedView !== null ||
    !url.href.startsWith(profile.baseUrl + '/')
  ) {
    throw new DOMException('Inactive AgentOS target', 'AbortError')
  }
  const path = url.href.slice(profile.baseUrl.length).split('?')[0]
  const isPublic = path === '/health' || path === '/info'
  if (isPublic) headers.delete('Authorization')
  else if (
    profile.anonymous && !profile.token
      ? headers.has('Authorization')
      : !profile.token ||
        headers.get('Authorization') !== 'Bearer ' + profile.token
  ) {
    throw new DOMException('AgentOS credentials changed', 'AbortError')
  }
  const signal = init.signal
    ? AbortSignal.any([state.scope.signal, init.signal])
    : state.scope.signal
  signal.throwIfAborted()
  const response = await fetch(url, {
    ...init,
    ...directOptions,
    headers,
    signal
  })
  signal.throwIfAborted()
  if (response.status === 401 && !isPublic) {
    invalidateToken(profile, path === '/config' ? 'config' : 'resource')
    signal.throwIfAborted()
  }
  // Never pass an arbitrary server error body or status text to a toast or log.
  if (!response.ok) {
    return new Response(null, { status: response.status })
  }
  return response
}
