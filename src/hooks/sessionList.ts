import type { SessionEntry } from '@/types/os'

// Only replay changes made while this particular list read was in flight.
// A new read must still be able to refresh names and remove stale rows.
export function mergeSessionList(
  atRequest: SessionEntry[] | null,
  current: SessionEntry[] | null,
  response: SessionEntry[]
) {
  if (atRequest === current) return response
  const before = new Set(atRequest?.map((row) => row.session_id))
  const now = new Set(current?.map((row) => row.session_id))
  const returned = new Set(response.map((row) => row.session_id))
  const added = (current ?? []).filter(
    (row) => !before.has(row.session_id) && !returned.has(row.session_id)
  )
  const retained = response.filter(
    (row) => !before.has(row.session_id) || now.has(row.session_id)
  )
  return [...added, ...retained]
}
