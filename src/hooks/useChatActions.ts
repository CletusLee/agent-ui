import { useCallback, useRef, useEffect } from 'react'
import { toast } from 'sonner'

import { useStore } from '../store'

import { type ChatMessage } from '@/types/os'
import { getAgentsAPI, getTeamsAPI } from '@/api/os'
import { useCapabilities } from '@/hooks/useCapabilities'
import { useQueryState } from 'nuqs'

const useChatActions = () => {
  const initializeControllerRef = useRef<AbortController | null>(null)
  const { chatInputRef } = useStore()
  const selectedEndpoint = useStore((state) => state.selectedEndpoint)
  const authToken = useStore((state) => state.authToken)
  const [sessionId, setSessionId] = useQueryState('session')
  const [runId, setRunId] = useQueryState('run_id')
  const caps = useCapabilities()
  const allowAgents = caps.allowed('agents')
  const allowTeams = caps.allowed('teams')
  const setMessages = useStore((state) => state.setMessages)
  const scope = useStore((state) => state.scope)
  const setIsEndpointLoading = useStore((state) => state.setIsEndpointLoading)
  const setAgents = useStore((state) => state.setAgents)
  const setTeams = useStore((state) => state.setTeams)
  const setSelectedModel = useStore((state) => state.setSelectedModel)
  const setMode = useStore((state) => state.setMode)
  const [agentId, setAgentId] = useQueryState('agent')
  const [teamId, setTeamId] = useQueryState('team')
  const [dbId, setDbId] = useQueryState('db_id')
  const [viewQuery] = useQueryState('view')
  useEffect(() => () => initializeControllerRef.current?.abort(), [viewQuery])

  const getAgents = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const agents = await getAgentsAPI(selectedEndpoint, authToken, signal)
        return agents
      } catch {
        if (!signal?.aborted) toast.error('Error fetching agents')
        return []
      }
    },
    [selectedEndpoint, authToken]
  )

  const getTeams = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const teams = await getTeamsAPI(selectedEndpoint, authToken, signal)
        return teams
      } catch {
        if (!signal?.aborted) toast.error('Error fetching teams')
        return []
      }
    },
    [selectedEndpoint, authToken]
  )

  const clearChat = useCallback(() => {
    setMessages([])
    const state = useStore.getState()
    state.setPausedChatRun(null)
    state.setRecoverableChatRun(null)
    state.setStreamingErrorMessage('')
    setSessionId(null)
    setRunId(null)
  }, [setMessages, setRunId, setSessionId])

  const focusChatInput = useCallback(() => {
    setTimeout(() => {
      requestAnimationFrame(() => chatInputRef?.current?.focus())
    }, 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const addMessage = useCallback(
    (message: ChatMessage) => {
      setMessages((prevMessages) => [...prevMessages, message])
    },
    [setMessages]
  )

  const initialize = useCallback(async () => {
    initializeControllerRef.current?.abort()
    const controller = new AbortController()
    initializeControllerRef.current = controller
    const signal = AbortSignal.any([controller.signal, scope.signal])
    if (signal.aborted || !useStore.getState().isEndpointActive) return
    setIsEndpointLoading(true)
    try {
      const [teams, agents] = await Promise.all([
        allowTeams ? getTeams(signal) : [],
        allowAgents ? getAgents(signal) : []
      ])
      if (signal.aborted) return
      setAgents(agents)
      setTeams(teams)

      if (!agentId && !teamId && !sessionId && !runId) {
        const currentMode = useStore.getState().mode
        const mode = !allowAgents ? 'team' : !allowTeams ? 'agent' : currentMode
        setMode(mode)
        if (mode === 'team' && teams.length > 0) {
          const firstTeam = teams[0]
          setTeamId(firstTeam.id)
          setSelectedModel(firstTeam.model?.provider || '')
          if (!viewQuery || viewQuery === 'chat') setDbId(firstTeam.db_id || '')
          setAgentId(null)
        } else if (mode === 'agent' && agents.length > 0) {
          const firstAgent = agents[0]
          setAgentId(firstAgent.id)
          setSelectedModel(firstAgent.model?.model || '')
          if (!viewQuery || viewQuery === 'chat')
            setDbId(firstAgent.db_id || '')
        }
      } else if (agentId || teamId) {
        // An explicit bookmark must never be silently retargeted to a different component.
        setMode(agentId ? 'agent' : 'team')
        setSelectedModel('')
        if (agentId) {
          const agent = agents.find((a) => a.id === agentId)
          if (agent) {
            setSelectedModel(agent.model?.model || '')
            if ((!viewQuery || viewQuery === 'chat') && !dbId)
              setDbId(agent.db_id || '')
            setTeamId(null)
          }
        } else if (teamId) {
          const team = teams.find((t) => t.id === teamId)
          if (team) {
            setSelectedModel(team.model?.provider || '')
            if ((!viewQuery || viewQuery === 'chat') && !dbId)
              setDbId(team.db_id || '')
            setAgentId(null)
          }
        }
      }
      return { agents, teams }
    } catch {
      if (signal.aborted) return
      setSelectedModel('')
      setAgents([])
      setTeams([])
    } finally {
      if (!signal.aborted && initializeControllerRef.current === controller) {
        initializeControllerRef.current = null
        setIsEndpointLoading(false)
      }
    }
  }, [
    scope,
    allowAgents,
    allowTeams,
    sessionId,
    runId,
    getAgents,
    getTeams,
    setIsEndpointLoading,
    setAgents,
    setTeams,
    setAgentId,
    setSelectedModel,
    setMode,
    setTeamId,
    setDbId,
    agentId,
    teamId,
    dbId,
    viewQuery
  ])

  return {
    clearChat,
    addMessage,
    getAgents,
    focusChatInput,
    getTeams,
    initialize
  }
}

export default useChatActions
