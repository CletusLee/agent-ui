'use client'
import ConnectionManager, {
  ConnectPrompt,
  HistoryPrompt,
  Switcher
} from '@/components/control/ConnectionManager'
import ConnectionSource from '@/components/control/ConnectionSource'
import ControlPlane from '@/components/control/ControlPlane'
import '@/app/control.css'
import { NavigationProvider, useNavigate, useWorkspaceRevision } from '@/control/useNavigate'
import { runsIssue, workspaceAccess, workspaceName } from '@/control/workspaceRoutes'
import { recheckAgentOSConnectivity } from '@/control/transport'
import { useCapabilities } from '@/hooks/useCapabilities'
import { ViewsProvider, MyViews, SharedView } from '@/views/SavedViews'
import GlobalSearch from '@/search/GlobalSearch'
import Sidebar from '@/components/chat/Sidebar/Sidebar'
import { ChatArea } from '@/components/chat/ChatArea'
import { Fragment, Suspense, useEffect, useRef } from 'react'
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
import { ManagedHeaderControls, ManagedProvider } from '@/components/managed/ManagedContext'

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

function Unavailable({ title, reason }: { title: string; reason: string }) {
  const heading = useRef<HTMLHeadingElement>(null)
  const navigate = useNavigate()
  useEffect(() => {
    if (!document.querySelector('[aria-modal=true]')) heading.current?.focus()
  }, [])
  return (
    <main className="cp cp-page">
      <section className="cp-panel mx-auto max-w-2xl p-5">
        <h1 ref={heading} tabIndex={-1}>{title} unavailable</h1>
        <p role="status" className="my-4">{reason}</p>
        <div className="cp-flex flex-wrap">
          <button className="cp-btn" onClick={() => void navigate(new URLSearchParams({ view: 'overview' }))}>
            Open Overview
          </button>
          <button className="cp-btn" onClick={() => void navigate(new URLSearchParams({ view: 'system', system_section: 'capabilities' }))}>
            Check capabilities
          </button>
        </div>
      </section>
    </main>
  )
}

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
  const agentOSOffline = useStore((state) => state.agentOSOffline)
  const routeFence = useStore((state) => state.routeFence)
  const scope = useStore((state) => state.cursorScope)
  const ready =
    useStore((state) => state.hydrated) &&
    routeFence === null &&
    !previousResource(scope)
  const isConnected = isEndpointActive && ready
  const blocked = useStore((state) => state.blockedView !== null)
  const caps = useCapabilities()
  const access = workspaceAccess(activeView, caps)
  const issue = access.reason || (activeView === 'runs' && runsIssue(searchParams, caps))
  const title = workspaceName(activeView, caps) || viewLabels[activeView]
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
              Agent UI
            </span>
            <span
              className="agent-ui-separator hidden min-[420px]:inline"
              aria-hidden="true"
            >
              /
            </span>
            <span className="truncate">{shared ? 'Shared view' : title}</span>
          </div>
          <div className="agent-ui-actions">
            <GlobalSearch />
            <MyViews />
          </div>
          <Switcher />
          <ConnectionSource ready={ready} />
          <ManagedHeaderControls inFleet={activeView === 'control' && !searchParams.get('control_tab')} />
        </header>
        {agentOSOffline && <p role="status" className="cp-warning">
          Cannot reach AgentOS. Check your connection and try again.{' '}
          <button type="button" className="underline" onClick={recheckAgentOSConnectivity}>Check connection again</button>
        </p>}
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
          ) : issue ? (
            <Unavailable title={viewLabels[activeView]} reason={issue} />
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

export default function DirectApp({ mode = 'direct' }: { mode?: 'direct' | 'managed' }) {
  return (
    <Suspense
      fallback={
        <p role="status" className="p-6 text-sm text-muted">
          Loading workspace…
        </p>
      }
    >
      <ManagedProvider mode={mode}>
        <ConnectionManager>
          <NavigationProvider>
            <ViewsProvider>
              <Workspace />
            </ViewsProvider>
          </NavigationProvider>
        </ConnectionManager>
      </ManagedProvider>
    </Suspense>
  )
}
