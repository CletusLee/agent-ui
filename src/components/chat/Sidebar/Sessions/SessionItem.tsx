import { useQueryState } from 'nuqs'
import { ChatMessage, SessionEntry } from '@/types/os'
import { Button } from '../../../ui/button'
import { deleteSessionAPI } from '@/api/os'
import { useStore } from '@/store'
import { toast } from 'sonner'
import Icon from '@/components/ui/icon'
import { useState } from 'react'
import DeleteSessionModal from './DeleteSessionModal'
import useChatActions from '@/hooks/useChatActions'
import { cn } from '@/lib/utils'

type SessionItemProps = SessionEntry & {
  isSelected: boolean
  currentSessionId: string | null
  onSessionClick: () => void
  prepareForTransition: (transition: string) => Promise<boolean>
  loadSession: () => Promise<ChatMessage[] | null | undefined>
}
const SessionItem = ({
  session_name: title,
  session_id,
  isSelected,
  currentSessionId,
  onSessionClick,
  prepareForTransition,
  loadSession
}: SessionItemProps) => {
  const [agentId] = useQueryState('agent')
  const [teamId] = useQueryState('team')
  const [dbId] = useQueryState('db_id')
  const [, setSessionId] = useQueryState('session')
  const [, setRunId] = useQueryState('run_id')
  const authToken = useStore((state) => state.authToken)
  const { selectedEndpoint, setSessionsData } = useStore()
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  const { clearChat } = useChatActions()

  const handleGetSession = async () => {
    if (!(agentId || teamId || dbId)) return
    if (currentSessionId === session_id) return
    if (!(await prepareForTransition('opening another session'))) return

    const loadedMessages = await loadSession()
    if (loadedMessages === undefined) return
    if (loadedMessages === null) {
      toast.error('Unable to load this session. The current conversation was kept.')
      return
    }

    setRunId(null)
    onSessionClick()
    setSessionId(session_id)
  }

  const handleDeleteSession = async () => {
    if (!(agentId || teamId || dbId)) return
    const activeState = useStore.getState()
    const deleted = activeState.sessionsData?.find((row) => row.session_id === session_id)
    if (!deleted) return
    if (
      currentSessionId === session_id &&
      activeState.streamController &&
      !activeState.activeChatRun?.runId
    ) {
      toast.error(
        'Wait until AgentOS returns a run ID before deleting the active session.'
      )
      return
    }
    if (
      currentSessionId === session_id &&
      !(await prepareForTransition('deleting the active session'))
    )
      return
    setIsDeleting(true)
    try {
      const response = await deleteSessionAPI(
        selectedEndpoint,
        dbId ?? '',
        session_id,
        authToken
      )

      // A later request for another component or database replaces row objects.
      // A concurrent stream can also prepend a row while this delete is pending.
      if (activeState.scope.signal.aborted || !useStore.getState().sessionsData?.includes(deleted)) return
      if (response?.ok) {
        setSessionsData((current) => current?.filter((row) => row !== deleted) ?? null)
        if (new URLSearchParams(window.location.search).get('session') === session_id) {
          setSessionId(null)
          clearChat()
        }
        toast.success('Session deleted')
      } else {
        const errorMsg = await response?.text()
        toast.error(
          `Failed to delete session: ${response?.statusText || 'Unknown error'} ${errorMsg || ''}`
        )
      }
    } catch (error) {
      if (activeState.scope.signal.aborted) return
      toast.error(
        `Failed to delete session: ${error instanceof Error ? error.message : String(error)}`
      )
    } finally {
      setIsDeleteModalOpen(false)
      setIsDeleting(false)
    }
  }
  return (
    <>
      <div
        className={cn(
          'group flex min-h-10 w-full min-w-0 items-center gap-1 rounded-md border px-1 transition-colors duration-200',
          isSelected
            ? 'border-[#557086] bg-[#2a3d4e] text-white'
            : 'border-[#304658] bg-[#1b2d3d] text-[#dfe7f0] hover:border-[#526a7f] hover:bg-[#263d50]'
        )}
      >
        <button
          type="button"
          aria-current={isSelected ? 'true' : undefined}
          onClick={() => void handleGetSession()}
          title={title}
          className="w-full min-w-0 rounded px-2 py-2 text-left text-xs font-medium"
        >
          <span className="block truncate">{title}</span>
        </button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={'Delete session ' + title}
          className="size-7 shrink-0 text-[#afc0cf] hover:bg-[#354d60] hover:text-white focus-visible:opacity-100 md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100"
          onClick={() => setIsDeleteModalOpen(true)}
        >
          <Icon type="trash" size="xs" />
        </Button>
      </div>
      <DeleteSessionModal
        isOpen={isDeleteModalOpen}
        onClose={() => setIsDeleteModalOpen(false)}
        onDelete={handleDeleteSession}
        isDeleting={isDeleting}
      />
    </>
  )
}

export default SessionItem
