'use client'
import { Button } from '@/components/ui/button'
import { ModeSelector } from '@/components/chat/Sidebar/ModeSelector'
import { EntitySelector } from '@/components/chat/Sidebar/EntitySelector'
import useChatActions from '@/hooks/useChatActions'
import usePrepareChatTransition from '@/hooks/usePrepareChatTransition'
import { useStore } from '@/store'
import { motion, AnimatePresence } from 'framer-motion'
import { useState, useEffect, useRef, useCallback, type KeyboardEvent } from 'react'
import Icon from '@/components/ui/icon'
import { getProviderIcon } from '@/lib/modelProvider'
import Sessions from './Sessions'
import AuthToken from './AuthToken'
import { isValidUrl } from '@/lib/utils'
import { toast } from 'sonner'
import { parseAsString, useQueryStates } from 'nuqs'
import { truncateText } from '@/lib/utils'
import { Skeleton } from '@/components/ui/skeleton'
import { Activity, Bot, Database, History, LayoutDashboard, Settings2, Users, Workflow, Wrench, type LucideIcon } from 'lucide-react'

const ENDPOINT_PLACEHOLDER = 'NO ENDPOINT ADDED'
const SidebarHeader = () => (
  <div className="flex items-center gap-2">
    <Icon type="agno" size="xs" />
    <span className="text-xs font-medium uppercase text-white">Agent UI</span>
  </div>
)

const NewChatButton = ({
  disabled,
  onClick
}: {
  disabled: boolean
  onClick: () => void
}) => (
  <Button
    onClick={onClick}
    disabled={disabled}
    size="lg"
    className="h-9 w-full rounded-lg bg-[#224fc4] text-xs font-medium text-white hover:bg-[#1d43a6]"
  >
    <Icon type="plus-icon" size="xs" className="text-background" />
    <span>New Chat</span>
  </Button>
)

type WorkspaceView =
  | 'overview'
  | 'chat'
  | 'workflows'
  | 'agents'
  | 'tools'
  | 'runs'
  | 'data'
  | 'observability'
  | 'system'

type WorkspaceNavItem = {
  id: WorkspaceView
  label: string
  Icon: LucideIcon
}

const EXPANDED_NAV_GROUPS: Array<{ label?: string; items: WorkspaceNavItem[] }> = [
  { items: [{ id: 'overview', label: 'Overview', Icon: LayoutDashboard }] },
  {
    label: 'Workspaces',
    items: [
      { id: 'chat', label: 'Chat', Icon: Bot },
      { id: 'workflows', label: 'Workflows', Icon: Workflow },
      { id: 'runs', label: 'Runs', Icon: History }
    ]
  },
  {
    label: 'Components & Data',
    items: [
      { id: 'agents', label: 'Agents', Icon: Users },
      { id: 'tools', label: 'Tools', Icon: Wrench },
      { id: 'data', label: 'Data', Icon: Database }
    ]
  },
  {
    label: 'Observe & Operate',
    items: [
      { id: 'observability', label: 'Observe', Icon: Activity },
      { id: 'system', label: 'System', Icon: Settings2 }
    ]
  }
]

const ROUTE_QUERY_KEYS = [
  'view', 'overview_db', 'db_id', 'agent', 'team', 'session', 'session_type',
  'component_id', 'session_id', 'run_id', 'runs_page', 'runs_created_after', 'runs_created_before', 'runs_status', 'catalog', 'factory_kind',
  'factory_id', 'factory_return_team', 'trace_page', 'trace_run_id', 'trace_session_id', 'trace_status',
  'trace_id', 'metrics_start', 'metrics_end', 'metrics_table', 'data_type',
  'data_page', 'knowledge_view', 'observability_view', 'eval_source', 'eval_page', 'eval_type',
  'eval_component_type', 'eval_component_id', 'eval_model_id', 'eval_run_id',
  'experiment_a', 'experiment_b', 'experiment_score', 'experiment_filter', 'experiment_case',
  'system_section', 'registry_page', 'registry_type', 'registry_name'
] as const
type RouteQueryKey = (typeof ROUTE_QUERY_KEYS)[number]
type RouteQueryValues = Record<RouteQueryKey, string | null>

const ROUTE_QUERY_RESET = Object.fromEntries(
  ROUTE_QUERY_KEYS.map((key) => [key, null])
) as RouteQueryValues
const ROUTE_QUERY_PARSERS = Object.fromEntries(
  ROUTE_QUERY_KEYS.map((key) => [key, parseAsString])
) as Record<RouteQueryKey, typeof parseAsString>

