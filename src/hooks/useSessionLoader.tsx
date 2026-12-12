import { useCallback, useRef } from 'react'
import { getSessionAPI, getAllSessionsAPI } from '@/api/os'
import { useStore } from '../store'
import {
  ChatMessage,
  InputMediaAttachment,
  SessionRunRecord,
  ToolCall,
  ReasoningMessage,
  ChatEntry
} from '@/types/os'
import { getJsonMarkdown } from '@/lib/utils'
import { mergeSessionList } from './sessionList'

interface SessionResponse {
  session_id: string
  agent_id: string
  user_id: string | null
  runs?: ChatEntry[]
  memory: {
    runs?: ChatEntry[]
    chats?: ChatEntry[]
  }
  agent_data: Record<string, unknown>
}

const inputMediaAttachments = (
  media: SessionRunRecord['input_media']
): InputMediaAttachment[] => {
  if (!media || typeof media !== 'object') return []

  const categories = [
    ['images', 'image'],
    ['videos', 'video'],
    ['audios', 'audio'],
    ['files', 'file']
  ] as const

  return categories.flatMap(([field, kind]) => {
    const values = media[field]
    if (!Array.isArray(values)) return []

    return values.flatMap((value, index) => {
      if (!value || typeof value !== 'object') {
        if (typeof value !== 'string') return []
        const withoutQuery = value.split(/[?#]/, 1)[0]
        const candidate = withoutQuery.split('/').pop()
        const name =
          candidate && candidate.length <= 120 && !candidate.startsWith('data:')
            ? candidate
            : `${kind} ${index + 1}`
        return [{ kind, name }]
      }

      const record = value as Record<string, unknown>
      const name = [record.filename, record.name, record.file_name]
        .find((candidate) => typeof candidate === 'string' && candidate.trim())
      const url = typeof record.url === 'string' && /^https?:\/\//i.test(record.url) ? record.url : undefined
      const urlName = url?.split(/[?#]/, 1)[0].split('/').pop()
      const mimeType =
        typeof record.mime_type === 'string' ? record.mime_type : undefined
      const size = typeof record.size === 'number' ? record.size : undefined
      const id = typeof record.id === 'string' ? record.id : undefined
      const content =
        typeof record.content === 'string' && record.content.length <= 4 * 1024 * 1024
          ? record.content
          : undefined

      return [
        {
          kind,
          name:
            (typeof name === 'string' && name) ||
            (urlName && urlName.length <= 120 ? urlName : undefined) ||
            id ||
            `${kind} ${index + 1}`,
          mime_type: mimeType,
          size,
          url,
          content
        }
      ]
    })
  })
}

interface LoaderArgs {
  entityType: 'agent' | 'team' | null
  agentId?: string | null
  teamId?: string | null
  dbId: string | null
}

const useSessionLoader = () => {
  const sessionsRequestIdRef = useRef(0)
  const sessionRequestIdRef = useRef(0)
  const scope = useStore(state=>state.scope)
  const setMessages = useStore((state) => state.setMessages)
  const selectedEndpoint = useStore((state) => state.selectedEndpoint)
  const authToken = useStore((state) => state.authToken)
  const setIsSessionsLoading = useStore((state) => state.setIsSessionsLoading)
  const setSessionsData = useStore((state) => state.setSessionsData)
  const setSessionsError = useStore((state) => state.setSessionsError)
  const setChatHistoryState = useStore((state) => state.setChatHistoryState)

  const invalidateSessionsRequest = useCallback(() => {
    sessionsRequestIdRef.current += 1
    setIsSessionsLoading(false)
  }, [setIsSessionsLoading])

  const invalidateSessionRequest = useCallback(() => {
    sessionRequestIdRef.current += 1
  }, [])

  const getSessions = useCallback(
    async ({ entityType, agentId, teamId, dbId }: LoaderArgs) => {
      const requestId = ++sessionsRequestIdRef.current
      const selectedId = entityType === 'agent' ? agentId : teamId
      if (!selectedEndpoint || !entityType || !selectedId || !dbId) {
        if (!scope.signal.aborted && requestId === sessionsRequestIdRef.current) {
          setIsSessionsLoading(false)
        }
        return
      }

      try {
        setIsSessionsLoading(true)
        setSessionsError(null)

        const atRequest = useStore.getState().sessionsData
        const sessions = await getAllSessionsAPI(
          selectedEndpoint,
          entityType,
          selectedId,
          dbId,
          authToken
        )
        if (scope.signal.aborted || requestId !== sessionsRequestIdRef.current) return
        setSessionsData((current) =>
          mergeSessionList(atRequest, current, sessions.data)
        )
      } catch (error) {
        if (scope.signal.aborted || requestId !== sessionsRequestIdRef.current) return
        setSessionsError(
          error instanceof Error ? error.message : 'Unable to load sessions.'
        )
      } finally {
        if (!scope.signal.aborted && requestId === sessionsRequestIdRef.current) {
          setIsSessionsLoading(false)
        }
      }
    },
    [
      selectedEndpoint,
      scope,
      authToken,
      setSessionsData,
      setIsSessionsLoading,
      setSessionsError
    ]
  )

  const getSession = useCallback(
    async (
      { entityType, agentId, teamId, dbId }: LoaderArgs,
      sessionId: string
    ) => {
      const requestId = ++sessionRequestIdRef.current
      const selectedId = entityType === 'agent' ? agentId : teamId
      if (
        !selectedEndpoint ||
        !sessionId ||
        !entityType ||
        !selectedId ||
        !dbId
      )
        return

      setChatHistoryState({ sessionId, dbId, phase: 'loading' })
      try {
        const response: SessionResponse = await getSessionAPI(
          selectedEndpoint,
          entityType,
          sessionId,
          dbId,
          authToken
        )
        if (scope.signal.aborted || requestId !== sessionRequestIdRef.current) return undefined
        if (response) {
          if (Array.isArray(response)) {
            const messagesFor = response.flatMap((run) => {
              if (!run || run.parent_run_id || (run.session_id && run.session_id !== sessionId)) return []
              const componentId = entityType === 'team' ? run.team_id : run.agent_id
              if (componentId && componentId !== selectedId) return []
              const filteredMessages: ChatMessage[] = []

              if (run) {
                const attachments = inputMediaAttachments(run.input_media)
                filteredMessages.push({
                  role: 'user',
                  content: run.run_input?.input_content ?? run.run_input ?? '',
                  run_id: run.run_id,
                  attachments,
                  created_at: run.created_at
                })
              }

              if (run) {
                const toolCalls = [
                  ...(run.tools ?? []),
                  ...(run.extra_data?.reasoning_messages ?? []).reduce(
                    (acc: ToolCall[], msg: ReasoningMessage) => {
                      if (msg.role === 'tool') {
                        acc.push({
                          role: msg.role,
                          content: msg.content,
                          tool_call_id: msg.tool_call_id ?? '',
                          tool_name: msg.tool_name ?? '',
                          tool_args: msg.tool_args ?? {},
                          tool_call_error: msg.tool_call_error ?? false,
                          metrics: msg.metrics ?? { time: 0 },
                          created_at:
                            msg.created_at ?? Math.floor(Date.now() / 1000)
                        })
                      }
                      return acc
                    },
                    []
                  )
                ]

                filteredMessages.push({
                  role: 'agent',
                  content: (run.content as string) ?? '',
                  run_id: run.run_id,
                  run_status: typeof run.status === 'string' ? run.status : undefined,
                  tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
                  extra_data: run.extra_data,
                  images: run.images,
                  videos: run.videos,
                  audio: run.audio,
                  response_audio: run.response_audio,
                  created_at: run.created_at
                })
              }
              return filteredMessages
            })

            const processedMessages = messagesFor.map(
              (message: ChatMessage) => {
                if (Array.isArray(message.content)) {
                  const textContent = message.content
                    .filter((item: { type: string }) => item.type === 'text')
                    .map((item) => item.text)
                    .join(' ')

                  return {
                    ...message,
                    content: textContent
                  }
                }
                if (typeof message.content !== 'string') {
                  return {
                    ...message,
                    content: getJsonMarkdown(message.content)
                  }
                }
                return message
              }
            )

            const previousMessages = useStore.getState().messages
            const mergedMessages = processedMessages.map((message) => {
              if (message.role !== 'agent' || message.content || !message.run_id) return message
              const streamed = previousMessages.find((previous) => previous.role === 'agent' && previous.run_id === message.run_id)
              return streamed?.content ? { ...message, content: streamed.content } : message
            })
            setMessages(mergedMessages)
            setChatHistoryState({ sessionId, dbId, phase: 'ready' })
            return mergedMessages
          }
        }
        setChatHistoryState({ sessionId, dbId, phase: 'error', message: 'AgentOS did not return a conversation.' })
        return null
      } catch (error) {
        if (scope.signal.aborted || requestId !== sessionRequestIdRef.current) return undefined
        setChatHistoryState({
          sessionId, dbId, phase: 'error',
          message: error instanceof Error ? error.message : 'Unable to load this conversation.'
        })
        return null
      }
    },
    [scope, selectedEndpoint, authToken, setMessages, setChatHistoryState]
  )

  return {
    getSession,
    getSessions,
    invalidateSessionRequest,
    invalidateSessionsRequest
  }
}

export default useSessionLoader
