import {
  commitConnections,
  previousResource,
  resetEvidence,
  useStore
} from '@/store'
import {
  type Capability,
  type Evidence,
  describeAccess,
  databaseScopedReads,
  databaseEvidenceKey,
  evidenceForDatabase,
  evidenceFor,
  operation
} from './capabilities'
import type { Connection } from './connections'

export const directOptions: RequestInit = {
  credentials: 'omit',
  redirect: 'error',
  cache: 'no-store',
  referrerPolicy: 'no-referrer'
}

export function requestOptionsFor(profile: Connection): RequestInit {
  if (profile.managed) {
    return {
      ...directOptions,
      credentials: 'same-origin'
    }
  }
  return directOptions
}

function readManagedCsrfCookie(): string | null {
  if (typeof document === 'undefined') return null
  for (const part of document.cookie.split(';')) {
    const idx = part.indexOf('=')
    if (idx < 0) continue
    if (part.slice(0, idx).trim() === 'cp_csrf') {
      return decodeURIComponent(part.slice(idx + 1).trim())
    }
  }
  return null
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
  const method = (init.method ?? 'GET').toUpperCase()
  if (profile.managed) {
    headers.delete('Authorization')
    if (profile.tenantId && !headers.has('X-Tenant-Id')) {
      headers.set('X-Tenant-Id', profile.tenantId)
    }
    if (method !== 'GET' && method !== 'HEAD') {
      const csrf = readManagedCsrfCookie()
      if (csrf && !headers.has('X-CSRF-Token')) headers.set('X-CSRF-Token', csrf)
    }
  } else if (isPublic) {
    headers.delete('Authorization')
  } else if (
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
  const key = operation(method, path)
  if (method === 'POST' && state.blockedRuns.has(path))
    throw new Error(state.blockedRuns.get(path))
  const access = describeAccess(
    evidenceForDatabase(state.evidence, url.searchParams.get('db_id') ?? '', state.databaseEvidence),
    profile.extensions ?? [],
    'automatic'
  )
  if ((key && !access.allowed(key)) || (!key && path.startsWith('/factory/'))) {
    throw new Error(key ? access.reason(key) : 'Unknown optional operation.')
  }
  if (profile.managed && key && state.evidence[key]?.status === 'restricted' && state.evidence[key]?.source === 'Managed RBAC') {
    throw new Error(state.evidence[key]!.reason)
  }
  const options = { ...init, ...requestOptionsFor(profile), headers }
  if (method === 'GET' && key) {
    return sharedRead(
      state.evidenceScope.signal,
      profile,
      url,
      options,
      signal,
      key
    )
  }
  // Never pool or replay writes, or buffer a streaming response.
  const response = await fetch(url, { ...options, signal }).catch((error) => {
    if (key && !signal.aborted)
      publish(state.evidenceScope.signal, key, {
        status: 'error',
        source: 'User action',
        time: Date.now(),
        reason: 'Request failed. Check the result before submitting again.'
      })
    throw error
  })
  signal.throwIfAborted()
  if (response.status === 401 && !isPublic) {
    invalidateToken(profile, path === '/config' ? 'config' : 'resource')
    signal.throwIfAborted()
  }
  // Never pass an arbitrary server error body or status text to a toast or log.
  if (key) {
    const body = response.ok
      ? undefined
      : await response.json().catch(() => undefined)
    signal.throwIfAborted()
    const evidence = evidenceFor(
      key,
      response.status,
      body,
      response.headers.get('Allow'),
      useStore.getState().evidenceVersion
    )
    if (
      !state.evidenceScope.signal.aborted &&
      (key === 'agentRun' || key === 'teamRun' || key === 'workflowRun') &&
      (evidence?.status === 'restricted' ||
        evidence?.status === 'notConfigured')
    ) {
      // Never extend a denial for one component to the rest of its directory.
      useStore.setState((current) => ({
        blockedRuns: new Map(current.blockedRuns).set(
          path,
          evidence.reason + ' Re-check in System → Capabilities.'
        )
      }))
    }
    publish(state.evidenceScope.signal, key, evidence)
  }
  if (!response.ok) {
    return new Response(null, { status: response.status })
  }
  return response
}

function publish(scope: AbortSignal, key: Capability, result?: Evidence, dbScope?: string) {
  if (scope.aborted) return
  useStore.setState((state) => {
    const targetDb = result?.dbScope ?? dbScope
    if (targetDb === undefined) return { evidence: { ...state.evidence, [key]: result } }
    const databaseEvidence = new Map(state.databaseEvidence)
    if (result) databaseEvidence.set(databaseEvidenceKey(key, targetDb), result)
    else databaseEvidence.delete(databaseEvidenceKey(key, targetDb))
    return { evidence: { ...state.evidence, [key]: result }, databaseEvidence }
  })
}

// An explicit retry clears only Queue evidence; it never resets other sources.
export function recheckQueue() {
  useStore.setState((state) => {
    const evidence = { ...state.evidence }
    if (evidence.queue?.status === 'notConfigured') delete evidence.queue
    if (evidence.jobs?.status === 'notConfigured' && evidence.jobs.reason === 'Enable a durable queue in AgentOS.') delete evidence.jobs
    return { evidence }
  })
}

export function recheckCapability(key: Capability) {
  useStore.setState((state) => {
    const evidence = { ...state.evidence }
    const databaseEvidence = new Map(state.databaseEvidence)
    const db = typeof window === 'undefined' ? '' : new URL(window.location.href).searchParams.get('db_id') ?? ''
    if (databaseScopedReads.includes(key)) {
      databaseEvidence.delete(databaseEvidenceKey(key, db))
      if (evidence[key]?.dbScope === db && evidence[key]?.status === 'notConfigured') delete evidence[key]
    } else if (evidence[key]?.status === 'notConfigured') delete evidence[key]
    return { evidence, databaseEvidence }
  })
}

export function recordRunResult(
  scope: AbortSignal,
  key: 'agentRun' | 'teamRun' | 'workflowRun',
  success: boolean
) {
  publish(scope, key, {
    status: success ? 'available' : 'error',
    time: Date.now(),
    source: 'Run stream',
    reason: success
      ? 'Run completed.'
      : 'Run reported an error. Check the run before submitting again.'
  })
}

// Knowledge search is a user-initiated POST read. Record its result only after
// the workspace validates the returned page, without keeping the query.
export function recordKnowledgeSearchResult(scope: AbortSignal, valid: boolean) {
  publish(scope, 'knowledgeSearch', {
    status: valid ? 'available' : 'error',
    time: Date.now(),
    source: 'User search',
    reason: valid ? 'Search succeeded.' : 'Unexpected search response format.'
  })
}

type Flight = {
  controller: AbortController
  subscribers: number
  promise: Promise<Response>
}
// Nothing is cached after settlement. Scope changes discard both credentials
// and in-flight results. Distinct DBs, filters and resource IDs never coalesce.
const flights = new WeakMap<AbortSignal, Map<string, Flight>>()
const connectivityFlights = new WeakMap<AbortSignal, Promise<boolean>>()
const reachabilityGeneration = new WeakMap<AbortSignal, number>()

function markReachable(scope: AbortSignal) {
  if (scope.aborted || useStore.getState().evidenceScope.signal !== scope) return
  reachabilityGeneration.set(scope, (reachabilityGeneration.get(scope) ?? 0) + 1)
  if (useStore.getState().agentOSOffline) useStore.setState({ agentOSOffline: false })
}

// A failed optional source alone is not evidence that the whole server is down.
// Share a public health check and disregard it if a newer request reached AgentOS.
function checkConnectivity(scope: AbortSignal, profile: Connection): Promise<boolean> {
  const pending = connectivityFlights.get(scope)
  if (pending) return pending
  const generation = reachabilityGeneration.get(scope) ?? 0
  const signal = AbortSignal.any([scope, AbortSignal.timeout(5000)])
  const promise = fetch(profile.baseUrl + '/health', { ...requestOptionsFor(profile), signal })
    .then(() => true, () => false)
    .then((reachable) => {
      if (!scope.aborted && useStore.getState().evidenceScope.signal === scope &&
          (reachabilityGeneration.get(scope) ?? 0) === generation) {
        useStore.setState({ agentOSOffline: !reachable })
      }
      return reachable
    }).finally(() => connectivityFlights.delete(scope))
  connectivityFlights.set(scope, promise)
  return promise
}

export function recheckAgentOSConnectivity() {
  const state = useStore.getState()
  const profile = state.connections.find((row) => row.id === state.activeId)
  if (profile && state.isEndpointActive) void checkConnectivity(state.evidenceScope.signal, profile)
}

async function sharedRead(
  scope: AbortSignal,
  profile: Connection,
  url: URL,
  options: RequestInit,
  caller: AbortSignal,
  key: Capability
) {
  const pool = flights.get(scope) ?? new Map<string, Flight>()
  flights.set(scope, pool)
  let flight = pool.get(url.href)
  if (!flight || flight.controller.signal.aborted) {
    const controller = new AbortController()
    const signal = AbortSignal.any([
      scope,
      controller.signal,
      AbortSignal.timeout(15000)
    ])
    const next: Flight = { controller, subscribers: 0, promise: undefined as unknown as Promise<Response> }
    next.promise = read(scope, profile, url, options, signal, key, () => next.subscribers > 0).finally(
      () => {
        if (pool.get(url.href)?.controller === controller) pool.delete(url.href)
      }
    )
    flight = next
    pool.set(url.href, flight)
  }
  const current = flight
  current.subscribers++
  return new Promise<Response>((resolve, reject) => {
    const cancel = () => {
      if (--current.subscribers === 0) {
        // A React remount can subscribe again in the same turn. Keep the
        // shared request alive until then instead of sending a duplicate GET.
        setTimeout(() => {
          if (current.subscribers === 0) current.controller.abort(caller.reason)
        }, 0)
      }
      reject(caller.reason)
    }
    if (caller.aborted) return cancel()
    caller.addEventListener('abort', cancel, { once: true })
    current.promise
      .then((response) => {
        if (!caller.aborted) resolve(response.clone())
      }, reject)
      .finally(() => caller.removeEventListener('abort', cancel))
  })
}

async function read(
  scope: AbortSignal,
  profile: Connection,
  url: URL,
  options: RequestInit,
  signal: AbortSignal,
  key: Capability,
  hasSubscribers: () => boolean
) {
  const dbScope = databaseScopedReads.includes(key) ? url.searchParams.get('db_id') ?? '' : undefined
  const previousState = useStore.getState()
  const previous = evidenceForDatabase(previousState.evidence, dbScope ?? '', previousState.databaseEvidence)[key]
  const checking: Evidence = {
    status: 'checking',
    source: 'Workspace read',
    reason: 'Reading from AgentOS.',
    dbScope,
    time: Date.now()
  }
  publish(scope, key, checking)
  const finish = (result?: Evidence) => {
    // The inspector reports the last selected scope. A slower resource read
    // must not override a newer result for the same operation.
    if (useStore.getState().evidence[key] === checking)
      publish(scope, key, result && { ...result, dbScope }, dbScope)
  }
  try {
    const response = await fetch(url, { ...options, signal })
    signal.throwIfAborted()
    if (!hasSubscribers()) throw new DOMException('No active readers', 'AbortError')
    markReachable(scope)
    if (response.status === 401 && key !== 'health' && key !== 'info') {
      invalidateToken(profile, key === 'config' ? 'config' : 'resource')
      signal.throwIfAborted()
    }
    const bytes = await response.arrayBuffer()
    signal.throwIfAborted()
    if (!hasSubscribers()) throw new DOMException('No active readers', 'AbortError')
    let body: unknown
    try {
      body = JSON.parse(new TextDecoder().decode(bytes))
    } catch {
      /* invalid JSON */
    }
    const evidence = evidenceFor(
      key,
      response.status,
      body,
      response.headers.get('Allow'),
      useStore.getState().evidenceVersion
    )
    if (key === 'config' && evidence?.status === 'available' &&
        !scope.aborted && useStore.getState().evidence[key] === checking &&
        body && typeof body === 'object' && !Array.isArray(body)) {
      useStore.setState({configuredModels: Array.isArray((body as Record<string, unknown>).available_models)})
    }
    if (key === 'info' && evidence?.status === 'available') {
      const version = (body as { agno_version?: unknown }).agno_version
      const last = useStore.getState().evidenceVersion
      if (
        typeof version === 'string' &&
        /^[\w.+-]{1,48}$/.test(version) &&
        !version.includes(profile.token || '\0')
      ) {
        if (last && version !== last) {
          resetEvidence(version)
          publish(useStore.getState().evidenceScope.signal, key, evidence)
        } else if (!last) useStore.setState({ evidenceVersion: version })
      }
    }
    finish(evidence ?? (previous?.status === 'checking' ? undefined : previous))
    if (!response.ok) return new Response(null, { status: response.status })
    return new Response([204, 205].includes(response.status) ? null : bytes, {
      status: response.status,
      headers: response.headers
    })
  } catch (error) {
    if ((!hasSubscribers() || signal.aborted) && signal.reason?.name !== 'TimeoutError') {
      finish(previous?.status === 'checking' ? undefined : previous)
    } else {
      finish(evidenceFor(key))
      if (!scope.aborted) void checkConnectivity(scope, profile)
    }
    throw error
  }
}
