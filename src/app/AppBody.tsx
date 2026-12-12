'use client'

import { useState, type ReactNode } from 'react'

export default function AppBody({
  className,
  children
}: {
  className: string
  children: ReactNode
}) {
  // Feedly Mini can annotate the parsed body before hydration. Mirror only
  // that marker on the initial client render, keeping other diagnostics intact.
  const [feedly] = useState(() =>
    typeof document !== 'undefined' &&
    document.body?.getAttribute('data-feedly-mini') === 'yes'
      ? 'yes'
      : undefined
  )
  return (
    <body className={className} data-feedly-mini={feedly}>
      {children}
    </body>
  )
}
