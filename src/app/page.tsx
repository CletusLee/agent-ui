'use client'
import Sidebar from '@/components/chat/Sidebar/Sidebar'
import { ChatArea } from '@/components/chat/ChatArea'
import { Fragment, Suspense } from 'react'
import { useStore } from '@/store'
import WorkflowExplorer from '@/components/workflows/WorkflowExplorer'
import AgentExplorer from '@/components/factory/AgentExplorer'
import RunExplorer from '@/components/runs/RunExplorer'
import DataExplorer from '@/components/data/DataExplorer'
import ObservabilityExplorer from '@/components/observability/ObservabilityExplorer'
import SystemExplorer from '@/components/system/SystemExplorer'
import Overview from '@/components/overview/Overview'
import ToolsExplorer from '@/components/catalog/ToolsExplorer'

export default function Home() {
  const activeView = useStore((state) => state.activeView)
  const authVersion = useStore((state) => state.authVersion)
  const selectedEndpoint = useStore((state) => state.selectedEndpoint)
  const isEndpointActive = useStore((state) => state.isEndpointActive)
  const authToken = useStore((state) => state.authToken)
  const isConnected = isEndpointActive && authToken.trim().length > 0
  const viewLabels: Record<string, string> = {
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
  return (
    <Suspense fallback={<div>Loading...</div>}>
      <div className="flex h-screen min-h-0 overflow-hidden bg-background/80">
        <Sidebar />
        <div className="agent-ui-frame flex min-h-0 min-w-0 flex-1 flex-col">
          <header className="agent-ui-topbar">
            <div className="agent-ui-context" aria-label="Current workspace">
              <span>Agno Factory</span>
              <span className="agent-ui-separator" aria-hidden="true">/</span>
              <span className="truncate">{viewLabels[activeView] || 'Workspace'}</span>
            </div>
            <div
              className="agent-ui-connection"
              data-connected={isConnected ? 'true' : 'false'}
              aria-label={isConnected ? `Connected to ${selectedEndpoint}` : 'AgentOS disconnected'}
            >
              {isConnected ? 'AgentOS connected' : 'AgentOS disconnected'}
            </div>
          </header>
          <div className="agent-ui-content flex min-h-0 min-w-0 flex-1">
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
    </Suspense>
  )
}
