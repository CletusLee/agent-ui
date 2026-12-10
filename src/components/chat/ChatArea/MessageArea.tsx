'use client'

import { useStore } from '@/store'
import Messages from './Messages'
import ScrollToBottom from '@/components/chat/ChatArea/ScrollToBottom'
import { StickToBottom } from 'use-stick-to-bottom'
import { useQueryState } from 'nuqs'

const MessageArea = () => {
  const { messages, chatHistoryState, isEndpointActive, isStreaming } = useStore()
  const [session] = useQueryState('session')
  const [runId] = useQueryState('run_id')
  const [dbId] = useQueryState('db_id')
  const historyMatches = chatHistoryState?.sessionId === session && chatHistoryState?.dbId === dbId
  const hasCurrentStream = isStreaming || Boolean(runId && messages.at(-1)?.run_id === runId)
  const showSavedMessages = !session || !dbId || !isEndpointActive || hasCurrentStream ||
    (historyMatches && chatHistoryState?.phase === 'ready')
  const visibleMessages = showSavedMessages ? messages : []

  return (
    <StickToBottom
      className="relative flex min-h-0 w-full min-w-0 flex-1 flex-col bg-primaryAccent/35"
      resize="smooth"
      initial="smooth"
    >
      <StickToBottom.Content className={'flex min-h-full w-full min-w-0 flex-col ' + (visibleMessages.length === 0 ? 'justify-center' : 'justify-start')}>
        <div className="mx-auto w-full min-w-0 max-w-4xl px-3 py-5 sm:px-6 sm:py-6">
          <Messages messages={visibleMessages} />
        </div>
      </StickToBottom.Content>
      <ScrollToBottom />
    </StickToBottom>
  )
}

export default MessageArea
