'use client'

import * as React from 'react'
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem
} from '@/components/ui/select'
import { useStore } from '@/store'
import { useQueryState } from 'nuqs'
import useChatActions from '@/hooks/useChatActions'
import { useCapabilities } from '@/hooks/useCapabilities'
import usePrepareChatTransition from '@/hooks/usePrepareChatTransition'

export function ModeSelector() {
  const { mode, setMode, setMessages, setSelectedModel } = useStore()
  const { clearChat } = useChatActions()
  const caps = useCapabilities()
  const { prepareForTransition, isStopping } = usePrepareChatTransition()
  const [, setAgentId] = useQueryState('agent')
  const [, setTeamId] = useQueryState('team')
  const [, setSessionId] = useQueryState('session')
  const [, setDbId] = useQueryState('db_id')

  const handleModeChange = async (newMode: 'agent' | 'team') => {
    if (newMode === mode) return
    if (!(await prepareForTransition('switching Agent/Team mode'))) return

    setMode(newMode)

    setAgentId(null)
    setTeamId(null)
    setSelectedModel('')
    setMessages([])
    setSessionId(null)
    setDbId(null)
    clearChat()
  }

  return (
    <>
      <Select
        disabled={isStopping}
        defaultValue={mode}
        value={mode}
        onValueChange={(value) => handleModeChange(value as 'agent' | 'team')}
      >
        <SelectTrigger aria-label="Chat mode" className="h-9 w-full rounded-xl border border-primary/15 bg-primaryAccent text-xs font-medium uppercase">
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="border-none bg-primaryAccent font-dmmono shadow-lg">
          {caps.visible('agents') && <SelectItem value="agent" disabled={!caps.allowed('agents')} className="cursor-pointer">
            <div className="text-xs font-medium uppercase">Agent</div>
          </SelectItem>}

          {caps.visible('teams') && <SelectItem value="team" disabled={!caps.allowed('teams')} className="cursor-pointer">
            <div className="text-xs font-medium uppercase">Team</div>
          </SelectItem>}
        </SelectContent>
      </Select>
    </>
  )
}
