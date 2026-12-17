'use client'
import { Button } from '@/components/ui/button'
import { ModeSelector } from '@/components/chat/Sidebar/ModeSelector'
import { EntitySelector } from '@/components/chat/Sidebar/EntitySelector'
import useChatActions from '@/hooks/useChatActions'
import { useCapabilities } from '@/hooks/useCapabilities'
import usePrepareChatTransition from '@/hooks/usePrepareChatTransition'
import {
  getCanonicalViewQuery, ROUTE_QUERY_KEYS, ROUTE_QUERY_RESET, workspaceAccess, workspaceName,
  type RouteQueryKey, type RouteQueryValues, type WorkspaceView
} from '@/control/workspaceRoutes'
import { useStore } from '@/store'
import { motion } from 'framer-motion'
import { useState, useEffect, useRef, useCallback, type KeyboardEvent } from 'react'
import Icon from '@/components/ui/icon'
import { getProviderIcon } from '@/lib/modelProvider'
import Sessions from './Sessions'
import AuthToken from './AuthToken'
import { Switcher } from '@/components/control/ConnectionManager'
import { useManaged } from '@/components/managed/ManagedContext'
import { parseAsString, useQueryStates } from 'nuqs'
import { Skeleton } from '@/components/ui/skeleton'
import { Network, Activity, Bot, Database, History, LayoutDashboard, Settings2, Users, Workflow, Wrench, type LucideIcon } from 'lucide-react'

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

type WorkspaceNavItem = {
  id: WorkspaceView
  label: string
  compactLabel?: string
  Icon: LucideIcon
}

const EXPANDED_NAV_GROUPS: Array<{ label?: string; items: WorkspaceNavItem[] }> = [
  { items: [{ id: 'overview', label: 'Overview', Icon: LayoutDashboard }] },
  {
    label: 'Workspaces',
    items: [
      { id: 'chat', label: 'Chat', Icon: Bot },
      { id: 'workflows', label: 'Workflows', Icon: Workflow },
      { id: 'runs', label: 'Runs', compactLabel: 'Sessions and runs', Icon: History }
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
      { id: 'system', label: 'System', compactLabel: 'System and integrations', Icon: Settings2 },
      { id: 'control', label: 'Control Plane', Icon: Network }
    ]
  }
]

const ROUTE_QUERY_PARSERS = Object.fromEntries(
  ROUTE_QUERY_KEYS.map((key) => [key, parseAsString])
) as Record<RouteQueryKey, typeof parseAsString>

const ModelDisplay = ({ model }: { model: string }) => (
  <div className="flex h-9 w-full items-center gap-3 rounded-xl border border-primary/15 bg-accent p-3 text-xs font-medium uppercase text-muted">
    {(() => {
      const icon = getProviderIcon(model)
      return icon ? <Icon type={icon} className="shrink-0" size="xs" /> : null
    })()}
    {model}
  </div>
)

const Sidebar = () => {
  const { mode: cpMode } = useManaged()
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
    blockedView,
    authVersion,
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
  const shared = routeQuery.shared_view !== null
  const caps = useCapabilities()
  const chat = workspaceAccess('chat', caps)
  const groups = EXPANDED_NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.flatMap((item) => {
      const access = workspaceAccess(item.id, caps)
      if (!access.visible) return []
      const label = item.id === 'agents' && !caps.visible('agents') ? 'Teams' : item.label
      return [{ ...item, ...access, label }]
    })
  })).filter((group) => group.items.length)
  const focused = useRef<WorkspaceView | null>(null)
  useEffect(() => {
    const id = focused.current
    if (id && !workspaceAccess(id, caps).allowed && document.activeElement === document.body) {
      focused.current = null
      sidebarToggleRef.current?.focus()
    }
  }, [caps])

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
      'system', 'control'
    ] as const
    if (!routeQuery.view) {
      setActiveView(routeQuery.agent || routeQuery.team || routeQuery.session ? 'chat' : 'overview')
    } else if (views.includes(routeQuery.view as (typeof views)[number])) {
      setActiveView(routeQuery.view as (typeof views)[number])
    }
  }, [routeQuery.view, routeQuery.agent, routeQuery.team, routeQuery.session, setActiveView])

  useEffect(() => {
    if (shared || !routeQuery.view) return
    const views: WorkspaceView[] = [
      'overview', 'chat', 'workflows', 'agents', 'tools', 'runs', 'data', 'observability', 'system', 'control'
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
  }, [shared, routeQuery.view, routeQueryState, setRouteQuery])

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
      shared
        ? { ...ROUTE_QUERY_RESET, view }
        : getCanonicalViewQuery(view, routeQuery as RouteQueryValues, overviewDb),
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

    if (!shared && chat.allowed && hydrated && isEndpointActive && activeView === 'chat' && blockedView!=='chat') void initializeRef.current()
  }, [shared, authVersion, activeView, isEndpointActive, hydrated, blockedView, chat.allowed])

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
          {groups.flatMap((group) => group.items).map(({ id, label, compactLabel, Icon: ItemIcon, allowed, reason }) => (
            <Button
              key={id}
              type="button"
              variant="ghost"
              size="icon"
              title={reason || compactLabel || label}
              aria-label={compactLabel || (id === 'tools' && workspaceName(id, caps)) || label}
              disabled={!allowed}
              onFocus={() => { focused.current = id }}
              aria-pressed={activeView === id}
              aria-current={activeView === id ? 'page' : undefined}
              onClick={() => selectView(id)}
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
          {groups.map((group) => (
            <div key={group.label ?? 'overview'} role="group" aria-label={group.label ?? 'Overview'}>
              {group.label && (
                <div className="mb-1 px-3 font-mono text-[10px] font-semibold uppercase tracking-[.12em] text-[#a4b6c6]">
                  {group.label}
                </div>
              )}
              <div className="grid grid-cols-1 gap-0.5">
                {group.items.map(({ id, label, Icon: ItemIcon, allowed, reason }) => (
                  <Button
                    key={id}
                    variant="ghost"
                    disabled={!allowed}
                    title={reason || undefined}
                    onFocus={() => { focused.current = id }}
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
        {chat.visible && <NewChatButton
          disabled={!chat.allowed || isStopping || (messages.length === 0 && !routeQuery.session)}
          onClick={() => void handleNewChat()}
        />}
        {isMounted && (
          <>
            <Switcher sidebar onManage={isCompact ? closeCompactSidebar : undefined} />
            {cpMode !== 'managed' && <AuthToken />}
            {!shared && chat.allowed && isEndpointActive && activeView === 'chat' && blockedView!=='chat' && (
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
                      <EntitySelector retry={() => void initialize()} />
                      {selectedModel && (routeQuery.agent || routeQuery.team) && (
                        <ModelDisplay model={selectedModel} />
                      )}
                    </>
                  )}
                </motion.div>
                <Sessions key={authVersion} />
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
