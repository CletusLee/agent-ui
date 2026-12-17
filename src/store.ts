import { sharedParams } from './views/conditions'
import { keys, seedEvidence, type EvidenceMap, type Visibility } from './control/capabilities'
import { create } from 'zustand'
import type { Snapshots } from './control/configDiff'
import type { OperationsReturn } from './control/events'
import type { Identity } from './components/runs/compare'
import {
  newId,
  settlePending,
  persistConnections,
  restoreConnections,
  type Connection
} from './control/connections'

import {
  AgentDetails,
  SessionEntry,
  TeamDetails,
  type ChatMessage
} from '@/types/os'

type ActiveChatRun = {
  endpoint: string
  mode: 'agent' | 'team'
  componentId: string | null
  runId: string | null
  sessionId: string | null
}

type ChatHistoryState = {
  sessionId: string
  dbId: string
  phase: 'loading' | 'ready' | 'error'
  message?: string
}

interface Store {
  agentOSOffline: boolean
  databaseEvidence: ReadonlyMap<string, import('./control/capabilities').Evidence>
  evidence: EvidenceMap
  evidenceScope: AbortController
  configuredModels: boolean
  blockedRuns: ReadonlyMap<string, string>
  evidenceVersion?: string
  visibility: Visibility
  activeView:
    | 'overview'
    | 'chat'
    | 'workflows'
    | 'agents'
    | 'tools'
    | 'runs'
    | 'data'
    | 'observability'
    | 'system'
    | 'control'
  setActiveView: (
    view:
      | 'overview'
      | 'chat'
      | 'workflows'
      | 'agents'
      | 'tools'
      | 'runs'
      | 'data'
      | 'observability'
      | 'system'
      | 'control'
  ) => void
  hydrated: boolean
  connections: Connection[]
  snapshots: Snapshots
  operationsReturn?: OperationsReturn
  comparison?: {
    origin: Identity
    session?: string
    run?: string
    page?: number
    cursors?: number[]
  }
  activeId: string | null
  selectedId: string | null
  storageError: boolean
  scope: AbortController
  cursorScope: string
  routeFence: string | null
  blockedView: string | null
  streamingErrorMessage: string
  setStreamingErrorMessage: (streamingErrorMessage: string) => void
  streamingActivityMessage: string
  setStreamingActivityMessage: (streamingActivityMessage: string) => void
  chatHistoryState: ChatHistoryState | null
  setChatHistoryState: (chatHistoryState: ChatHistoryState | null) => void
  endpoints: {
    endpoint: string
    id__endpoint: string
  }[]
  setEndpoints: (
    endpoints: {
      endpoint: string
      id__endpoint: string
    }[]
  ) => void
  isStreaming: boolean
  setIsStreaming: (isStreaming: boolean) => void
  streamController: AbortController | null
  setStreamController: (controller: AbortController | null) => void
  activeChatRun: ActiveChatRun | null
  setActiveChatRun: (activeChatRun: ActiveChatRun | null) => void
  pausedChatRun: ActiveChatRun | null
  setPausedChatRun: (pausedChatRun: ActiveChatRun | null) => void
  recoverableChatRun: ActiveChatRun | null
  setRecoverableChatRun: (recoverableChatRun: ActiveChatRun | null) => void
  isStoppingRun: boolean
  setIsStoppingRun: (isStoppingRun: boolean) => void
  isEndpointActive: boolean
  isEndpointLoading: boolean
  setIsEndpointLoading: (isLoading: boolean) => void
  messages: ChatMessage[]
  setMessages: (
    messages: ChatMessage[] | ((prevMessages: ChatMessage[]) => ChatMessage[])
  ) => void
  chatInputRef: React.RefObject<HTMLTextAreaElement | null>
  selectedEndpoint: string
  authToken: string
  authVersion: number
  agents: AgentDetails[]
  setAgents: (agents: AgentDetails[]) => void
  teams: TeamDetails[]
  setTeams: (teams: TeamDetails[]) => void
  selectedModel: string
  setSelectedModel: (model: string) => void
  mode: 'agent' | 'team'
  setMode: (mode: 'agent' | 'team') => void
  sessionsData: SessionEntry[] | null
  setSessionsData: (
    sessionsData:
      | SessionEntry[]
      | ((prevSessions: SessionEntry[] | null) => SessionEntry[] | null)
  ) => void
  isSessionsLoading: boolean
  setIsSessionsLoading: (isSessionsLoading: boolean) => void
  sessionsError: string | null
  setSessionsError: (sessionsError: string | null) => void
}

