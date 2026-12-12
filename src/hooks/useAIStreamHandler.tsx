import { useCallback } from 'react'

import { APIRoutes } from '@/api/routes'
import { recordRunResult } from '@/control/transport'
import { cancelAgentRunAPI, cancelTeamRunAPI } from '@/api/os'

import useChatActions from '@/hooks/useChatActions'
import { cursorPrefix, useStore } from '../store'
import { RunEvent, RunResponseContent, type RunResponse } from '@/types/os'
import { constructEndpointUrl } from '@/lib/constructEndpointUrl'
import useAIResponseStream from './useAIResponseStream'
import { ToolCall } from '@/types/os'
import { useQueryState } from 'nuqs'
import { formatStreamContent, getJsonMarkdown } from '@/lib/utils'

type ActiveChatRun = {
  endpoint: string
  mode: 'agent' | 'team'
  componentId: string | null
  runId: string | null
  sessionId: string | null
}

const getChatRunCursorKey = (run: ActiveChatRun) =>
  `agent-ui:chat-run-cursor:${[
    cursorPrefix(),
    run.endpoint,
    run.mode,
    run.componentId ?? '',
    run.sessionId ?? '',
    run.runId ?? ''
  ].map(encodeURIComponent).join(':')}`

const saveChatRunCursor = (run: ActiveChatRun, eventIndex: number) => {
  if (typeof window === 'undefined' || !run.runId || !run.sessionId) return
  try {
    window.sessionStorage.setItem(getChatRunCursorKey(run), String(eventIndex))
  } catch {
    // Resuming remains available only when the tab can store an event cursor.
  }
}

export const readChatRunCursor = (run: ActiveChatRun): number | undefined => {
  if (typeof window === 'undefined' || !run.runId || !run.sessionId) return
  try {
    const stored = window.sessionStorage.getItem(getChatRunCursorKey(run))
    if (stored === null) return
    const eventIndex = Number(stored)
    return Number.isInteger(eventIndex) && eventIndex >= 0
      ? eventIndex
      : undefined
  } catch {
    return
  }
}

const clearChatRunCursor = (run: ActiveChatRun) => {
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.removeItem(getChatRunCursorKey(run))
  } catch {
    // Ignore unavailable tab storage.
  }
}

const canRecoverStreamError = (error: Error) => {
  const status = Number(error.message.match(/AgentOS returned (\d{3})/)?.[1])
  return !status || status >= 500
}

const isRootChunk = (chunk: RunResponse, run: ActiveChatRun, isRootStartEvent: boolean) => {
  if (chunk.session_id && run.sessionId && chunk.session_id !== run.sessionId) return false
  // Member events sometimes omit a run ID. Only the selected component's
  // lifecycle can complete, fail or pause its stream.
  if (run.mode === 'team'
    ? [RunEvent.RunStarted, RunEvent.RunCompleted, RunEvent.RunError, RunEvent.RunCancelled, RunEvent.RunPaused].includes(chunk.event)
    : [RunEvent.TeamRunStarted, RunEvent.TeamRunCompleted, RunEvent.TeamRunError, RunEvent.TeamRunCancelled, RunEvent.TeamRunPaused].includes(chunk.event)
  ) return false
  if (!chunk.run_id) return true
  return run.runId ? chunk.run_id === run.runId : isRootStartEvent
}

