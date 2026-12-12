'use client'

import { FC, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQueryState } from 'nuqs'

import { useStore } from '@/store'
import { useCapabilities } from '@/hooks/useCapabilities'
import { chatHistoryIssue, componentSource } from '@/control/workspaceRoutes'
import useSessionLoader from '@/hooks/useSessionLoader'
import usePrepareChatTransition from '@/hooks/usePrepareChatTransition'

import SessionItem from './SessionItem'
import SessionBlankState from './SessionBlankState'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

interface SkeletonListProps {
  skeletonCount: number
}
const SkeletonList: FC<SkeletonListProps> = ({ skeletonCount }) => {
  const list = useMemo(
    () => Array.from({ length: skeletonCount }, (_, i) => i),
    [skeletonCount]
  )

  return list.map((k, idx) => (
    <Skeleton
      key={k}
      className={cn(
        'mb-1 h-11 rounded-lg px-3 py-2',
        idx > 0 && 'bg-background-secondary'
      )}
    />
  ))
}

const Sessions = () => {
  const [agentId] = useQueryState('agent', {
    parse: (v: string | null) => v || undefined,
    history: 'push'
  })
  const [teamId] = useQueryState('team')
  const [sessionId] = useQueryState('session')
  const [dbId] = useQueryState('db_id')

  const {
    selectedEndpoint,
    mode,
    isEndpointActive,
    isEndpointLoading,
    hydrated,
    activeChatRun,
    isStreaming,
    chatHistoryState,
    agents,
    teams,
    sessionsData,
    setSessionsData,
    isSessionsLoading,
    sessionsError,
    setSessionsError
  } = useStore()
  const caps = useCapabilities()
  const issue = chatHistoryIssue(caps)
  const selectedComponentId = mode === 'agent' ? agentId : teamId
  const currentComponents = mode === 'agent' ? agents : teams
  const hasSelectedComponent = caps.allowed(componentSource[mode]) && currentComponents.some(
    (component) => component.id === selectedComponentId
  )
  const hasLoadedSessionScope = Boolean(
    selectedEndpoint && isEndpointActive && hasSelectedComponent && dbId && !isEndpointLoading
  )
  const loadHistory = hasLoadedSessionScope && !issue

  const [isScrolling, setIsScrolling] = useState(false)
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(
    null
  )

  const {
    getSessions,
    getSession,
    invalidateSessionRequest,
    invalidateSessionsRequest
  } = useSessionLoader()
  const { prepareForTransition } = usePrepareChatTransition()
  const scrollTimeoutRef = useRef<ReturnType<typeof setTimeout>>(null)

  const handleScroll = () => {
    setIsScrolling(true)

    if (scrollTimeoutRef.current) {
      clearTimeout(scrollTimeoutRef.current)
    }

    scrollTimeoutRef.current = setTimeout(() => {
      setIsScrolling(false)
    }, 1500)
  }

  // Cleanup the scroll timeout when component unmounts
  useEffect(() => {
    return () => {
      if (scrollTimeoutRef.current) {
        clearTimeout(scrollTimeoutRef.current)
      }
    }
  }, [])

  useEffect(() => {
    if (hydrated && sessionId && loadHistory) {
      if (isStreaming && activeChatRun?.sessionId === sessionId) {
        invalidateSessionRequest()
        return () => invalidateSessionRequest()
      }
      const entityType = agentId ? 'agent' : 'team'
      getSession({ entityType, agentId, teamId, dbId }, sessionId)
    } else {
      invalidateSessionRequest()
    }
    return () => invalidateSessionRequest()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated, sessionId, loadHistory, selectedEndpoint, agentId, teamId, dbId, isStreaming, activeChatRun?.sessionId, invalidateSessionRequest])

  useEffect(() => {
    if (!loadHistory) {
      invalidateSessionsRequest()
      setSessionsData([])
      setSessionsError(null)
      return () => invalidateSessionsRequest()
    }
    setSessionsData([])
    setSessionsError(null)
    getSessions({
      entityType: mode,
      agentId,
      teamId,
      dbId
    })
    return () => invalidateSessionsRequest()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    selectedEndpoint,
    agentId,
    teamId,
    mode,
    loadHistory,
    getSessions,
    invalidateSessionsRequest,
    dbId,
    setSessionsError
  ])

  useEffect(() => {
    setSelectedSessionId(sessionId)
  }, [sessionId])

  const handleSessionClick = useCallback(
    (id: string) => () => setSelectedSessionId(id),
    []
  )

  const handleRetry = useCallback(() => {
    getSessions({ entityType: mode, agentId, teamId, dbId })
  }, [getSessions, mode, agentId, teamId, dbId])

  if (issue || (hasSelectedComponent && !dbId)) return null

  if (isEndpointLoading || (isSessionsLoading && !sessionsData?.length)) {
    return (
      <div className="w-full">
        <div className="mb-2 text-xs font-medium uppercase">Sessions</div>
        <div className="mt-4 h-[calc(100vh-325px)] w-full overflow-y-auto">
          <SkeletonList skeletonCount={5} />
        </div>
      </div>
    )
  }

  return (
    <div className="w-full">
      <div className="mb-2 flex min-w-0 items-center justify-between gap-2 text-xs font-semibold text-[#dfe7f0]">
        <span>Sessions</span>
        {dbId && <span title={'Database: ' + dbId} className="min-w-0 truncate rounded bg-[#263b4d] px-1.5 py-0.5 font-mono text-[10px] font-normal text-[#b8c8d8]">{dbId}</span>}
      </div>
      {sessionId && chatHistoryState?.sessionId === sessionId && chatHistoryState?.dbId === dbId && chatHistoryState.phase === 'error' && (
        <div role="alert" className="mb-2 break-words rounded-md border border-[#835961] bg-[#442e3c] px-2.5 py-2 text-xs text-white">
          <p>{chatHistoryState.message}</p>
          <button
            type="button"
            className="mt-1.5 rounded-sm font-medium underline underline-offset-2"
            onClick={() => void getSession({ entityType: agentId ? 'agent' : 'team', agentId, teamId, dbId }, sessionId)}
          >
            Retry conversation
          </button>
        </div>
      )}
      <div
        className={`h-[calc(100vh-345px)] overflow-y-auto font-geist transition-all duration-300 [&::-webkit-scrollbar]:w-1 [&::-webkit-scrollbar]:transition-opacity [&::-webkit-scrollbar]:duration-300 ${
          isScrolling
            ? '[&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-background [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar]:opacity-0'
            : '[&::-webkit-scrollbar]:opacity-100'
        }`}
        onScroll={handleScroll}
        onMouseOver={() => setIsScrolling(true)}
        onMouseLeave={handleScroll}
      >
        {sessionsError && (
          <SessionBlankState errorMessage={sessionsError} onRetry={handleRetry} />
        )}
        {!isEndpointActive || !sessionsData?.length ? (
          !isSessionsLoading && !sessionsError && (
            <SessionBlankState showNoSessionsTitle={hasLoadedSessionScope} />
          )
        ) : (
          <div className="flex flex-col gap-y-1 pr-1">
            {sessionsData?.map((entry, idx) => (
              <SessionItem
                key={`${entry?.session_id}-${idx}`}
                currentSessionId={selectedSessionId}
                isSelected={selectedSessionId === entry?.session_id}
                onSessionClick={handleSessionClick(entry?.session_id)}
                prepareForTransition={prepareForTransition}
                loadSession={() =>
                  getSession(
                    { entityType: mode, agentId, teamId, dbId },
                    entry.session_id
                  )
                }
                session_name={entry?.session_name ?? '-'}
                session_id={entry?.session_id}
                created_at={entry?.created_at}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

export default Sessions