export const useStore = create<Store>()((set) => ({
  agentOSOffline: false,
  databaseEvidence: new Map(),
  evidence: {},
  evidenceScope: new AbortController(),
  configuredModels: false,
  blockedRuns: new Map(),
  visibility: 'automatic',
  activeView: 'overview',
  setActiveView: (activeView) => set({ activeView }),
  hydrated: false,
  connections: [],
  snapshots: {},
  activeId: null,
  selectedId: null,
  storageError: false,
  scope: new AbortController(),
  cursorScope: '',
  routeFence: null,
  blockedView: null,
  streamingErrorMessage: '',
  setStreamingErrorMessage: (streamingErrorMessage) =>
    set(() => ({ streamingErrorMessage })),
  streamingActivityMessage: '',
  setStreamingActivityMessage: (streamingActivityMessage) =>
    set(() => ({ streamingActivityMessage })),
  chatHistoryState: null,
  setChatHistoryState: (chatHistoryState) => set(() => ({ chatHistoryState })),
  endpoints: [],
  setEndpoints: (endpoints) => set(() => ({ endpoints })),
  isStreaming: false,
  setIsStreaming: (isStreaming) => set(() => ({ isStreaming })),
  streamController: null,
  setStreamController: (streamController) => set(() => ({ streamController })),
  activeChatRun: null,
  setActiveChatRun: (activeChatRun) => set(() => ({ activeChatRun })),
  pausedChatRun: null,
  setPausedChatRun: (pausedChatRun) => set(() => ({ pausedChatRun })),
  recoverableChatRun: null,
  setRecoverableChatRun: (recoverableChatRun) =>
    set(() => ({ recoverableChatRun })),
  isStoppingRun: false,
  setIsStoppingRun: (isStoppingRun) => set(() => ({ isStoppingRun })),
  isEndpointActive: false,

  isEndpointLoading: true,
  setIsEndpointLoading: (isLoading) =>
    set(() => ({ isEndpointLoading: isLoading })),
  messages: [],
  setMessages: (messages) =>
    set((state) => ({
      messages:
        typeof messages === 'function' ? messages(state.messages) : messages
    })),
  chatInputRef: { current: null },
  selectedEndpoint: '',
  authToken: '',
  authVersion: 0,
  agents: [],
  setAgents: (agents) => set({ agents }),
  teams: [],
  setTeams: (teams) => set({ teams }),
  selectedModel: '',
  setSelectedModel: (selectedModel) => set(() => ({ selectedModel })),
  mode: 'agent',
  setMode: (mode) => set(() => ({ mode })),
  sessionsData: null,
  setSessionsData: (sessionsData) =>
    set((state) => ({
      sessionsData:
        typeof sessionsData === 'function'
          ? sessionsData(state.sessionsData)
          : sessionsData
    })),
  isSessionsLoading: false,
  setIsSessionsLoading: (isSessionsLoading) =>
    set(() => ({ isSessionsLoading })),
  sessionsError: null,
  setSessionsError: (sessionsError) => set(() => ({ sessionsError }))
}))

export function hydrateConnections() {
  if (useStore.getState().hydrated) return
  const restored = restoreConnections()
  const active = restored.connections.find(
    (row) => row.id === restored.activeId
  )
  useStore.setState({
    ...restored,
    hydrated: true,
    selectedId: active?.id ?? restored.connections[0]?.id ?? null,
    selectedEndpoint: active?.baseUrl ?? '',
    isEndpointLoading: false
  })
}

