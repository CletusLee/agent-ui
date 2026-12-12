import { getRecentSessionsAPI, getSessionRunPreviewsAPI } from '@/api/os'
import { latestParent } from '@/control/events'
import type { OverviewSession, SessionComponentType } from '@/types/os'

export type RecentActivity = {
  session: OverviewSession
  type?: SessionComponentType
  componentId?: string
  run?: Awaited<ReturnType<typeof getSessionRunPreviewsAPI>>[number]
  runError?: true
  failure?: string
  uncertain?: boolean
}

export async function readRecentActivity(
  endpoint: string,
  db: string | undefined,
  token: string,
  signal: AbortSignal,
  loadPreviews = true
) {
  const sessions = await getRecentSessionsAPI(endpoint, db, token, signal)
  return Promise.all(
    sessions.slice(0, 5).map(async (session): Promise<RecentActivity> => {
      const type = session.workflow_id ? 'workflow' : session.session_type
      const componentId = session.workflow_id || session.component_id
      if (
        !componentId ||
        (type !== 'agent' && type !== 'team' && type !== 'workflow')
      )
        return { session, uncertain: true }
      const row: RecentActivity = { session, type, componentId }
      if (!loadPreviews) return row
      try {
        const previews = await getSessionRunPreviewsAPI(
          endpoint,
          type,
          session.session_id,
          db,
          token,
          signal
        )
        return { ...row, ...latestParent(previews, componentId) }
      } catch (error) {
        signal.throwIfAborted()
        const failure =
          error instanceof Error
            ? error.message.match(/\b(403|404|5\d\d|timed out)\b/i)?.[0]
            : undefined
        return { ...row, runError: true, failure }
      }
    })
  )
}
