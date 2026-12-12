import { useSearchDatabase, useSearchIndex } from './useSearchIndex'
import type { RecentActivity } from '@/components/overview/recentActivity'

export function sourceStatus(loading: boolean, error?: string | null) {
  if (loading) return 'loading'
  if (!error) return 'ready'
  return /\b(401|403)\b/.test(error) ? 'restricted' : 'error'
}

export function useActivityIndex(
  db: string | undefined,
  items?: RecentActivity[],
  error?: string
) {
  useSearchDatabase(db || '')
  const status = db ? sourceStatus(!items && !error, error) : 'idle'
  const sessions = (items ?? []).flatMap(({ session, type, componentId }) =>
    type && componentId
      ? [
          {
            id: session.session_id,
            componentType: type,
            component: componentId
          }
        ]
      : []
  )
  const runs = (items ?? []).flatMap(({ session, type, componentId, run }) =>
    type && componentId && run
      ? [
          {
            id: run.runId,
            session: session.session_id,
            componentType: type,
            component: componentId
          }
        ]
      : []
  )
  useSearchIndex('session', sessions, { db, status })
  useSearchIndex('run', runs, {
    db,
    status:
      !runs.length && items?.some((item) => item.runError)
        ? sourceStatus(
            false,
            items.find((item) => item.failure)?.failure || 'error'
          )
        : status
  })
}
