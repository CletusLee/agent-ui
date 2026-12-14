import { useState } from 'react'
import Link from 'next/link'
import { Info, Server } from 'lucide-react'
import { connectionStatus } from '@/control/connections'
import { useStore } from '@/store'
import { useConnections } from './ConnectionManager'
import { Dialog, SourceChecks } from './Controls'

export default function ConnectionSource({ ready }: { ready: boolean }) {
  const { active } = useConnections()
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  const offline = useStore((state) => state.agentOSOffline)
  const verified = useStore(
    (s) =>
      !!active &&
      s.activeId === active.id &&
      s.isEndpointActive &&
      s.selectedEndpoint === active.baseUrl &&
      s.authToken === active.token
  )
  const result = active ? connectionStatus(active, true) : 'No selection'
  const status = !ready
    ? 'Loading'
    : offline && verified
      ? 'Unreachable'
    : result === 'Connected' && !verified
      ? 'Disconnected'
      : result
  const connected = status === 'Connected'
  const info = active?.checks.info
  const config = connected ? active?.checks.config?.config : undefined

  return (
    <>
      <button
        type="button"
        className="agent-ui-connection"
        data-connected={connected}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="View connection details"
        aria-label={`Direct · ${status} · View connection details`}
        onClick={() => setOpen(true)}
      >
        <span>
          Direct
          <span className="cp-source-state">
            <span aria-hidden="true"> · </span>
            {status}
          </span>
        </span>
        <Info size={14} />
      </button>
      {open && (
        <Dialog title="Direct · Connection details" close={close}>
          <div className="cp-body">
            {active ? (
              <>
                <div className="cp-note">
                  <Info />
                  <span>
                    <strong>{status}.</strong> Requests go directly to this URL.
                    These checks do not test model replies.
                  </span>
                </div>
                <SourceChecks row={active}>
                  <span>
                    AgentOS ID{' '}
                    <strong className="font-mono">
                      {info?.pending ? 'Checking' : (info?.osId ?? 'Unknown')}
                    </strong>
                  </span>
                  {config &&
                    (['agents', 'teams', 'workflows'] as const).map((key) => (
                      <span key={key} className="capitalize">
                        {key}{' '}
                        <strong>
                          {config.incomplete?.includes(key)
                            ? 'Unknown'
                            : config[key].length}
                        </strong>
                      </span>
                    ))}
                </SourceChecks>
              </>
            ) : (
              <p>
                No AgentOS selected. Add or import a connection to send requests
                directly to its URL.
              </p>
            )}
          </div>
          <div className="cp-footer">
            <Link
              href="/?view=control"
              className="cp-btn primary"
              onClick={close}
            >
              <Server />
              Manage connections
            </Link>
          </div>
        </Dialog>
      )}
    </>
  )
}
