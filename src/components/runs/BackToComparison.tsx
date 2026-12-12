import Link from 'next/link'
import { useStore } from '@/store'
import { runHref } from '../system/systemReads'

export default function BackToComparison({
  db,
  session,
  run
}: Record<'db' | 'session' | 'run', string | null>) {
  const saved = useStore((s) => s.comparison)
  if (!saved || saved.origin.db !== db || !session || !run) return null
  const b = saved.origin
  if (
    !(b.session === session && b.run === run) &&
    !(saved.session === session && saved.run === run)
  )
    return null
  const href = runHref(
    { type: b.type, id: b.component },
    b.session,
    b.run,
    b.db
  )
  return href ? (
    <Link className="cp-link" href={href}>
      ← Back to Run Compare
    </Link>
  ) : null
}
