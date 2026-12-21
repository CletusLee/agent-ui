'use client'

import { useEffect } from 'react'
import { Bot, Database, MessageSquare, Users } from 'lucide-react'
import { parseAsString, useQueryStates } from 'nuqs'

import { useStore } from '@/store'
import { chatHistoryIssue } from '@/control/workspaceRoutes'
import { useCapabilities, useRunRestriction } from '@/hooks/useCapabilities'
import { useManaged } from '@/components/managed/ManagedContext'
import ChatInput from './ChatInput'
import MessageArea from './MessageArea'

const ChatArea = () => {
  const [{ agent, team, db_id: dbId, session }, setQuery] = useQueryStates({
    agent: parseAsString,
    team: parseAsString,
    db_id: parseAsString,
    session: parseAsString
  })
  const { agents, teams, isEndpointActive, isEndpointLoading, setMode, sessionsData, messages, isStreaming } = useStore()
  const caps = useCapabilities()
  const managed = useManaged()
  const componentId = team || agent
  const component = (team ? teams : agents).find((item) => item.id === componentId)
  const directory = team ? 'teams' : 'agents'
  const run = team ? 'teamRun' : 'agentRun'
  const historyIssue = chatHistoryIssue(caps)
  const hasHistory = Boolean(dbId && !historyIssue)
  const staleSession = session && !hasHistory && !isStreaming && !messages.length
  const savedSession = hasHistory && sessionsData?.find((entry) => entry.session_id === session)
  const directoryFailed = !caps.allowed(directory) || ['error', 'restricted'].includes(caps.status(directory))
  const restriction = useRunRestriction(team ? 'team' : 'agent', componentId)
  const managedRunAllowed = managed.mode !== 'managed' || Boolean(
    managed.runtimes.find((runtime) => runtime.id === managed.activeRuntimeId)?.allowedActions.includes('runtime.run')
  )
  const canRun = managedRunAllowed && caps.allowed(run) && !restriction
  const model = [component?.model?.provider, component?.model?.model].filter(Boolean).join(' · ')
  const ChatIcon = team ? Users : agent ? Bot : MessageSquare

  useEffect(() => {
    if (!componentId) return
    setMode(team ? 'team' : 'agent')
    if (!dbId && component?.db_id) {
      void setQuery({ db_id: component.db_id })
    }
  }, [component?.db_id, componentId, dbId, setMode, setQuery, team])

  return (
    <main className="m-1.5 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-3 border-b border-primary/10 bg-card px-4 py-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-brand/20 bg-accent text-brand">
            <ChatIcon aria-hidden="true" className="size-5" />
          </span>
          <div className="min-w-0">
            <h1 className="break-words !text-xl text-primary [overflow-wrap:anywhere]">{component?.name || componentId || 'Chat'}</h1>
            {(componentId || model) && (
              <p className="mt-1 break-words text-xs text-muted [overflow-wrap:anywhere]">
                {[team ? 'Team' : 'Agent', model].filter(Boolean).join(' · ')}
              </p>
            )}
          </div>
        </div>
        {componentId && hasHistory && (
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted">
            {dbId && (
              <span className="inline-flex min-w-0 items-center gap-1.5 rounded-md border border-primary/10 bg-primaryAccent/60 px-2 py-1" title={'Database: ' + dbId}>
                <Database aria-hidden="true" className="size-3.5 shrink-0" />
                <span className="break-all">{dbId}</span>
              </span>
            )}
            {session && (
              <span className="min-w-0 break-all rounded-md border border-primary/10 bg-primaryAccent/60 px-2 py-1" title={'Session: ' + session}>
                {(savedSession && savedSession.session_name) || session}
              </span>
            )}
          </div>
        )}
      </header>

      {!isEndpointLoading && componentId && (!component || directoryFailed) ? (
        <p className="p-3 text-sm" role="status">
          {directoryFailed ? caps.reason(directory) : 'This component is no longer listed.'} Choose an available Agent or Team in the sidebar.
        </p>
      ) : component && !canRun ? (
        <p className="p-3 text-sm" role="status">{!managedRunAllowed ? 'Your role cannot start runs. Contact an administrator.' : restriction || caps.reason(run)}</p>
      ) : !isEndpointLoading && (component || session) && !hasHistory ? (
        <p className="p-3 text-xs text-muted" role="status">
          {historyIssue || 'No session database is selected.'}{' '}
          {staleSession
            ? 'This conversation cannot be restored. Choose New Chat to start a live conversation.'
            : 'Live chat is available. History may be lost on reload.'}
        </p>
      ) : null}
      <MessageArea />
      <div className="min-w-0 shrink-0 border-t border-primary/10 bg-card px-3 py-3 sm:px-6">
        <ChatInput
          key={String(componentId || '')}
          hasHistory={hasHistory}
          canSend={Boolean(isEndpointActive && component && canRun) && !directoryFailed && !isEndpointLoading && !staleSession}
        />
      </div>
    </main>
  )
}

export default ChatArea
