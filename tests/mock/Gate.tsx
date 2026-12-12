'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { prepare } from './bootstrap'

// Do not mount any application effects until the blocking scripts have
// installed the right transport. CSP is a second, independent network fence.
async function start() {
  const { fixture } = window as Window & {
    fixture?: { ready: boolean; manual: boolean; fetch: typeof fetch }
  }
  if (
    !fixture?.ready ||
    fixture.manual !== !!prepare ||
    fixture.fetch !== window.fetch
  )
    throw Error('Missing offline transport')
  await prepare?.()
}

let starting: Promise<void> | undefined

export default function Gate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<'starting' | 'ready' | 'failed'>(
    'starting'
  )
  useEffect(() => {
    starting ??= start()
    starting.then(
      () => setState('ready'),
      () => setState('failed')
    )
  }, [])
  if (state === 'ready') return children
  return state === 'failed' ? (
    <p role="alert" className="p-6">
      Simulation stopped. The local interceptor could not start. Restart the
      preview and reload.
    </p>
  ) : (
    <p role="status" className="p-6">
      Waiting for the local simulator…
    </p>
  )
}
