import { useState } from 'react'
import Link from 'next/link'
import {
  Activity,
  ArrowUpRight,
  Check,
  Ellipsis,
  KeyRound,
  LockKeyhole,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  Trash2
} from 'lucide-react'
import { useStore } from '@/store'
import { cancelChecks, testSaved } from '@/control/checks'
import {
  checkedAt,
  environments,
  formatTime,
  type Connection
} from '@/control/connections'
import {
  CheckGrid,
  Dialog,
  EnvironmentBadge,
  ServerIcon,
  Status
} from './Controls'
import { useConnections } from './ConnectionManager'
import ConnectionFiles from './ConnectionFiles'
import MetadataSourcesPanel from './MetadataSourcesPanel'

function More({ row }: { row: Connection }) {
  const { edit, dispose } = useConnections()
  const [anchor, setAnchor] = useState<HTMLButtonElement>()
  const close = () => setAnchor(undefined)
  return (
    <>
      <button
        className="cp-icon"
        aria-label={'More actions for ' + row.name}
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        onClick={(e) => setAnchor(e.currentTarget)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setAnchor(e.currentTarget)
          }
        }}
      >
        <Ellipsis />
      </button>
      {anchor && (
        <Dialog title={'Actions for ' + row.name} anchor={anchor} close={close}>
          <div className="cp-menu cp-actions" onClick={close}>
            <button onClick={() => edit(row)}>
              <Pencil />
              Edit connection
            </button>
            <button
              onClick={() => {
                useStore.setState({ selectedId: row.id })
                void testSaved(row)
              }}
            >
              <RefreshCw />
              Test connection
            </button>
            <button onClick={() => edit(row, true)}>
              <KeyRound />
              {row.token ? 'Replace token' : 'Add token'}
            </button>
            <button disabled={!row.token} onClick={() => dispose('clear', row)}>
              <LockKeyhole />
              Clear token
            </button>
            <button className="bad" onClick={() => dispose('remove', row)}>
              <Trash2 />
              Remove connection
            </button>
          </div>
        </Dialog>
      )}
    </>
  )
}

export default function Connections() {
  const { active, choose, edit, dispose } = useConnections()
  const connections = useStore((s) => s.connections)
  const selected = useStore((s) =>
    s.connections.find((row) => row.id === s.selectedId)
  )
  const [text, setText] = useState('')
  const [env, setEnv] = useState('')
  const filtered = connections.filter(
    (row) =>
      (!env || env === row.environment) &&
      (row.name + ' ' + row.baseUrl)
        .toLowerCase()
        .includes(text.trim().toLowerCase())
  )
  if (!connections.length)
    return (
      <section className="cp-panel cp-empty">
        <Server size={32} />
        <h2>Add your first AgentOS</h2>
        <p>
          Add an AgentOS URL or use Import above to restore saved connections.
          You can supply a token when you’re ready to connect.
        </p>
        <button className="cp-btn primary" onClick={() => edit()}>
          <Plus />
          Add AgentOS
        </button>
      </section>
    )
  return (
    <>
      <section className="cp-panel" aria-label="Saved connections">
        <div className="cp-filters">
          <div>
            <Search />
            <input
              type="search"
              aria-label="Search name or URL"
              placeholder="Search name or URL"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </div>
          <select
            aria-label="Environment filter"
            value={env}
            onChange={(e) => setEnv(e.target.value)}
          >
            <option value="">All environments</option>
            {environments.map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
          {(env || text) && (
            <button
              className="cp-link"
              onClick={() => {
                setText('')
                setEnv('')
              }}
            >
              Clear filters
            </button>
          )}
          <button
            className="cp-link ml-auto"
            disabled={!connections.some((c) => c.token)}
            onClick={() => dispose('all')}
          >
            <LockKeyhole />
            Clear all tokens
          </button>
        </div>
        <div className="cp-row cp-columns" aria-hidden>
          <span>AgentOS</span>
          <span>Environment</span>
          <span>Last status</span>
          <span>Auth token</span>
          <span>Checked</span>
          <span className="text-right">Actions</span>
        </div>
        {!filtered.length && (
          <div className="cp-empty">No matching connections.</div>
        )}
        {filtered.map((row) => {
          const activeRow = row.id === active?.id
          return (
            <div
              className="cp-row"
              key={row.id}
              data-selected={row.id === selected?.id}
            >
              <button
                className="cp-name"
                aria-pressed={row.id === selected?.id}
                onClick={() => useStore.setState({ selectedId: row.id })}
              >
                <ServerIcon env={row.environment} />
                <span>
                  <strong>{row.name}</strong>
                  <code>{row.baseUrl}</code>
                </span>
              </button>
              <EnvironmentBadge env={row.environment} />
              <Status row={row} active={activeRow} />
              <span className="cp-flex">
                {row.token ? (
                  <>
                    <KeyRound />
                    In memory
                  </>
                ) : (
                  row.anonymous ? 'Public' : '—  Not set'
                )}
              </span>
              <span>
                <span className="cp-mobile">Checked </span>
                {formatTime(checkedAt(row.checks))}
              </span>
              <div className="cp-flex cp-row-actions">
                {activeRow && row.checks.config?.ok ? (
                  <span className="cp-flex cp-active">
                    <Check />
                    Active
                  </span>
                ) : (
                  <button
                    className="cp-btn"
                    disabled={row.checks.config?.pending}
                    onClick={() => choose(row)}
                  >
                    {!row.token && (!row.anonymous || row.checks.config?.status === 401)
                      ? 'Add token'
                      : row.checks.config && !row.checks.config.ok
                        ? 'Retry'
                        : 'Switch'}
                  </button>
                )}
                <More row={row} />
              </div>
            </div>
          )
        })}
        <div className="cp-footnote">
          <ShieldCheck />
          Settings are saved locally. Tokens clear on reload.
        </div>
      </section>
      {selected && (
        <section className="cp-panel" aria-label="Connection checks">
          <div className="cp-head">
            <h2>
              <Activity />
              Connection checks
            </h2>
            {active?.id === selected.id && selected.checks.config?.ok && (
              <Link className="cp-link" href="/?view=overview">
                <ArrowUpRight />
                Open overview
              </Link>
            )}
            <button className="cp-btn" onClick={() => edit(selected)}>
              <Pencil />
              Edit
            </button>
            <button className="cp-btn" onClick={() => void testSaved(selected)}>
              <RefreshCw />
              Test connection
            </button>
          </div>
          <div className="cp-meta">
            <span>
              {selected.name} · {selected.baseUrl}
            </span>
            <span>
              Last checked at {formatTime(checkedAt(selected.checks))}
            </span>
          </div>
          <CheckGrid
            checks={selected.checks}
            retry={(source) => void testSaved(selected, source)}
            cancel={(source) => cancelChecks(selected.id, source)}
          />
        </section>
      )}
      {selected && <MetadataSourcesPanel key={selected.id} connection={selected} />}
    </>
  )
}

export function ConnectionHeader({
  showFiles,
  imported
}: {
  showFiles: boolean
  imported: () => void
}) {
  const { edit } = useConnections()
  return (
    <div className="cp-title">
      <div>
        <h1>Control Plane</h1>
        <p>
          Manage AgentOS connections and choose the environment for all
          workspaces.
        </p>
      </div>
      <div className="cp-flex cp-file-actions">
        {showFiles && <ConnectionFiles imported={imported} />}
        <button className="cp-btn primary" onClick={() => edit()}>
          <Plus />
          Add AgentOS
        </button>
      </div>
    </div>
  )
}