const VIEW_QUERY_ALLOWLIST: Record<WorkspaceView, readonly RouteQueryKey[]> = {
  overview: ['overview_db'],
  chat: ['db_id', 'agent', 'team', 'session', 'run_id'],
  workflows: ['factory_kind', 'factory_id', 'db_id', 'session_id', 'run_id'],
  agents: ['factory_kind', 'factory_id', 'factory_return_team'],
  tools: ['catalog', 'factory_kind', 'factory_id'],
  runs: ['db_id', 'session_type', 'component_id', 'runs_page', 'runs_created_after', 'runs_created_before', 'runs_status', 'session_id', 'run_id'],
  data: ['db_id', 'data_type', 'data_page', 'knowledge_view'],
  observability: [
    'db_id', 'trace_page', 'trace_run_id', 'trace_session_id', 'trace_status',
    'trace_id', 'metrics_start', 'metrics_end', 'metrics_table', 'observability_view',
    'eval_source', 'eval_page', 'eval_type', 'eval_component_type', 'eval_component_id', 'eval_model_id', 'eval_run_id',
    'experiment_a', 'experiment_b', 'experiment_score', 'experiment_filter', 'experiment_case'
  ],
  system: ['system_section', 'registry_page', 'registry_type', 'registry_name']
}

const getCanonicalViewQuery = (
  view: WorkspaceView,
  current: RouteQueryValues,
  overviewDb?: string | null
): RouteQueryValues => {
  const next: RouteQueryValues = { ...ROUTE_QUERY_RESET, view }
  VIEW_QUERY_ALLOWLIST[view].forEach((key) => {
    next[key] = current[key] ?? null
  })
  if (view === 'overview') {
    next.overview_db = overviewDb ?? current.overview_db ?? current.db_id ?? null
  }
  return next
}

const ModelDisplay = ({ model }: { model: string }) => (
  <div className="flex h-9 w-full items-center gap-3 rounded-xl border border-primary/15 bg-accent p-3 text-xs font-medium uppercase text-muted">
    {(() => {
      const icon = getProviderIcon(model)
      return icon ? <Icon type={icon} className="shrink-0" size="xs" /> : null
    })()}
    {model}
  </div>
)

