import { useLayoutEffect, useRef, type ReactNode } from 'react'
import {
  Building2,
  Clock,
  Layers,
  Monitor,
  RotateCw,
  Server,
  X
} from 'lucide-react'
import {
  checkedAt,
  connectionStatus,
  formatTime,
  sources,
  type Checks,
  type Connection,
  type Environment,
  type Source
} from '@/control/connections'

export function Dialog({
  title,
  children,
  close,
  drawer,
  anchor
}: {
  title: string
  children: ReactNode
  close: () => void
  drawer?: boolean
  anchor?: HTMLElement
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    const place = () => {
      if (!anchor) return
      const rect = anchor.getBoundingClientRect()
      const { offsetHeight: h, offsetWidth: w } = dialog
      dialog.style.top =
        Math.max(8, Math.min(innerHeight - h - 8, rect.bottom + 6)) + 'px'
      dialog.style.left =
        Math.max(8, Math.min(innerWidth - w - 8, rect.right - w)) + 'px'
    }
    place()
    addEventListener('resize', place)
    dialog
      .querySelector<HTMLElement>(
        '[data-start],button:not(.cp-close):not(:disabled)'
      )
      ?.focus()
    return () => {
      removeEventListener('resize', place)
      dialog.close()
    }
  }, [anchor])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={
        'cp cp-dialog ' + (drawer ? 'cp-drawer' : anchor ? 'cp-popover' : '')
      }
      onClick={(event) => {
        if (event.target === ref.current) close()
      }}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
      onKeyDown={(event) => {
        const controls = Array.from(
          ref.current!.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href]'
          )
        )
        const i = controls.indexOf(document.activeElement as HTMLElement)
        if (
          event.key === 'Tab' &&
          ((event.shiftKey && i === 0) ||
            (!event.shiftKey && i === controls.length - 1))
        ) {
          event.preventDefault()
          controls[event.shiftKey ? controls.length - 1 : 0]?.focus()
        }
        if (
          anchor &&
          ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)
        ) {
          event.preventDefault()
          const move = event.key === 'ArrowUp' ? -1 : 1
          controls[
            event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? controls.length - 1
                : (i + move + controls.length) % controls.length
          ]?.focus()
        }
      }}
    >
      <div>
        {!anchor && (
          <div className="cp-head">
            <h2>{title}</h2>
            <button
              className="cp-icon cp-close"
              aria-label="Close"
              onClick={close}
            >
              <X />
            </button>
          </div>
        )}
        {children}
      </div>
    </dialog>
  )
}

export function EnvironmentBadge({ env }: { env: Environment }) {
  return <span className={'cp-env env-' + env}>{env}</span>
}

export function ServerIcon({ env }: { env: Environment }) {
  const Icon = { LOCAL: Monitor, DEV: Server, UAT: Layers, PROD: Building2 }[
    env
  ]
  return (
    <span className="cp-server">
      <Icon />
    </span>
  )
}

export function Status({ row, active }: { row: Connection; active: boolean }) {
  const label = connectionStatus(row, active)
  const tone = ['Connected', 'Available'].includes(label)
    ? 'good'
    : ['Not tested', 'Checking', 'Cancelled'].includes(label)
      ? 'neutral'
      : ['Restricted', 'Token required'].includes(label)
        ? 'warn'
        : 'bad'
  return <span className={'cp-status ' + tone}>{label}</span>
}

const names: Record<Source, string> = {
  health: 'Health',
  info: 'Runtime',
  config: 'Configuration'
}
export function CheckGrid({
  checks,
  retry,
  cancel
}: {
  checks: Checks
  retry?: (source: Source) => void
  cancel?: (source: Source) => void
}) {
  return (
    <div className="cp-checks" aria-live="polite">
      {sources.map((source) => {
        const check = checks[source]
        return (
          <div key={source}>
            <div className="cp-flex">
              <strong>{names[source]}</strong>
              <code>GET /{source}</code>
              {check && retry && cancel && (
                <button
                  type="button"
                  title={(check.pending ? 'Cancel ' : 'Retry ') + names[source]}
                  aria-label={
                    (check.pending ? 'Cancel ' : 'Retry ') + names[source]
                  }
                  className="cp-icon ml-auto"
                  onClick={() =>
                    check.pending ? cancel(source) : retry(source)
                  }
                >
                  {check.pending ? <X /> : <RotateCw />}
                </button>
              )}
            </div>
            <div className="cp-flex">
              <span
                className={
                  'cp-tag ' +
                  (!check || check.pending ? '' : check.ok ? 'good' : 'warn')
                }
              >
                {!check?.pending && check?.status && check.status + ' '}
                {check?.label ?? 'Not tested'}
              </span>
              {!check?.pending && check?.time && (
                <small>{formatTime(check.time)}</small>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

export function SourceChecks({
  row,
  children
}: {
  row: Connection
  children?: ReactNode
}) {
  const last = checkedAt(row.checks)
  return (
    <div className="cp-source">
      <div className="cp-flex flex-wrap">
        <strong>{row.name}</strong>
        <EnvironmentBadge env={row.environment} />
      </div>
      <div className="cp-meta">
        <span className="cp-flex">
          <Server />
          <code>{row.managed ? 'Managed proxy (Vault credentials)' : row.baseUrl}</code>
        </span>
        <span className="cp-flex">
          <Clock />
          {last ? 'Last checked at ' + formatTime(last) : 'Not checked'}
        </span>
      </div>
      <CheckGrid checks={row.checks} />
      {children && <div className="cp-footnote flex-wrap">{children}</div>}
    </div>
  )
}
