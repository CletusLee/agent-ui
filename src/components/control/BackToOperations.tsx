import Link from 'next/link'
import { useEffect } from 'react'
import { useStore } from '@/store'

export default function BackToOperations({ db }: { db: string | null }) {
  const origin = useStore((s) => s.operationsReturn)
  useEffect(() => {
    if (!origin || origin.runDb === db) return
    // Ignore the transient query while Next is leaving the run or trace page.
    const query = new URLSearchParams(location.search)
    const view = query.get('view')
    if (
      (view === 'runs' || view === 'observability') &&
      query.get('db_id') === db
    )
      useStore.setState({ operationsReturn: undefined })
  }, [db, origin])
  if (!origin || origin.runDb !== db) return null
  return (
    <Link className="cp-link" href="/?view=control&control_tab=operations">
      ← Back to Operations
    </Link>
  )
}
