import { useCallback, useRef } from 'react'
import { toast } from 'sonner'

import { useStore } from '../store'

import { AgentDetails, TeamDetails, type ChatMessage } from '@/types/os'
import { getAgentsAPI, getStatusAPI, getTeamsAPI } from '@/api/os'
import { useQueryState } from 'nuqs'

const useChatActions = () => {
  const initializeControllerRef = useRef<AbortController | null>(null)
  const { chatInputRef } = useStore()
  const selectedEndpoint = useStore((state) => state.selectedEndpoint)
  const authToken = useStore((state) => state.authToken)
  const [, setSessionId] = useQueryState('session')
  const [, setRunId] = useQueryState('run_id')
  const setMessages = useStore((state) => state.setMessages)
  const setIsEndpointActive = useStore((state) => state.setIsEndpointActive)
  const setIsEndpointLoading = useStore((state) => state.setIsEndpointLoading)
  const setAgents = useStore((state) => state.setAgents)
  const setTeams = useStore((state) => state.setTeams)
  const setSelectedModel = useStore((state) => state.setSelectedModel)
  const setMode = useStore((state) => state.setMode)
  const [agentId, setAgentId] = useQueryState('agent')
  const [teamId, setTeamId] = useQueryState('team')
  const [dbId, setDbId] = useQueryState('db_id')
  const [viewQuery] = useQueryState('view')

  const getStatus = useCallback(async (signal?: AbortSignal) => {
    try {
      const status = await getStatusAPI(selectedEndpoint, authToken, signal)
      return status
    } catch {
      return signal?.aborted ? 0 : 503
    }
  }, [selectedEndpoint, authToken])

  const getAgents = useCallback(async (signal?: AbortSignal) => {
    try {
      const agents = await getAgentsAPI(selectedEndpoint, authToken, signal)
      return agents
    } catch {
      if (!signal?.aborted) toast.error('Error fetching agents')
      return []
    }
  }, [selectedEndpoint, authToken])

  const getTeams = useCallback(async (signal?: AbortSignal) => {
    try {
      const teams = await getTeamsAPI(selectedEndpoint, authToken, signal)
      return teams
    } catch {
      if (!signal?.aborted) toast.error('Error fetching teams')
      return []
    }
  }, [selectedEndpoint, authToken])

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
    const { signal } = controller
    setIsEndpointLoading(true)
    try {
      const status = await getStatus(signal)
      if (signal.aborted) return
      let agents: AgentDetails[] = []
      let teams: TeamDetails[] = []
      if (status === 200) {
        setIsEndpointActive(true)
        teams = await getTeams(signal)
        if (signal.aborted) return
        agents = await getAgents(signal)
        if (signal.aborted) return
        setAgents(agents)
        setTeams(teams)

        if (!agentId && !teamId) {
          const currentMode = useStore.getState().mode

          if (currentMode === 'team' && teams.length > 0) {
            const firstTeam = teams[0]
            setTeamId(firstTeam.id)
            setSelectedModel(firstTeam.model?.provider || '')
            if (!viewQuery || viewQuery === 'chat') setDbId(firstTeam.db_id || '')
            setAgentId(null)
            setTeams(teams)
          } else if (currentMode === 'agent' && agents.length > 0) {
            const firstAgent = agents[0]
            setMode('agent')
            setAgentId(firstAgent.id)
            setSelectedModel(firstAgent.model?.model || '')
            if (!viewQuery || viewQuery === 'chat') setDbId(firstAgent.db_id || '')
            setAgents(agents)
          }
        } else {
          setAgents(agents)
          setTeams(teams)
          if (agentId) {
            const agent = agents.find((a) => a.id === agentId)
            if (agent) {
              setMode('agent')
              setSelectedModel(agent.model?.model || '')
              if ((!viewQuery || viewQuery === 'chat') && !dbId) setDbId(agent.db_id || '')
              setTeamId(null)
            } else if (agents.length > 0) {
              const firstAgent = agents[0]
              setMode('agent')
              setAgentId(firstAgent.id)
              setSelectedModel(firstAgent.model?.model || '')
              if (!viewQuery || viewQuery === 'chat') setDbId(firstAgent.db_id || '')
              setTeamId(null)
            }
          } else if (teamId) {
            const team = teams.find((t) => t.id === teamId)
            if (team) {
              setMode('team')
              setSelectedModel(team.model?.provider || '')
              if ((!viewQuery || viewQuery === 'chat') && !dbId) setDbId(team.db_id || '')
              setAgentId(null)
            } else if (teams.length > 0) {
              const firstTeam = teams[0]
              setMode('team')
              setTeamId(firstTeam.id)
              setSelectedModel(firstTeam.model?.provider || '')
              if (!viewQuery || viewQuery === 'chat') setDbId(firstTeam.db_id || '')
              setAgentId(null)
            }
          }
        }
      } else {
        setIsEndpointActive(false)
        setMode('agent')
        setSelectedModel('')
        setAgentId(null)
        setTeamId(null)
      }
      return { agents, teams }
    } catch (error) {
      if (signal.aborted) return
      console.error('Error initializing :', error)
      setIsEndpointActive(false)
      setMode('agent')
      setSelectedModel('')
      setAgentId(null)
      setTeamId(null)
      setAgents([])
      setTeams([])
    } finally {
      if (initializeControllerRef.current === controller) {
        initializeControllerRef.current = null
        setIsEndpointLoading(false)
      }
    }
  }, [
    getStatus,
    getAgents,
    getTeams,
    setIsEndpointActive,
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