const Endpoint = () => {
  const {
    selectedEndpoint,
    authToken,
    isEndpointActive,
    setSelectedEndpoint,
    setIsEndpointActive,
    setAuthToken,
    setAgents,
    setTeams,
    setSessionsData,
    setSessionsError,
    setIsSessionsLoading,
    setMessages,
    setSelectedModel,
    setMode,
    setIsStreaming,
    streamController,
    setStreamController,
    setStreamingErrorMessage,
    activeView
  } = useStore()
  const { initialize } = useChatActions()
  const { prepareForTransition, isStopping } = usePrepareChatTransition()
  const [isEditing, setIsEditing] = useState(false)
  const [endpointValue, setEndpointValue] = useState('')
  const [isMounted, setIsMounted] = useState(false)
  const [isHovering, setIsHovering] = useState(false)
  const [isRotating, setIsRotating] = useState(false)
  const [routeQuery, setRouteQuery] = useQueryStates(ROUTE_QUERY_PARSERS, { history: 'replace' })

  useEffect(() => {
    setEndpointValue(selectedEndpoint)
    setIsMounted(true)
  }, [selectedEndpoint])

  const getStatusColor = (isActive: boolean) =>
    isActive ? 'bg-positive' : 'bg-destructive'

  const handleSave = async () => {
    if (isStopping) return
    if (!isValidUrl(endpointValue)) {
      toast.error('Please enter a valid URL')
      return
    }
    const cleanEndpoint = endpointValue.replace(/\/$/, '').trim()
    if (cleanEndpoint !== selectedEndpoint) {
      if (!(await prepareForTransition('changing AgentOS endpoint'))) return
      streamController?.abort()
      setStreamController(null)
      setIsStreaming(false)
      setIsEndpointActive(false)
      setAuthToken('')
      setStreamingErrorMessage('')
      setAgents([])
      setTeams([])
      setSessionsData([])
      setSessionsError(null)
      setIsSessionsLoading(false)
      setMessages([])
      setSelectedModel('')
      setMode('agent')
      void setRouteQuery({ ...ROUTE_QUERY_RESET, view: routeQuery.view ?? activeView }, { history: 'replace' })
    }
    setSelectedEndpoint(cleanEndpoint)
    setIsEditing(false)
    setIsHovering(false)
  }

  const handleCancel = () => {
    setEndpointValue(selectedEndpoint)
    setIsEditing(false)
    setIsHovering(false)
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      handleSave()
    } else if (e.key === 'Escape') {
      handleCancel()
    }
  }

  const handleRefresh = async () => {
    setIsRotating(true)
    await initialize()
    setTimeout(() => setIsRotating(false), 500)
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <div className="text-xs font-medium uppercase text-primary">AgentOS</div>
      {isEditing ? (
        <div className="flex w-full items-center gap-1">
          <input
            type="text"
            value={endpointValue}
            onChange={(e) => setEndpointValue(e.target.value)}
            onKeyDown={handleKeyDown}
            className="flex h-9 w-full items-center text-ellipsis rounded-xl border border-primary/15 bg-accent p-3 text-xs font-medium text-muted"
            autoFocus
          />
          <Button
            variant="ghost"
            size="icon"
            onClick={handleSave}
            className="hover:cursor-pointer hover:bg-transparent"
          >
            <Icon type="save" size="xs" />
          </Button>
        </div>
      ) : (
        <div className="flex w-full items-center gap-1">
          <motion.div
            className="relative flex h-9 w-full cursor-pointer items-center justify-between rounded-xl border border-primary/15 bg-accent p-3 uppercase"
            onMouseEnter={() => setIsHovering(true)}
            onMouseLeave={() => setIsHovering(false)}
            onClick={() => setIsEditing(true)}
            transition={{ type: 'spring', stiffness: 400, damping: 10 }}
          >
            <AnimatePresence mode="wait">
              {isHovering ? (
                <motion.div
                  key="endpoint-display-hover"
                  className="absolute inset-0 flex items-center justify-center"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.2 }}
                >
                  <p className="flex items-center gap-2 whitespace-nowrap text-xs font-medium text-primary">
                    <Icon type="edit" size="xxs" /> EDIT AGENTOS
                  </p>
                </motion.div>
              ) : (
                <motion.div
                  key="endpoint-display"
                  className="absolute inset-0 flex items-center justify-between px-3"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.2 }}
                >
                  <p className="text-xs font-medium text-muted">
                    {isMounted
                      ? truncateText(selectedEndpoint, 21) ||
                        ENDPOINT_PLACEHOLDER
                      : 'http://localhost:7777'}
                  </p>
                  <div
                    className={`size-2 shrink-0 rounded-full ${getStatusColor(isEndpointActive && authToken.trim().length > 0)}`}
                  />
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
          <Button
            variant="ghost"
            size="icon"
            onClick={handleRefresh}
            aria-label="Refresh AgentOS connection"
            className="hover:cursor-pointer hover:bg-transparent"
          >
            <motion.div
              key={isRotating ? 'rotating' : 'idle'}
              animate={{ rotate: isRotating ? 360 : 0 }}
              transition={{ duration: 0.5, ease: 'easeInOut' }}
            >
              <Icon type="refresh" size="xs" />
            </motion.div>
          </Button>
        </div>
      )}
    </div>
  )
}