const useAIChatStreamHandler = () => {
  const isStopping = useStore((state) => state.isStoppingRun)
  const setActiveChatRun = useStore((state) => state.setActiveChatRun)
  const setPausedChatRun = useStore((state) => state.setPausedChatRun)
  const setRecoverableChatRun = useStore(
    (state) => state.setRecoverableChatRun
  )
  const setIsStopping = useStore((state) => state.setIsStoppingRun)
  const setMessages = useStore((state) => state.setMessages)
  const { addMessage, focusChatInput } = useChatActions()
  const [agentId] = useQueryState('agent')
  const [teamId] = useQueryState('team')
  const [sessionId, setSessionId] = useQueryState('session')
  const [runId, setRunId] = useQueryState('run_id')
  const selectedEndpoint = useStore((state) => state.selectedEndpoint)
  const authToken = useStore((state) => state.authToken)
  const mode = useStore((state) => state.mode)
  const setStreamingErrorMessage = useStore(
    (state) => state.setStreamingErrorMessage
  )
  const setStreamingActivityMessage = useStore(
    (state) => state.setStreamingActivityMessage
  )
  const setIsStreaming = useStore((state) => state.setIsStreaming)
  const setStreamController = useStore((state) => state.setStreamController)
  const setSessionsData = useStore((state) => state.setSessionsData)
  const { streamResponse } = useAIResponseStream()

  const restoreRecoverableRun = useCallback(() => {
    const runMode = teamId ? 'team' : 'agent'
    const componentId = teamId ?? agentId
    if (!runId || !sessionId || !componentId) {
      setRecoverableChatRun(null)
      return false
    }
    if (useStore.getState().isStreaming) {
      return false
    }

    const messages = useStore.getState().messages
    const latestUserMessage = messages[messages.length - 2]
    const latestAgentMessage = messages[messages.length - 1]
    if (
      latestUserMessage?.role !== 'user' ||
      latestAgentMessage?.role !== 'agent' ||
      latestUserMessage.run_id !== runId ||
      latestAgentMessage.run_id !== runId
    ) {
      setRecoverableChatRun(null)
      return false
    }

    const candidate: ActiveChatRun = {
      endpoint: constructEndpointUrl(selectedEndpoint),
      mode: runMode,
      componentId,
      runId,
      sessionId
    }
    const savedStatus = latestAgentMessage.run_status?.toUpperCase()
    if (savedStatus === 'PAUSED') {
      setRecoverableChatRun(null)
      setPausedChatRun(candidate)
      return true
    }
    if (savedStatus && ['COMPLETED', 'CANCELLED', 'ERROR', 'FAILED'].includes(savedStatus)) {
      clearChatRunCursor(candidate)
    }
    if (readChatRunCursor(candidate) === undefined) {
      setRecoverableChatRun(null)
      return false
    }

    setPausedChatRun(null)
    setRecoverableChatRun(candidate)
    return true
  }, [
    teamId,
    agentId,
    runId,
    sessionId,
    selectedEndpoint,
    setPausedChatRun,
    setRecoverableChatRun
  ])

  const stopRun = useCallback(async () => {
    const state = useStore.getState()
    if (state.isStoppingRun) return 'inactive' as const

    const controller = state.streamController
    if (!controller) return 'inactive' as const

    setIsStopping(true)
    try {
      const activeRun = useStore.getState().activeChatRun
      if (!activeRun?.runId || !activeRun.componentId) {
        controller.abort()
        return 'local-only' as const
      }

      const response =
        activeRun.mode === 'team'
          ? await cancelTeamRunAPI(
              activeRun.endpoint,
              activeRun.componentId,
              activeRun.runId,
              activeRun.sessionId ?? undefined,
              state.authToken
            )
          : await cancelAgentRunAPI(
              activeRun.endpoint,
              activeRun.componentId,
              activeRun.runId,
              activeRun.sessionId ?? undefined,
              state.authToken
            )

      if (!response.ok) {
        const detail = (await response.text()).trim()
        throw new Error(
          `AgentOS returned ${response.status}${detail ? `: ${detail}` : ''}`
        )
      }

      if (state.scope.signal.aborted) return 'inactive' as const
      clearChatRunCursor(activeRun)
      if (useStore.getState().streamController === controller) {
        setPausedChatRun(null)
        setRecoverableChatRun(null)
        setMessages((messages) => messages.map((message) =>
          message.role === 'agent' && message.run_id === activeRun.runId
            ? { ...message, run_status: 'CANCELLED' }
            : message
        ))
      }
      controller.abort()
      return 'cancelled' as const
    } finally {
      if (!state.scope.signal.aborted) setIsStopping(false)
    }
  }, [setIsStopping, setMessages, setPausedChatRun, setRecoverableChatRun])

  const updateMessagesWithErrorState = useCallback(() => {
    setMessages((prevMessages) => {
      const newMessages = [...prevMessages]
      const lastMessage = newMessages[newMessages.length - 1]
      if (lastMessage && lastMessage.role === 'agent') {
        lastMessage.streamingError = true
      }
      return newMessages
    })
  }, [setMessages])

  /**
   * Processes a new tool call and adds it to the message
   * @param toolCall - The tool call to add
   * @param prevToolCalls - The previous tool calls array
   * @returns Updated tool calls array
   */
  const processToolCall = useCallback(
    (toolCall: ToolCall, prevToolCalls: ToolCall[] = []) => {
      const toolCallId =
        toolCall.tool_call_id || `${toolCall.tool_name}-${toolCall.created_at}`

      const existingToolCallIndex = prevToolCalls.findIndex(
        (tc) =>
          (tc.tool_call_id && tc.tool_call_id === toolCall.tool_call_id) ||
          (!tc.tool_call_id &&
            toolCall.tool_name &&
            toolCall.created_at &&
            `${tc.tool_name}-${tc.created_at}` === toolCallId)
      )
      if (existingToolCallIndex >= 0) {
        const updatedToolCalls = [...prevToolCalls]
        updatedToolCalls[existingToolCallIndex] = {
          ...updatedToolCalls[existingToolCallIndex],
          ...toolCall
        }
        return updatedToolCalls
      } else {
        return [...prevToolCalls, toolCall]
      }
    },
    []
  )

  /**
   * Processes tool calls from a chunk, handling both single tool object and tools array formats
   * @param chunk - The chunk containing tool call data
   * @param existingToolCalls - The existing tool calls array
   * @returns Updated tool calls array
   */
  const processChunkToolCalls = useCallback(
    (
      chunk: RunResponseContent | RunResponse,
      existingToolCalls: ToolCall[] = []
    ) => {
      let updatedToolCalls = [...existingToolCalls]
      // Handle new single tool object format
      if (chunk.tool) {
        updatedToolCalls = processToolCall(chunk.tool, updatedToolCalls)
      }
      // Handle legacy tools array format
      if (chunk.tools && chunk.tools.length > 0) {
        for (const toolCall of chunk.tools) {
          updatedToolCalls = processToolCall(toolCall, updatedToolCalls)
        }
      }

      return updatedToolCalls
    },
    [processToolCall]
  )

  const continuePausedRun = useCallback(
    async (input = '', background = false) => {
      const pausedRun = useStore.getState().pausedChatRun
      const continueRunId = pausedRun?.runId
      const continueComponentId = pausedRun?.componentId
      const componentId = mode === 'team' ? teamId : agentId
      if (
        !pausedRun ||
        !continueRunId ||
        !continueComponentId ||
        pausedRun.endpoint !== constructEndpointUrl(selectedEndpoint) ||
        pausedRun.mode !== mode ||
        pausedRun.componentId !== componentId ||
        pausedRun.sessionId !== sessionId
      ) {
        throw new Error('The paused run is no longer selected in this chat.')
      }

      const streamController = new AbortController()
      const formBody = new URLSearchParams({
        stream: 'true',
        background: String(background)
      })
      if (pausedRun.sessionId) {
        formBody.set('session_id', pausedRun.sessionId)
      }
      if (input.trim()) formBody.set('input', input.trim())

      let activeRun = pausedRun
      setPausedChatRun(null)
      setRecoverableChatRun(null)
      setStreamingErrorMessage('')
      setStreamingActivityMessage('')
      setActiveChatRun(activeRun)
      setStreamController(streamController)
      setIsStreaming(true)

      if (input.trim()) {
        addMessage({
          role: 'user',
          run_id: continueRunId,
          content: input.trim(),
          created_at: Math.floor(Date.now() / 1000)
        })
        addMessage({
          role: 'agent',
          run_id: continueRunId,
          content: '',
          tool_calls: [],
          streamingError: false,
          created_at: Math.floor(Date.now() / 1000) + 1
        })
      }

      try {
        const apiUrl =
          mode === 'team'
            ? APIRoutes.ContinueTeamRun(
                activeRun.endpoint,
                continueComponentId,
                continueRunId
              )
            : APIRoutes.ContinueAgentRun(
                activeRun.endpoint,
                continueComponentId,
                continueRunId
              )
        const headers: Record<string, string> = {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'text/event-stream'
        }
        if (authToken) headers.Authorization = `Bearer ${authToken}`

        await streamResponse({
          apiUrl,
          headers,
          requestBody: formBody,
          signal: streamController.signal,
          onChunk: (chunk: RunResponse) => {
            const isRootStartEvent =
              chunk.event ===
              (activeRun.mode === 'team'
                ? RunEvent.TeamRunStarted
                : RunEvent.RunStarted)
            if (streamController.signal.aborted || useStore.getState().streamController !== streamController ||
                !isRootChunk(chunk, activeRun, isRootStartEvent)) return
            if (
              chunk.run_id &&
              (chunk.run_id === activeRun.runId ||
                (!activeRun.runId && isRootStartEvent))
            ) {
              if (activeRun.runId !== chunk.run_id) {
                activeRun = { ...activeRun, runId: chunk.run_id }
                setActiveChatRun(activeRun)
                setRunId(chunk.run_id)
              }
            }
            if (
              chunk.session_id &&
              (chunk.session_id === activeRun.sessionId ||
                (!activeRun.sessionId && isRootStartEvent))
            ) {
              if (activeRun.sessionId !== chunk.session_id) {
                activeRun = { ...activeRun, sessionId: chunk.session_id }
                setActiveChatRun(activeRun)
                setSessionId(chunk.session_id)
              }
            }
            if (typeof chunk.event_index === 'number') {
              saveChatRunCursor(activeRun, chunk.event_index)
            }

            if (
              chunk.event === RunEvent.ToolCallStarted ||
              chunk.event === RunEvent.TeamToolCallStarted ||
              chunk.event === RunEvent.ToolCallCompleted ||
              chunk.event === RunEvent.TeamToolCallCompleted
            ) {
              setMessages((prevMessages) => {
                const next = [...prevMessages]
                const last = next[next.length - 1]
                if (last?.role === 'agent') {
                  last.tool_calls = processChunkToolCalls(
                    chunk,
                    last.tool_calls
                  )
                }
                return next
              })
            } else if (
              chunk.event === RunEvent.RunContent ||
              chunk.event === RunEvent.TeamRunContent
            ) {
              setStreamingActivityMessage('')
              setMessages((prevMessages) => {
                const next = [...prevMessages]
                const last = next[next.length - 1]
                if (last?.role !== 'agent') return next
                last.content += formatStreamContent(chunk.content)
                last.tool_calls = processChunkToolCalls(
                  chunk,
                  last.tool_calls
                )
                if (chunk.extra_data?.reasoning_steps) {
                  last.extra_data = {
                    ...last.extra_data,
                    reasoning_steps: chunk.extra_data.reasoning_steps
                  }
                }
                if (chunk.extra_data?.references) {
                  last.extra_data = {
                    ...last.extra_data,
                    references: chunk.extra_data.references
                  }
                }
                last.images = chunk.images ?? last.images
                last.videos = chunk.videos ?? last.videos
                last.audio = chunk.audio ?? last.audio
                last.response_audio = chunk.response_audio ?? last.response_audio
                return next
              })
            } else if (chunk.event === RunEvent.RunPaused || chunk.event === RunEvent.TeamRunPaused) {
              setPausedChatRun(activeRun)
              setRecoverableChatRun(null)
              setStreamingActivityMessage('')
            } else if (
              chunk.event === RunEvent.RunError ||
              chunk.event === RunEvent.TeamRunError
            ) {
              setPausedChatRun(activeRun)
              setRecoverableChatRun(null)
              updateMessagesWithErrorState()
              setStreamingErrorMessage(
                typeof chunk.content === 'string'
                  ? chunk.content
                  : 'Error during run'
              )
              setStreamingActivityMessage('')
            } else if (
              chunk.event === RunEvent.RunCancelled ||
              chunk.event === RunEvent.TeamRunCancelled
            ) {
              setPausedChatRun(null)
              setRecoverableChatRun(null)
              clearChatRunCursor(activeRun)
              setStreamingErrorMessage('Run cancelled')
              setStreamingActivityMessage('')
            } else if (
              chunk.event === RunEvent.RunCompleted ||
              chunk.event === RunEvent.TeamRunCompleted
            ) {
              setPausedChatRun(null)
              setRecoverableChatRun(null)
              clearChatRunCursor(activeRun)
              setStreamingActivityMessage('')
              setMessages((prevMessages) => {
                const next = [...prevMessages]
                const last = next[next.length - 1]
                if (last?.role === 'agent') {
                  last.content =
                    typeof chunk.content === 'string'
                      ? chunk.content
                      : chunk.content == null
                        ? last.content
                        : getJsonMarkdown(chunk.content)
                  last.tool_calls = processChunkToolCalls(
                    chunk,
                    last.tool_calls
                  )
                  last.images = chunk.images ?? last.images
                  last.videos = chunk.videos ?? last.videos
                  last.response_audio = chunk.response_audio ?? last.response_audio
                }
                return next
              })
            }
          },
          onError: (error) => {
            if (streamController.signal.aborted || useStore.getState().streamController !== streamController) return
            const canResume =
              canRecoverStreamError(error) &&
              readChatRunCursor(activeRun) !== undefined
            setPausedChatRun(canResume ? null : pausedRun)
            setRecoverableChatRun(canResume ? activeRun : null)
            updateMessagesWithErrorState()
            setStreamingErrorMessage(error.message)
            setStreamingActivityMessage('')
          },
          onComplete: () => {}
        })
      } finally {
        if (useStore.getState().streamController === streamController) {
          setActiveChatRun(null)
          setStreamController(null)
          focusChatInput()
          setIsStreaming(false)
          setStreamingActivityMessage('')
        }
      }
    },
    [
      mode,
      teamId,
      agentId,
      selectedEndpoint,
      sessionId,
      setPausedChatRun,
      setRecoverableChatRun,
      setStreamingErrorMessage,
      setStreamingActivityMessage,
      setActiveChatRun,
      setStreamController,
      setIsStreaming,
      setRunId,
      setSessionId,
      addMessage,
      streamResponse,
      authToken,
      setMessages,
      processChunkToolCalls,
      updateMessagesWithErrorState,
      focusChatInput
    ]
  )

  const resumeInterruptedRun = useCallback(async () => {
    const resumableRun = useStore.getState().recoverableChatRun
    const resumeRunId = resumableRun?.runId
    const resumeComponentId = resumableRun?.componentId
    const currentComponentId = mode === 'team' ? teamId : agentId
    const lastEventIndex = resumableRun
      ? readChatRunCursor(resumableRun)
      : undefined
    if (
      !resumableRun ||
      !resumeRunId ||
      !resumeComponentId ||
      lastEventIndex === undefined ||
      resumableRun.endpoint !== constructEndpointUrl(selectedEndpoint) ||
      resumableRun.mode !== mode ||
      resumableRun.componentId !== currentComponentId ||
      resumableRun.sessionId !== sessionId
    ) {
      throw new Error('The interrupted run cannot be resumed from this chat.')
    }

    const streamController = new AbortController()
    const formBody = new URLSearchParams({
      last_event_index: String(lastEventIndex),
      session_id: resumableRun.sessionId ?? ''
    })
    let activeRun = resumableRun

    setRecoverableChatRun(null)
    setStreamingErrorMessage('')
    setStreamingActivityMessage('')
    setActiveChatRun(activeRun)
    setStreamController(streamController)
    setIsStreaming(true)

    try {
      const apiUrl =
        mode === 'team'
          ? APIRoutes.ResumeTeamRun(
              activeRun.endpoint,
              resumeComponentId,
              resumeRunId
            )
          : APIRoutes.ResumeAgentRun(
              activeRun.endpoint,
              resumeComponentId,
              resumeRunId
            )
      const headers: Record<string, string> = {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'text/event-stream'
      }
      if (authToken) headers.Authorization = `Bearer ${authToken}`

      await streamResponse({
        apiUrl,
        headers,
        requestBody: formBody,
        signal: streamController.signal,
        onChunk: (chunk: RunResponse) => {
          const isRootStartEvent =
            chunk.event ===
            (activeRun.mode === 'team'
              ? RunEvent.TeamRunStarted
              : RunEvent.RunStarted)
          if (streamController.signal.aborted || useStore.getState().streamController !== streamController ||
              !isRootChunk(chunk, activeRun, isRootStartEvent)) return
          if (
            chunk.run_id &&
            (chunk.run_id === activeRun.runId ||
              (!activeRun.runId && isRootStartEvent))
          ) {
            if (activeRun.runId !== chunk.run_id) {
              activeRun = { ...activeRun, runId: chunk.run_id }
              setActiveChatRun(activeRun)
              setRunId(chunk.run_id)
            }
          }
          if (
            chunk.session_id &&
            (chunk.session_id === activeRun.sessionId ||
              (!activeRun.sessionId && isRootStartEvent))
          ) {
            if (activeRun.sessionId !== chunk.session_id) {
              activeRun = { ...activeRun, sessionId: chunk.session_id }
              setActiveChatRun(activeRun)
              setSessionId(chunk.session_id)
            }
          }
          if (typeof chunk.event_index === 'number') {
            saveChatRunCursor(activeRun, chunk.event_index)
          }

          if (
            chunk.event === RunEvent.ToolCallStarted ||
            chunk.event === RunEvent.TeamToolCallStarted ||
            chunk.event === RunEvent.ToolCallCompleted ||
            chunk.event === RunEvent.TeamToolCallCompleted
          ) {
            setMessages((prevMessages) => {
              const next = [...prevMessages]
              const last = next[next.length - 1]
              if (last?.role === 'agent') {
                last.tool_calls = processChunkToolCalls(chunk, last.tool_calls)
              }
              return next
            })
          } else if (
            chunk.event === RunEvent.RunContent ||
            chunk.event === RunEvent.TeamRunContent
          ) {
            setStreamingActivityMessage('')
            setMessages((prevMessages) => {
              const next = [...prevMessages]
              const last = next[next.length - 1]
              if (last?.role !== 'agent') return next
              last.content += formatStreamContent(chunk.content)
              last.tool_calls = processChunkToolCalls(chunk, last.tool_calls)
              last.images = chunk.images ?? last.images
              last.videos = chunk.videos ?? last.videos
              last.audio = chunk.audio ?? last.audio
              last.response_audio = chunk.response_audio ?? last.response_audio
              if (chunk.extra_data?.reasoning_steps) {
                last.extra_data = {
                  ...last.extra_data,
                  reasoning_steps: chunk.extra_data.reasoning_steps
                }
              }
              if (chunk.extra_data?.references) {
                last.extra_data = {
                  ...last.extra_data,
                  references: chunk.extra_data.references
                }
              }
              return next
            })
          } else if (
            chunk.event === RunEvent.UpdatingMemory ||
            chunk.event === RunEvent.MemoryUpdateStarted ||
            chunk.event === RunEvent.MemoryUpdateCompleted ||
            chunk.event === RunEvent.TeamMemoryUpdateStarted ||
            chunk.event === RunEvent.TeamMemoryUpdateCompleted
          ) {
            const activityByEvent: Partial<Record<RunEvent, string>> = {
              [RunEvent.UpdatingMemory]: 'Updating memory…',
              [RunEvent.MemoryUpdateStarted]: 'Saving memory…',
              [RunEvent.MemoryUpdateCompleted]: 'Memory updated',
              [RunEvent.TeamMemoryUpdateStarted]: 'Updating team memory…',
              [RunEvent.TeamMemoryUpdateCompleted]: 'Team memory updated'
            }
            setStreamingActivityMessage(activityByEvent[chunk.event] ?? '')
          } else if (chunk.event === RunEvent.RunPaused || chunk.event === RunEvent.TeamRunPaused) {
            setPausedChatRun(activeRun)
            setRecoverableChatRun(null)
            setStreamingActivityMessage('')
          } else if (
            chunk.event === RunEvent.RunError ||
            chunk.event === RunEvent.TeamRunError
          ) {
            setPausedChatRun(null)
            setRecoverableChatRun(null)
            clearChatRunCursor(activeRun)
            updateMessagesWithErrorState()
            setStreamingErrorMessage(
              typeof chunk.content === 'string'
                ? chunk.content
                : 'Error during run'
            )
            setStreamingActivityMessage('')
          } else if (
            chunk.event === RunEvent.RunCancelled ||
            chunk.event === RunEvent.TeamRunCancelled
          ) {
            setPausedChatRun(null)
            setRecoverableChatRun(null)
            clearChatRunCursor(activeRun)
            setStreamingErrorMessage('Run cancelled')
            setStreamingActivityMessage('')
          } else if (
            chunk.event === RunEvent.RunCompleted ||
            chunk.event === RunEvent.TeamRunCompleted
          ) {
            setPausedChatRun(null)
            setRecoverableChatRun(null)
            clearChatRunCursor(activeRun)
            setStreamingActivityMessage('')
            setMessages((prevMessages) => {
              const next = [...prevMessages]
              const last = next[next.length - 1]
              if (last?.role === 'agent') {
                if (typeof chunk.content === 'string') {
                  last.content = chunk.content
                } else if (chunk.content !== null && chunk.content !== undefined) {
                  last.content = getJsonMarkdown(chunk.content)
                }
                last.tool_calls = processChunkToolCalls(chunk, last.tool_calls)
                last.images = chunk.images ?? last.images
                last.videos = chunk.videos ?? last.videos
                last.response_audio = chunk.response_audio ?? last.response_audio
              }
              return next
            })
          }
        },
        onError: (error) => {
            if (streamController.signal.aborted || useStore.getState().streamController !== streamController) return
          updateMessagesWithErrorState()
          setStreamingErrorMessage(error.message)
          const canResume =
            canRecoverStreamError(error) &&
            readChatRunCursor(activeRun) !== undefined
          setRecoverableChatRun(canResume ? activeRun : null)
          if (!canResume) clearChatRunCursor(activeRun)
          setStreamingActivityMessage('')
        },
        onComplete: () => {}
      })
    } finally {
      if (useStore.getState().streamController === streamController) {
        setActiveChatRun(null)
        setStreamController(null)
        focusChatInput()
        setIsStreaming(false)
        setStreamingActivityMessage('')
      }
    }
  }, [
    mode,
    teamId,
    agentId,
    selectedEndpoint,
    sessionId,
    authToken,
    setRecoverableChatRun,
    setStreamingErrorMessage,
    setStreamingActivityMessage,
    setActiveChatRun,
    setStreamController,
    setIsStreaming,
    setRunId,
    setSessionId,
    streamResponse,
    setMessages,
    processChunkToolCalls,
    setPausedChatRun,
    updateMessagesWithErrorState,
    focusChatInput
  ])

  const handleStreamResponse = useCallback(
    async (input: string | FormData) => {
      const evidenceScope = useStore.getState().evidenceScope.signal
      const operation = mode === 'team' ? 'teamRun' : 'agentRun'
      useStore.getState().streamController?.abort()
      setRunId(null)
      const streamController = new AbortController()
      setStreamController(streamController)
      setIsStreaming(true)
      setStreamingActivityMessage('')
      setPausedChatRun(null)
      setRecoverableChatRun(null)
      const endpointUrl = constructEndpointUrl(selectedEndpoint)
      let activeRun: ActiveChatRun = {
        endpoint: endpointUrl,
        mode,
        componentId: mode === 'team' ? teamId : agentId,
        runId: null,
        sessionId
      }
      setActiveChatRun(activeRun)

      const formData = input instanceof FormData ? input : new FormData()
      if (typeof input === 'string') {
        formData.append('message', input)
      }

      setMessages((prevMessages) => {
        if (prevMessages.length >= 2) {
          const lastMessage = prevMessages[prevMessages.length - 1]
          const secondLastMessage = prevMessages[prevMessages.length - 2]
          if (
            lastMessage.role === 'agent' &&
            lastMessage.streamingError &&
            secondLastMessage.role === 'user'
          ) {
            return prevMessages.slice(0, -2)
          }
        }
        return prevMessages
      })

      addMessage({
        role: 'user',
        content: formData.get('message') as string,
        attachments: formData.getAll('files').flatMap((value) => {
          if (!(value instanceof File)) return []
          const kind = value.type.startsWith('image/')
            ? 'image'
            : value.type.startsWith('video/')
              ? 'video'
              : value.type.startsWith('audio/')
                ? 'audio'
                : 'file'
          return [{ kind, name: value.name, mime_type: value.type, size: value.size }]
        }),
        created_at: Math.floor(Date.now() / 1000)
      })

      addMessage({
        role: 'agent',
        content: '',
        tool_calls: [],
        streamingError: false,
        created_at: Math.floor(Date.now() / 1000) + 1
      })

      let newSessionId = sessionId
      try {
        let RunUrl: string | null = null

        if (mode === 'team' && teamId) {
          RunUrl = APIRoutes.TeamRun(endpointUrl, teamId)
        } else if (mode === 'agent' && agentId) {
          RunUrl = APIRoutes.AgentRun(endpointUrl).replace(
            '{agent_id}',
            encodeURIComponent(agentId)
          )
        }

        if (!RunUrl) {
          updateMessagesWithErrorState()
          setStreamingErrorMessage('Please select an agent or team first.')
          setStreamingActivityMessage('')
          setIsStreaming(false)
          setStreamController(null)
          setActiveChatRun(null)
          return
        }

        formData.append('stream', 'true')
        formData.append('session_id', sessionId ?? '')

        // Create headers with auth token if available
        const headers: Record<string, string> = {}
        if (authToken) {
          headers['Authorization'] = `Bearer ${authToken}`
        }

        await streamResponse({
          apiUrl: RunUrl,
          headers,
          requestBody: formData,
          signal: streamController.signal,
          onChunk: (chunk: RunResponse) => {
            const isRootStartEvent =
              chunk.event ===
              (activeRun.mode === 'team'
                ? RunEvent.TeamRunStarted
                : RunEvent.RunStarted)
            if (streamController.signal.aborted || useStore.getState().streamController !== streamController ||
                !isRootChunk(chunk, activeRun, isRootStartEvent)) return
            if (chunk.event === RunEvent.RunCompleted || chunk.event === RunEvent.TeamRunCompleted) {
              recordRunResult(evidenceScope, operation, true)
            } else if (chunk.event === RunEvent.RunError || chunk.event === RunEvent.TeamRunError) {
              recordRunResult(evidenceScope, operation, false)
            }
            if (
              chunk.run_id &&
              (chunk.run_id === activeRun.runId ||
                (!activeRun.runId && isRootStartEvent))
            ) {
              if (activeRun.runId !== chunk.run_id) {
                activeRun = { ...activeRun, runId: chunk.run_id }
                setActiveChatRun(activeRun)
                setRunId(chunk.run_id)
                setMessages((messages) => messages.map((message, index) =>
                  index >= messages.length - 2 && (message.role === 'user' || message.role === 'agent')
                    ? { ...message, run_id: activeRun.runId || undefined }
                    : message
                ))
              }
            }
            if (
              chunk.session_id &&
              (chunk.session_id === activeRun.sessionId ||
                (!activeRun.sessionId && isRootStartEvent))
            ) {
              if (activeRun.sessionId !== chunk.session_id) {
                activeRun = { ...activeRun, sessionId: chunk.session_id }
                setActiveChatRun(activeRun)
                setSessionId(chunk.session_id)
              }
            }
            if (typeof chunk.event_index === 'number') {
              saveChatRunCursor(activeRun, chunk.event_index)
            }
            if (
              chunk.event === RunEvent.RunStarted ||
              chunk.event === RunEvent.TeamRunStarted ||
              chunk.event === RunEvent.ReasoningStarted ||
              chunk.event === RunEvent.TeamReasoningStarted
            ) {
              newSessionId = chunk.session_id as string
              activeRun = {
                ...activeRun,
                sessionId: chunk.session_id as string
              }
              setActiveChatRun(activeRun)
              setSessionId(chunk.session_id as string)
              if (
                (!sessionId || sessionId !== chunk.session_id) &&
                chunk.session_id
              ) {
                const sessionData = {
                  session_id: chunk.session_id as string,
                  session_name: formData.get('message') as string,
                  created_at: chunk.created_at
                }
                setSessionsData((prevSessionsData) => {
                  const sessionExists = prevSessionsData?.some(
                    (session) => session.session_id === chunk.session_id
                  )
                  if (sessionExists) {
                    return prevSessionsData
                  }
                  return [sessionData, ...(prevSessionsData ?? [])]
                })
              }
            } else if (
              chunk.event === RunEvent.ToolCallStarted ||
              chunk.event === RunEvent.TeamToolCallStarted ||
              chunk.event === RunEvent.ToolCallCompleted ||
              chunk.event === RunEvent.TeamToolCallCompleted
            ) {
              setMessages((prevMessages) => {
                const newMessages = [...prevMessages]
                const lastMessage = newMessages[newMessages.length - 1]
                if (lastMessage && lastMessage.role === 'agent') {
                  lastMessage.tool_calls = processChunkToolCalls(
                    chunk,
                    lastMessage.tool_calls
                  )
                }
                return newMessages
              })
            } else if (
              chunk.event === RunEvent.RunContent ||
              chunk.event === RunEvent.TeamRunContent
            ) {
              setStreamingActivityMessage('')
              setMessages((prevMessages) => {
                const newMessages = [...prevMessages]
                const lastMessage = newMessages[newMessages.length - 1]
                if (lastMessage?.role === 'agent') {
                  lastMessage.content += formatStreamContent(chunk.content)

                  // Handle tool calls streaming
                  lastMessage.tool_calls = processChunkToolCalls(
                    chunk,
                    lastMessage.tool_calls
                  )
                  if (chunk.extra_data?.reasoning_steps) {
                    lastMessage.extra_data = {
                      ...lastMessage.extra_data,
                      reasoning_steps: chunk.extra_data.reasoning_steps
                    }
                  }

                  if (chunk.extra_data?.references) {
                    lastMessage.extra_data = {
                      ...lastMessage.extra_data,
                      references: chunk.extra_data.references
                    }
                  }

                  lastMessage.created_at =
                    chunk.created_at ?? lastMessage.created_at
                  if (chunk.images) {
                    lastMessage.images = chunk.images
                  }
                  if (chunk.videos) {
                    lastMessage.videos = chunk.videos
                  }
                  if (chunk.audio) {
                    lastMessage.audio = chunk.audio
                  }
                }
                if (
                  lastMessage?.role === 'agent' &&
                  chunk.response_audio?.transcript &&
                  typeof chunk.response_audio?.transcript === 'string'
                ) {
                  const transcript = chunk.response_audio.transcript
                  lastMessage.response_audio = {
                    ...lastMessage.response_audio,
                    transcript:
                      (lastMessage.response_audio?.transcript ?? '') + transcript
                  }
                }
                return newMessages
              })
            } else if (
              chunk.event === RunEvent.ReasoningStep ||
              chunk.event === RunEvent.TeamReasoningStep
            ) {
              setMessages((prevMessages) => {
                const newMessages = [...prevMessages]
                const lastMessage = newMessages[newMessages.length - 1]
                if (lastMessage && lastMessage.role === 'agent') {
                  const existingSteps =
                    lastMessage.extra_data?.reasoning_steps ?? []
                  const incomingSteps = chunk.extra_data?.reasoning_steps ?? []
                  lastMessage.extra_data = {
                    ...lastMessage.extra_data,
                    reasoning_steps: [...existingSteps, ...incomingSteps]
                  }
                }
                return newMessages
              })
            } else if (
              chunk.event === RunEvent.ReasoningCompleted ||
              chunk.event === RunEvent.TeamReasoningCompleted
            ) {
              setMessages((prevMessages) => {
                const newMessages = [...prevMessages]
                const lastMessage = newMessages[newMessages.length - 1]
                if (lastMessage && lastMessage.role === 'agent') {
                  if (chunk.extra_data?.reasoning_steps) {
                    lastMessage.extra_data = {
                      ...lastMessage.extra_data,
                      reasoning_steps: chunk.extra_data.reasoning_steps
                    }
                  }
                }
                return newMessages
              })
            } else if (
              chunk.event === RunEvent.RunError ||
              chunk.event === RunEvent.TeamRunError
            ) {
              setStreamingActivityMessage('')
              setPausedChatRun(null)
              setRecoverableChatRun(null)
              clearChatRunCursor(activeRun)
              updateMessagesWithErrorState()
              const errorContent =
                (chunk.content as string) || 'Error during run'
              setStreamingErrorMessage(errorContent)
              if (newSessionId) {
                setSessionsData(
                  (prevSessionsData) =>
                    prevSessionsData?.filter(
                      (session) => session.session_id !== newSessionId
                    ) ?? null
                )
              }
            } else if (
              chunk.event === RunEvent.TeamRunCancelled ||
              chunk.event === RunEvent.RunCancelled
            ) {
              setStreamingActivityMessage('')
              setPausedChatRun(null)
              setRecoverableChatRun(null)
              clearChatRunCursor(activeRun)
              setStreamingErrorMessage('Run cancelled')
              if (newSessionId) {
                setSessionsData(
                  (prevSessionsData) =>
                    prevSessionsData?.filter(
                      (session) => session.session_id !== newSessionId
                    ) ?? null
                )
              }
            } else if (
              chunk.event === RunEvent.UpdatingMemory ||
              chunk.event === RunEvent.MemoryUpdateStarted ||
              chunk.event === RunEvent.MemoryUpdateCompleted ||
              chunk.event === RunEvent.TeamMemoryUpdateStarted ||
              chunk.event === RunEvent.TeamMemoryUpdateCompleted
            ) {
              const activityByEvent: Partial<Record<RunEvent, string>> = {
                [RunEvent.UpdatingMemory]: 'Updating memory…',
                [RunEvent.MemoryUpdateStarted]: 'Saving memory…',
                [RunEvent.MemoryUpdateCompleted]: 'Memory updated',
                [RunEvent.TeamMemoryUpdateStarted]: 'Updating team memory…',
                [RunEvent.TeamMemoryUpdateCompleted]: 'Team memory updated'
              }
              setStreamingActivityMessage(activityByEvent[chunk.event] ?? '')
            } else if (
              chunk.event === RunEvent.RunPaused || chunk.event === RunEvent.TeamRunPaused
            ) {
              setStreamingActivityMessage('')
              setPausedChatRun(activeRun.runId ? activeRun : null)
              setRecoverableChatRun(null)
            } else if (
              chunk.event === RunEvent.RunCompleted ||
              chunk.event === RunEvent.TeamRunCompleted
            ) {
              setStreamingActivityMessage('')
              setPausedChatRun(null)
              setRecoverableChatRun(null)
              clearChatRunCursor(activeRun)
              setMessages((prevMessages) => {
                const newMessages = prevMessages.map((message, index) => {
                  if (
                    index === prevMessages.length - 1 &&
                    message.role === 'agent'
                  ) {
                    let updatedContent: string
                    if (typeof chunk.content === 'string') {
                      updatedContent = chunk.content
                    } else {
                      try {
                        updatedContent = JSON.stringify(chunk.content)
                      } catch {
                        updatedContent = 'Error parsing response'
                      }
                    }
                    return {
                      ...message,
                      content: updatedContent,
                      tool_calls: processChunkToolCalls(
                        chunk,
                        message.tool_calls
                      ),
                      images: chunk.images ?? message.images,
                      videos: chunk.videos ?? message.videos,
                      response_audio: chunk.response_audio,
                      created_at: chunk.created_at ?? message.created_at,
                      extra_data: {
                        reasoning_steps:
                          chunk.extra_data?.reasoning_steps ??
                          message.extra_data?.reasoning_steps,
                        references:
                          chunk.extra_data?.references ??
                          message.extra_data?.references
                      }
                    }
                  }
                  return message
                })
                return newMessages
              })
            }
          },
          onError: (error) => {
            if (streamController.signal.aborted || useStore.getState().streamController !== streamController) return
            setStreamingActivityMessage('')
            updateMessagesWithErrorState()
            setStreamingErrorMessage(error.message)
            const canResume =
              canRecoverStreamError(error) &&
              readChatRunCursor(activeRun) !== undefined
            setRecoverableChatRun(canResume ? activeRun : null)
            if (!canResume) clearChatRunCursor(activeRun)
            if (newSessionId) {
              setSessionsData(
                (prevSessionsData) =>
                  prevSessionsData?.filter(
                    (session) => session.session_id !== newSessionId
                  ) ?? null
              )
            }
          },
          onComplete: () => {}
        })
      } catch (error) {
        if (streamController.signal.aborted || useStore.getState().streamController !== streamController) return
        setStreamingActivityMessage('')
        updateMessagesWithErrorState()
        const streamError =
          error instanceof Error ? error : new Error(String(error))
        setStreamingErrorMessage(streamError.message)
        const canResume =
          canRecoverStreamError(streamError) &&
          readChatRunCursor(activeRun) !== undefined
        setRecoverableChatRun(canResume ? activeRun : null)
        if (!canResume) clearChatRunCursor(activeRun)
        if (newSessionId) {
          setSessionsData(
            (prevSessionsData) =>
              prevSessionsData?.filter(
                (session) => session.session_id !== newSessionId
              ) ?? null
          )
        }
      } finally {
        if (useStore.getState().streamController === streamController) {
          setStreamingActivityMessage('')
          setActiveChatRun(null)
          setStreamController(null)
          focusChatInput()
          setIsStreaming(false)
        }
      }
    },
    [
      setMessages,
      addMessage,
      updateMessagesWithErrorState,
      selectedEndpoint,
      authToken,
      streamResponse,
      agentId,
      teamId,
      mode,
      setStreamingErrorMessage,
      setStreamingActivityMessage,
      setPausedChatRun,
      setRecoverableChatRun,
      setIsStreaming,
      setStreamController,
      setActiveChatRun,
      focusChatInput,
      setSessionsData,
      sessionId,
      setSessionId,
      setRunId,
      processChunkToolCalls
    ]
  )

  return {
    handleStreamResponse,
    continuePausedRun,
    resumeInterruptedRun,
    restoreRecoverableRun,
    stopRun,
    isStopping
  }
}

export default useAIChatStreamHandler
