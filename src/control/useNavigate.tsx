'use client'

import {
  createContext,
  startTransition,
  useContext,
  useState,
  type ReactNode
} from 'react'
import { useRouter } from 'next/navigation'
import { Dialog } from '@/components/control/Controls'
import { impact } from '@/components/control/ConnectionManager'
import { useStore } from '@/store'
import { workspaceTarget } from './workspaceRoutes'

type Navigate = (params: URLSearchParams) => Promise<boolean>
const Navigation = createContext<Navigate | null>(null)
const Revision = createContext(0)
export const useNavigate = () => useContext(Navigation)!
export const useWorkspaceRevision = () => useContext(Revision)

export function NavigationProvider({ children }: { children: ReactNode }) {
  const router = useRouter()
  const [revision, setRevision] = useState(0)
  const [pending, setPending] = useState<{
    draft: boolean
    streaming: boolean
    resolve: (leave: boolean) => void
  } | null>(null)

  const navigate: Navigate = async (params) => {
    const target = workspaceTarget(params)
    const { scope, isStoppingRun, streamController } = useStore.getState()
    if (!target || isStoppingRun || scope.signal.aborted) return false
    const { draft, streaming } = impact()
    if (draft || streaming) {
      const leave = await new Promise<boolean>((resolve) => {
        setPending({ draft, streaming, resolve })
      })
      if (
        !leave ||
        scope.signal.aborted ||
        useStore.getState().streamController !== streamController
      )
        return false
      // Leaving a workspace must never send a remote cancellation from Search.
      streamController?.abort()
    }
    useStore.setState({
      comparison: undefined,
      operationsReturn: undefined,
      blockedView: null
    })
    startTransition(() => {
      // Reapplying a view must read page one even if its URL is unchanged.
      router.push('/?' + target)
      setRevision((n) => n + 1)
    })
    return true
  }

  function finish(leave: boolean) {
    pending?.resolve(leave)
    setPending(null)
  }
  return (
    <Navigation.Provider value={navigate}>
      <Revision.Provider value={revision}>{children}</Revision.Provider>
      {pending && (
        <Dialog title="Leave this workspace?" close={() => finish(false)}>
          <div className="cp-body">
            {pending.draft && (
              <p>Unsent drafts and attachments will be discarded.</p>
            )}
            {pending.streaming && (
              <p>
                This tab will stop receiving events. The remote run will not be
                cancelled.
              </p>
            )}
          </div>
          <div className="cp-footer">
            <button className="cp-btn" data-start onClick={() => finish(false)}>
              Cancel
            </button>
            <button className="cp-btn danger" onClick={() => finish(true)}>
              Leave workspace
            </button>
          </div>
        </Dialog>
      )}
    </Navigation.Provider>
  )
}