const Sidebar = () => {
  const [isCollapsed, setIsCollapsed] = useState(false)
  const [isCompact, setIsCompact] = useState(false)
  const sidebarToggleRef = useRef<HTMLButtonElement>(null)
  const expandedContentRef = useRef<HTMLDivElement>(null)
  const { clearChat, focusChatInput, initialize } = useChatActions()
  const { prepareForTransition, isStopping } = usePrepareChatTransition()
  const initializeRef = useRef(initialize)
  initializeRef.current = initialize
  const {
    messages,
    selectedEndpoint,
    authToken,
    isEndpointActive,
    selectedModel,
    hydrated,
    isEndpointLoading,
    activeView,
    setActiveView
  } = useStore()
  const [isMounted, setIsMounted] = useState(false)
  const [routeQuery, setRouteQuery] = useQueryStates(ROUTE_QUERY_PARSERS, { history: 'replace' })
  const routeQueryState = JSON.stringify(routeQuery)

  useEffect(() => {
    const views = [
      'overview',
      'chat',
      'workflows',
      'agents',
      'tools',
      'runs',
      'data',
      'observability',
      'system'
    ] as const
    if (!routeQuery.view) {
      setActiveView(routeQuery.agent || routeQuery.team || routeQuery.session ? 'chat' : 'overview')
    } else if (views.includes(routeQuery.view as (typeof views)[number])) {
      setActiveView(routeQuery.view as (typeof views)[number])
    }
  }, [routeQuery.view, routeQuery.agent, routeQuery.team, routeQuery.session, setActiveView])

  useEffect(() => {
    if (!routeQuery.view) return
    const views: WorkspaceView[] = [
      'overview', 'chat', 'workflows', 'agents', 'tools', 'runs', 'data', 'observability', 'system'
    ]
    if (!views.includes(routeQuery.view as WorkspaceView)) return
    const currentQuery = JSON.parse(routeQueryState) as RouteQueryValues
    const overviewDb = routeQuery.view === 'overview'
      ? currentQuery.overview_db ?? currentQuery.db_id ?? null
      : undefined
    const canonical = getCanonicalViewQuery(routeQuery.view as WorkspaceView, currentQuery, overviewDb)
    if (ROUTE_QUERY_KEYS.some((key) => currentQuery[key] !== canonical[key])) {
      void setRouteQuery(canonical, { history: 'replace' })
    }
  }, [routeQuery.view, routeQueryState, setRouteQuery])

  useEffect(() => {
    const compactLayout = window.matchMedia('(max-width: 680px)')
    const syncSidebar = () => {
      setIsCompact(compactLayout.matches)
      setIsCollapsed(compactLayout.matches)
    }
    syncSidebar()
    compactLayout.addEventListener('change', syncSidebar)
    return () => compactLayout.removeEventListener('change', syncSidebar)
  }, [])

  useEffect(() => {
    if (expandedContentRef.current) {
      expandedContentRef.current.inert = isCollapsed
    }
  }, [isCollapsed])

  const selectView = (view: typeof activeView) => {
    setActiveView(view)
    const overviewDb = view === 'overview'
      ? routeQuery.view === 'runs'
        ? routeQuery.db_id ?? 'default'
        : routeQuery.overview_db ?? routeQuery.db_id ?? null
      : undefined
    void setRouteQuery(
      getCanonicalViewQuery(view, routeQuery as RouteQueryValues, overviewDb),
      { history: 'push' }
    )
    if (isCompact) closeCompactSidebar()
  }

  const closeCompactSidebar = useCallback(() => {
    setIsCollapsed(true)
    window.requestAnimationFrame(() => sidebarToggleRef.current?.focus())
  }, [])

  const compactDrawerOpen = isCompact && !isCollapsed
  const handleDrawerKey = (event: KeyboardEvent<HTMLElement>) => {
    const drawer = event.currentTarget
    if (!compactDrawerOpen || event.defaultPrevented || !drawer.contains(event.target as Node)) return
    if (event.key === 'Escape') {
      event.preventDefault()
      closeCompactSidebar()
      return
    }
    if (event.key !== 'Tab') return

    const controls = Array.from(drawer.querySelectorAll<HTMLElement>(
      'button, a[href], input, select, textarea, summary, [tabindex]'
    )).filter((control) => control.tabIndex >= 0 && !control.matches(':disabled') && control.getClientRects().length > 0)
    const first = controls[0]
    const last = controls.at(-1)
    if (event.shiftKey && event.target === first) {
      event.preventDefault()
      last?.focus()
    } else if (!event.shiftKey && event.target === last) {
      event.preventDefault()
      first?.focus()
    }
  }

  useEffect(() => {
    setIsMounted(true)

    if (hydrated) void initializeRef.current()
  }, [selectedEndpoint, authToken, hydrated])

  const handleNewChat = async () => {
    if (!(await prepareForTransition('starting a new chat'))) return
    selectView('chat')
    clearChat()
    focusChatInput()
  }

  return (
    <>
      {compactDrawerOpen && (
        <button
          type="button"
          aria-label="Close navigation menu"
          tabIndex={-1}
          aria-hidden="true"
          onClick={closeCompactSidebar}
          className="fixed inset-0 z-30 cursor-default bg-black/50"
        />
      )}
      <aside
        role={compactDrawerOpen ? 'dialog' : undefined}
        aria-label={compactDrawerOpen ? 'Navigation menu' : undefined}
        aria-modal={compactDrawerOpen || undefined}
        data-compact-strip={isCompact && isCollapsed}
        onKeyDown={handleDrawerKey}
        className={`${compactDrawerOpen ? 'absolute left-0 top-0 z-40 shadow-xl' : 'relative'} ${isCollapsed ? 'w-14' : 'w-56'} agent-ui-sidebar flex h-full shrink-0 grow-0 flex-col overflow-hidden border-r border-[#354352] px-2 py-5 font-dmmono`}
      >
      <motion.button
        ref={sidebarToggleRef}
        onClick={() => setIsCollapsed(!isCollapsed)}
        className="agent-ui-sidebar-toggle absolute right-2 top-2 z-10 p-1"
        aria-label={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        aria-expanded={!isCollapsed}
        aria-controls="agent-ui-sidebar-content"
        type="button"
        whileTap={{ scale: 0.95 }}
      >
        <Icon
          type="sheet"
          size="xs"
          className={`transform ${isCollapsed ? 'rotate-180' : 'rotate-0'}`}
        />
      </motion.button>
      {isCollapsed && (
        <nav
          aria-label="Workspace"
          className="agent-ui-icon-nav mt-10 flex flex-col items-center gap-2"
        >
          {[
            { id: 'overview', label: 'Overview', Icon: LayoutDashboard },
            { id: 'chat', label: 'Chat', Icon: Bot },
            { id: 'workflows', label: 'Workflows', Icon: Workflow },
            { id: 'runs', label: 'Sessions and runs', Icon: History },
            { id: 'agents', label: 'Agents', Icon: Users },
            { id: 'tools', label: 'Tools, Skills and Models', Icon: Wrench },
            { id: 'data', label: 'Knowledge, Memory and Learnings', Icon: Database },
            { id: 'observability', label: 'Traces and metrics', Icon: Activity },
            { id: 'system', label: 'System and integrations', Icon: Settings2 }
          ].map(({ id, label, Icon: ItemIcon }) => (
            <Button
              key={id}
              type="button"
              variant="ghost"
              size="icon"
              title={label}
              aria-label={label}
              aria-pressed={activeView === id}
              aria-current={activeView === id ? 'page' : undefined}
              onClick={() => selectView(id as typeof activeView)}
              className={`size-9 rounded-xl ${activeView === id ? 'bg-accent text-primary' : 'text-muted'}`}
            >
              <ItemIcon className="size-4" />
            </Button>
          ))}
        </nav>
      )}
      <div
        id="agent-ui-sidebar-content"
        ref={expandedContentRef}
        hidden={isCollapsed}
        aria-hidden={isCollapsed}
        className="w-full space-y-5 overflow-y-auto px-1 pb-2"
      >
        <SidebarHeader />
        <nav aria-label="Workspace" className="mt-5 space-y-3 font-sans">
          {EXPANDED_NAV_GROUPS.map((group) => (
            <div key={group.label ?? 'overview'} role="group" aria-label={group.label ?? 'Overview'}>
              {group.label && (
                <div className="mb-1 px-3 font-mono text-[10px] font-semibold uppercase tracking-[.12em] text-[#a4b6c6]">
                  {group.label}
                </div>
              )}
              <div className="grid grid-cols-1 gap-0.5">
                {group.items.map(({ id, label, Icon: ItemIcon }) => (
                  <Button
                    key={id}
                    variant="ghost"
                    onClick={() => selectView(id)}
                    aria-pressed={activeView === id}
                    aria-current={activeView === id ? 'page' : undefined}
                    className={`h-9 justify-start rounded-md px-3 text-xs normal-case ${activeView === id ? 'bg-[#2a3d4e] text-white shadow-none' : 'text-[#cfdae6] hover:bg-[#203242] hover:text-white'}`}
                  >
                    <ItemIcon className="size-4" aria-hidden="true" />
                    {label}
                  </Button>
                ))}
              </div>
            </div>
          ))}
        </nav>
        <NewChatButton
          disabled={isStopping || (messages.length === 0 && !routeQuery.session)}
          onClick={() => void handleNewChat()}
        />
        {isMounted && (
          <>
            <Endpoint />
            <AuthToken />
            {isEndpointActive && activeView === 'chat' && (
              <>
                <motion.div
                  className="flex w-full flex-col items-start gap-2"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ duration: 0.5, ease: 'easeInOut' }}
                >
                  <div className="text-xs font-medium uppercase text-primary">
                    Mode
                  </div>
                  {isEndpointLoading ? (
                    <div className="flex w-full flex-col gap-2">
                      {Array.from({ length: 3 }).map((_, index) => (
                        <Skeleton
                          key={index}
                          className="h-9 w-full rounded-xl"
                        />
                      ))}
                    </div>
                  ) : (
                    <>
                      <ModeSelector />
                      <EntitySelector />
                      {selectedModel && (routeQuery.agent || routeQuery.team) && (
                        <ModelDisplay model={selectedModel} />
                      )}
                    </>
                  )}
                </motion.div>
                <Sessions />
              </>
            )}
          </>
        )}
      </div>
      </aside>
    </>
  )
}

export default Sidebar