// Only a verified activation may carry a credential into the workspace.
// A single store notification publishes the new identity and clears all old context.
export function commitConnections(
  connections: Connection[],
  activeId: string | null,
  selectedId: string | null,
  keepBookmark = false
) {
  const state = useStore.getState()
  const active = connections.find((c) => c.id === activeId)
  const old = state.connections.find((c) => c.id === state.activeId)
  const readable = Boolean((active?.token || active?.anonymous) && active.checks.config?.ok)
  const changed =
    old?.id !== active?.id ||
    old?.baseUrl !== active?.baseUrl ||
    old?.token !== active?.token ||
    old?.anonymous !== active?.anonymous ||
    old?.revision !== active?.revision ||
    state.isEndpointActive !== readable
  const snapshots: Snapshots = {}
  for (const side of ['A', 'B'] as const) {
    const item = state.snapshots[side]
    const source = connections.find((c) => c.id === item?.id)
    if (
      item &&
      (source?.token || source?.anonymous) &&
      source.revision === item.revision &&
      (side === 'A' || !changed)
    )
      snapshots[side] = item
  }
  const next: Partial<Store> = {
    snapshots,
    connections,
    activeId,
    selectedId,
    selectedEndpoint: active?.baseUrl ?? '',
    authToken: readable ? active!.token : '',
    isEndpointActive: readable,
    storageError: connections.some((c) => c.managed)
      ? false
      : !persistConnections(connections, activeId)
  }
  const version = active?.checks.info?.version
  if (changed || (version && state.evidenceVersion && version !== state.evidenceVersion)) {
    state.evidenceScope.abort()
    next.evidenceScope = new AbortController()
    next.blockedRuns = new Map()
    next.evidence = readable ? seedEvidence(active!.checks) : {}
    next.databaseEvidence = new Map()
    next.agentOSOffline = false
    next.configuredModels = Boolean(readable && active?.checks.config?.config?.available_models !== undefined)
    next.evidenceVersion = version
  } else if (readable && active && active.checks !== old?.checks) {
    if (active.checks.config !== old?.checks.config && !active.checks.config?.pending) {
      next.configuredModels = active.checks.config?.ok === true && active.checks.config.config?.available_models !== undefined
    }
    const hints = seedEvidence(active.checks)
    const retained = { ...state.evidence }
    for (const key of keys) {
      if (retained[key]?.source.startsWith('Configuration · ') ||
          hints[key]?.source === 'Configuration · session.dbs') delete retained[key]
    }
    next.evidence = { ...hints, ...retained }
    for (const key of ['config', 'health', 'info'] as const) {
      if (hints[key]) next.evidence[key] = hints[key]
    }
    if (version) next.evidenceVersion = version
  }
  if (changed) {
    next.blockedView = null
    next.operationsReturn = undefined
    next.comparison = undefined
    next.connections = connections.map(settlePending)
    state.scope.abort()
    state.streamController?.abort()
    clearCursors()
    if (keepBookmark) {
      history.replaceState({ ...history.state, agentScope: undefined }, '')
    } else {
      const previous = new URLSearchParams(location.search).toString()
      const route = cleanWorkspaceRoute()
      next.routeFence = previous === route ? null : route
    }
    Object.assign(next, {
      authVersion: state.authVersion + 1,
      scope: new AbortController(),
      cursorScope: [activeId, active?.revision, newId()].join(':'),
      isEndpointLoading: false,
      isStreaming: false,
      streamController: null,
      activeChatRun: null,
      pausedChatRun: null,
      recoverableChatRun: null,
      isStoppingRun: false,
      streamingErrorMessage: '',
      streamingActivityMessage: '',
      chatHistoryState: null,
      messages: [],
      agents: [],
      teams: [],
      selectedModel: '',
      mode: 'agent',
      sessionsData: null,
      isSessionsLoading: false,
      sessionsError: null
    })
  }
  useStore.setState(next)
}

// Invalidate in-flight reads without changing the selected profile or replaying
// an action. Keep the existing authentication boundary for streamed writes.
export function resetEvidence(version?: string) {
  const state = useStore.getState()
  state.evidenceScope.abort()
  useStore.setState({
    evidenceScope: new AbortController(),
    configuredModels: false,
    blockedRuns: new Map(),
    evidenceVersion: version ?? state.evidenceVersion,
    databaseEvidence: new Map(),
    evidence: {}
  })
}

function clearCursors() {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (
        key.startsWith('agent-ui:chat-run-cursor:') ||
        key.startsWith('agno:workflow-event-index:')
      ) {
        sessionStorage.removeItem(key)
      }
    }
  } catch {
    // A fresh in-memory scope also makes previous cursors inaccessible.
  }
}

export function cleanWorkspaceRoute() {
  const url = new URL(location.href)
  const view =
    url.searchParams.get('view') ||
    (['agent', 'team', 'session'].some((key) => url.searchParams.has(key))
      ? 'chat'
      : 'overview')
  const shared = url.searchParams.has('shared_view')
  const params = shared
    ? sharedParams(url.searchParams) ?? new URLSearchParams({ shared_view: '1' })
    : new URLSearchParams({ view })
  const tab = url.searchParams.get('control_tab')
  if (
    !shared && view === 'control' &&
    (tab === 'operations' || tab === 'configuration-diff')
  ) {
    params.set('control_tab', tab)
  }
  history.replaceState({}, '', url.pathname + '?' + params)
  return params.toString()
}

export function cursorPrefix() {
  const db = new URLSearchParams(location.search).get('db_id') ?? ''
  return useStore.getState().cursorScope + ':' + encodeURIComponent(db)
}

// A browser may restore the entry and render its tree before dispatching popstate.
// Never stamp a previous entry with the new identity during that intermediate render.
export function previousResource(scope: string) {
  if (!scope || typeof window === 'undefined') return false
  const owner = history.state?.agentScope
  return (
    typeof owner === 'string' &&
    owner !== scope &&
    !new URLSearchParams(location.search).has('shared_view') &&
    [...new URLSearchParams(location.search).keys()].some(
      (k) => k !== 'view' && k !== 'control_tab'
    )
  )
}
