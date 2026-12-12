import { useState } from 'react'
import Link from 'next/link'
import { FlaskConical, Info } from 'lucide-react'
import { useConnections } from './ConnectionManager'
import { Dialog, SourceChecks } from './Controls'

export default function ConnectionSource({ ready }: { ready: boolean }) {
  const { active, edit } = useConnections()
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  const fixture = (
    window as Window & {
      fixture?: { manual: boolean; sampleId?: (id: string) => string }
    }
  ).fixture
  return (
    <>
      <button
        className="agent-ui-connection"
        data-connected={!!(ready && active?.token && active.checks.config?.ok)}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        Simulated <Info size={14} />
      </button>
      {open && (
        <Dialog title="Mock · Simulated connection" close={close}>
          <div className="cp-body">
            <div className="cp-note">
              <FlaskConical />
              This URL is a sample label. All checks and replies are simulated
              in this browser.
            </div>
            {active ? (
              <SourceChecks row={active}>
                <span>
                  Sample ID{' '}
                  <strong className="font-mono">
                    {fixture?.sampleId?.(active.id) ??
                      active.checks.info?.osId ??
                      'Unknown'}
                  </strong>
                </span>
              </SourceChecks>
            ) : (
              <p>No example selected.</p>
            )}
          </div>
          <div className="cp-footer">
            {fixture?.manual && active && (
              <button
                className="cp-btn"
                onClick={() => {
                  close()
                  edit(active)
                }}
              >
                Change scenario
              </button>
            )}
            <Link
              href="/?view=control"
              className="cp-btn primary"
              onClick={close}
            >
              Manage connections
            </Link>
          </div>
        </Dialog>
      )}
    </>
  )
}
