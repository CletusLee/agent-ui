'use client'

import { MessageSquare } from 'lucide-react'
import { useQueryState } from 'nuqs'
import { useCapabilities } from '@/hooks/useCapabilities'
import { chatHistoryIssue } from '@/control/workspaceRoutes'

import { useStore } from '@/store'

const ChatBlankState = () => {
  const [agent] = useQueryState('agent')
  const [team] = useQueryState('team')
  const [session] = useQueryState('session')
  const [dbId] = useQueryState('db_id')
  const { agents, teams, isEndpointActive, isEndpointLoading, chatHistoryState } = useStore()
  const selectedComponent = (team ? teams : agents).find((item) => item.id === (team || agent))
  const history = chatHistoryState?.sessionId === session && chatHistoryState?.dbId === dbId ? chatHistoryState : null
  const unavailable = chatHistoryIssue(useCapabilities())
  const historyLoading = Boolean(!unavailable && session && dbId && (!history || history.phase === 'loading'))
  const title = isEndpointLoading
    ? 'Connecting to AgentOS'
    : !isEndpointActive
      ? 'Connect to AgentOS'
      : !selectedComponent
        ? 'Choose an Agent or Team'
        : unavailable && session ? 'Conversation unavailable'
        : historyLoading ? 'Loading conversation…'
          : history?.phase === 'error' ? 'Could not load the conversation'
            : session ? 'No messages in this conversation' : 'Start a conversation'
  const description = isEndpointLoading
    ? 'Loading available Agents and Teams.'
    : !isEndpointActive
      ? 'Set the endpoint and token in the sidebar to open a conversation.'
      : !selectedComponent
        ? 'Choose a component from the sidebar to compose a message.'
        : unavailable ? session ? 'Choose New Chat to start a live conversation.' : 'Send a message to start a live conversation.'
        : historyLoading ? 'Reading the saved session from AgentOS.'
          : history?.phase === 'error' ? 'Retry this session or choose another one in the sidebar.'
            : session ? 'Send a message below or open another session from the sidebar.' : 'Send a message or open a saved session from the sidebar.'

  return (
    <div role="status" className="mx-auto flex min-h-56 max-w-lg flex-col items-center justify-center px-4 py-8 text-center">
      <span className="mb-4 grid size-11 place-items-center rounded-lg border border-brand/20 bg-accent text-brand">
        <MessageSquare aria-hidden="true" className="size-5" />
      </span>
      <h2 className="text-xl font-semibold leading-tight tracking-tight text-primary">{title}</h2>
      <p className="mt-2 max-w-md text-sm leading-6 text-muted">{description}</p>
    </div>
  )
}

export default ChatBlankState
