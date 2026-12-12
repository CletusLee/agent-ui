'use client'
import ConnectionManager, {
  ConnectPrompt,
  HistoryPrompt,
  Switcher
} from '@/components/control/ConnectionManager'
import ConnectionSource from '@/components/control/ConnectionSource'
import ControlPlane from '@/components/control/ControlPlane'
import './control.css'
import { NavigationProvider, useWorkspaceRevision } from '@/control/useNavigate'
import { ViewsProvider, MyViews, SharedView } from '@/views/SavedViews'
import GlobalSearch from '@/search/GlobalSearch'
import Sidebar from '@/components/chat/Sidebar/Sidebar'
import { ChatArea } from '@/components/chat/ChatArea'
import { Fragment, Suspense, useRef } from 'react'
import { useSearchParams } from 'next/navigation'
import { previousResource, useStore } from '@/store'
import WorkflowExplorer from '@/components/workflows/WorkflowExplorer'
import AgentExplorer from '@/components/factory/AgentExplorer'
import RunExplorer from '@/components/runs/RunExplorer'
import DataExplorer from '@/components/data/DataExplorer'
import ObservabilityExplorer from '@/components/observability/ObservabilityExplorer'
import SystemExplorer from '@/components/system/SystemExplorer'
import Overview from '@/components/overview/Overview'
import ToolsExplorer from '@/components/catalog/ToolsExplorer'

const viewLabels = {
  overview: 'Overview',
  chat: 'Chat',
  workflows: 'Workflows',
  agents: 'Agents & Teams',
  tools: 'Tools, Skills & Models',
  runs: 'Sessions & Runs',
  data: 'Knowledge, Memory & Learnings',
  observability: 'Observability',
  system: 'System',
  control: 'Control Plane'
}

type WorkspaceView = keyof typeof viewLabels

function Workspace() {
  const searchParams = useSearchParams()
  const revision = useWorkspaceRevision()
  const shared = searchParams.has('shared_view')
  const requestedView = searchParams.get('view')
  const activeView =
    requestedView && Object.hasOwn(viewLabels, requestedView)
      ? (requestedView as WorkspaceView)
      : searchParams.has('agent') ||
          searchParams.has('team') ||
          searchParams.has('session')
        ? 'chat'
        : 'overview'
  const workspaceRef = useRef<HTMLDivElement>(null)
  const authVersion = useStore((state) => state.authVersion)
  const isEndpointActive = useStore((state) => state.isEndpointActive)
  const storageError = useStore((state) => state.storageError)
  const routeFence = useStore((state) => state.routeFence)
  const scope = useStore((state) => state.cursorScope)
  const ready =
    useStore((state) => state.hydrated) &&
    routeFence === null &&
    !previousResource(scope)
  const isConnected = isEndpointActive && ready
  const blocked = useStore((state) => state.blockedView !== null)
  return (
    <div className="agent-ui-shell relative flex h-screen min-h-0 overflow-hidden bg-background/80 supports-[height:100dvh]:h-dvh">
      <a
        href="#workspace-content"
        className="agent-ui-skip"
        onClick={(event) => {
          event.preventDefault()
          workspaceRef.current?.focus()
        }}
      >
        Skip to workspace
      </a>
      {ready && <Sidebar />}
      <div className="agent-ui-frame flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="agent-ui-topbar">
          <div className="agent-ui-context" aria-label="Current workspace">
            <span className="hidden whitespace-nowrap min-[420px]:inline">
              Agno Factory
            </span>
            <span
              className="agent-ui-separator hidden min-[420px]:inline"
              aria-hidden="true"
            >
              /
            </span>
            <span className="truncate">{shared ? 'Shared view' : viewLabels[activeView]}</span>
          </div>
          <div className="agent-ui-actions">
            <GlobalSearch />
            <MyViews />
          </div>
          <Switcher />
          <ConnectionSource ready={ready} />
        </header>
        {storageError && (
          <p role="alert" className="cp-warning">
            Browser storage is unavailable or damaged. Changes may not survive
            reload.
          </p>
        )}
        <div
          id="workspace-content"
          ref={workspaceRef}
          tabIndex={-1}
          className="agent-ui-content flex min-h-0 min-w-0 flex-1"
        >
          {!ready ? (
            <p role="status" className="p-6">
              Loading workspace…
            </p>
          ) : shared ? (
            <SharedView />
          ) : activeView === 'control' ? (
            <ControlPlane />
          ) : !isConnected ? (
            <main className="cp cp-page">
              <h1>{viewLabels[activeView]}</h1>
              <ConnectPrompt />
            </main>
          ) : blocked ? (
            <HistoryPrompt />
          ) : (
            <Fragment key={`${authVersion}-${revision}`}>
              {activeView === 'overview' ? (
                <Overview />
              ) : activeView === 'workflows' ? (
                <WorkflowExplorer />
              ) : activeView === 'agents' ? (
                <AgentExplorer />
              ) : activeView === 'tools' ? (
                <ToolsExplorer />
              ) : activeView === 'runs' ? (
                <RunExplorer />
              ) : activeView === 'data' ? (
                <DataExplorer />
              ) : activeView === 'observability' ? (
                <ObservabilityExplorer />
              ) : activeView === 'system' ? (
                <SystemExplorer />
              ) : (
                <ChatArea />
              )}
            </Fragment>
          )}
        </div>
      </div>
    </div>
  )
}

export default function Home() {
  return (
    <Suspense
      fallback={
        <p role="status" className="p-6 text-sm text-muted">
          Loading workspace…
        </p>
      }
    >
      <ConnectionManager>
        <NavigationProvider>
          <ViewsProvider>
            <Workspace />
          </ViewsProvider>
        </NavigationProvider>
      </ConnectionManager>
    </Suspense>
  )
}
