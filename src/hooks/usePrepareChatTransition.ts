'use client'

import { useCallback } from 'react'
import { toast } from 'sonner'

import useAIChatStreamHandler from '@/hooks/useAIStreamHandler'
import { useStore } from '@/store'

const LOCAL_STOP_WARNING =
  'Chat stream stopped locally. The AgentOS run may still be running because its run ID was not received.'

const usePrepareChatTransition = () => {
  const { stopRun, isStopping } = useAIChatStreamHandler()

  const prepareForTransition = useCallback(
    async (transition: string) => {
      const state = useStore.getState()
      if (state.isStoppingRun) {
        toast.error('Wait for the active run cancellation to finish first.')
        return false
      }
      if (!state.streamController) return true

      try {
        const result = await stopRun()
        if (result === 'cancelled') {
          toast.success(`Run cancelled before ${transition}`)
        } else if (result === 'local-only') {
          toast.warning(LOCAL_STOP_WARNING)
        } else if (result === 'inactive') {
          return !useStore.getState().streamController
        }
        return true
      } catch (error) {
        toast.error(
          `Unable to cancel the active run: ${
            error instanceof Error ? error.message : String(error)
          }`
        )
        return false
      }
    },
    [stopRun]
  )

  return { prepareForTransition, isStopping }
}

export default usePrepareChatTransition
