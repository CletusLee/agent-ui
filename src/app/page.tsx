'use client'
import Sidebar from '@/components/chat/Sidebar/Sidebar'
import { ChatArea } from '@/components/chat/ChatArea'
import { Fragment, Suspense, useRef } from 'react'
import { useSearchParams } from 'next/navigation'
import { useStore } from '@/store'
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
  system: 'System'
}

type WorkspaceView = keyof typeof viewLabels

function Workspace() {
  const searchParams = useSearchParams()
  const requestedView = searchParams.get('view')
  const activeView = requestedView && Object.hasOwn(viewLabels, requestedView)
    ? requestedView as WorkspaceView
    : (searchParams.has('agent') || searchParams.has('team') || searchParams.has('session') ? 'chat' : 'overview')
  const workspaceRef = useRef<HTMLDivElement>(null)
  const authVersion = useStore((state) => state.authVersion)
  const selectedEndpoint = useStore((state) => state.selectedEndpoint)
  const isEndpointActive = useStore((state) => state.isEndpointActive)
  const authToken = useStore((state) => state.authToken)
  const isConnected = isEndpointActive && authToken.trim().length > 0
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
      <Sidebar />
      <div className="agent-ui-frame flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="agent-ui-topbar">
          <div className="agent-ui-context" aria-label="Current workspace">
            <span className="hidden whitespace-nowrap min-[420px]:inline">Agno Factory</span>
            <span className="agent-ui-separator hidden min-[420px]:inline" aria-hidden="true">/</span>
            <span className="truncate">{viewLabels[activeView]}</span>
          </div>
          <div
            className="agent-ui-connection"
            data-connected={isConnected ? 'true' : 'false'}
            aria-label={isConnected ? `Connected to ${selectedEndpoint}` : 'AgentOS disconnected'}
          >
            <span className="hidden min-[420px]:inline">
              {isConnected ? 'AgentOS connected' : 'AgentOS disconnected'}
            </span>
            <span className="min-[420px]:hidden">
              {isConnected ? 'Connected' : 'Disconnected'}
            </span>
          </div>
        </header>
        <div
          id="workspace-content"
          ref={workspaceRef}
          tabIndex={-1}
          className="agent-ui-content flex min-h-0 min-w-0 flex-1"
        >
          <Fragment key={`${selectedEndpoint}:${authVersion}`}>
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
        </div>
      </div>
    </div>
  )
}

export default function Home() {
  return (
    <Suspense fallback={<p role="status" className="p-6 text-sm text-muted">Loading workspace…</p>}>
      <Workspace />
    </Suspense>
  )
}
