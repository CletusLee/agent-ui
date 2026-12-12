import { useState } from 'react'
import Link from 'next/link'
import {
  ArrowUpRight,
  Check,
  ChevronRight,
  Ellipsis,
  FlaskConical,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2
} from 'lucide-react'
import { commitConnections, useStore } from '@/store'
import {
  checkedAt,
  environments,
  formatTime,
  type Connection
} from '@/control/connections'
import { useConnections } from './ConnectionManager'
import { Dialog, EnvironmentBadge, ServerIcon, SourceChecks } from './Controls'
import { examples, scenarios, checkExample } from './examples'

export function ConnectionHeader({
  showFiles
}: {
  showFiles: boolean
  imported: () => void
}) {
  const [reset, setReset] = useState(false)
  const { edit } = useConnections()
  const close = () => setReset(false)
  return (
    <div className="cp-title">
      <div>
        <h1>Control Plane</h1>
        <p>Test sample deployments without credentials.</p>
      </div>
      <div className="cp-flex cp-file-actions">
        {showFiles && (
          <button className="cp-btn" onClick={() => setReset(true)}>
            <RotateCcw />
            Reset examples
          </button>
        )}
        <button className="cp-btn primary" onClick={() => edit()}>
          <Plus />
          Add example
        </button>
      </div>
      {reset && (
        <Dialog title="Reset examples?" close={close}>
          <div className="cp-body">
            Restore the five examples and their starting scenarios. This clears
            changes and conversations in this preview.
          </div>
          <div className="cp-footer">
            <button className="cp-btn" data-start onClick={close}>
              Cancel
            </button>
            <button
              className="cp-btn primary"
              onClick={() => location.replace('/?view=control')}
            >
              Reset examples
            </button>
          </div>
        </Dialog>
      )}
    </div>
  )
}

function scenarioName(row: Connection) {
  return scenarios[examples().scenario(row.id)][0]
}

function ScenarioList() {
  const { edit } = useConnections()
  const rows = useStore((s) => s.connections)
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  return (
    <>
      <button className="cp-link ml-auto" onClick={() => setOpen(true)}>
        <FlaskConical />
        Test scenarios
      </button>
      {open && (
        <Dialog title="Test scenarios" close={close}>
          <div className="cp-body">
            <p>
              Choose an example to change how it responds. Changes apply only in
              this tab.
            </p>
            {rows.map((row) => (
              <button
                key={row.id}
                className="cp-btn"
                onClick={() => {
                  close()
                  edit(row)
                }}
              >
                <strong className="mr-auto truncate">{row.name}</strong>
                <span className="cp-tag warn">{scenarioName(row)}</span>
                <ChevronRight />
              </button>
            ))}
            <button
              className="cp-btn"
              onClick={() => {
                close()
                edit()
              }}
            >
              <Plus />
              Add example
            </button>
          </div>
        </Dialog>
      )}
    </>
  )
}

async function retest(row: Connection) {
  const profile = examples().profiles.find((p) => p[3] === row.id)
  if (!profile) return
  const result = await checkExample(profile, row.revision)
  const { connections, activeId, selectedId } = useStore.getState()
  if (!connections.includes(row)) return
  commitConnections(
    connections.map((c) => (c === row ? result : c)),
    activeId,
    selectedId
  )
}

function Actions({ row, active }: { row: Connection; active: boolean }) {
  const { choose, edit, dispose } = useConnections()
  const [anchor, setAnchor] = useState<HTMLButtonElement>()
  const close = () => setAnchor(undefined)
  return (
    <div className="cp-flex cp-row-actions">
      {!row.checks.config?.ok ? (
        <button className="cp-btn" onClick={() => edit(row)}>
          Scenario
        </button>
      ) : active ? (
        <span className="cp-flex cp-active">
          <Check />
          Active
        </span>
      ) : (
        <button className="cp-btn" onClick={() => choose(row)}>
          Switch
        </button>
      )}
      <button
        className="cp-icon"
        aria-label={'More actions for ' + row.name}
        aria-haspopup="dialog"
        onClick={(e) => setAnchor(e.currentTarget)}
      >
        <Ellipsis />
      </button>
      {anchor && (
        <Dialog title={'Actions for ' + row.name} anchor={anchor} close={close}>
          <div className="cp-menu cp-actions" onClick={close}>
            <button onClick={() => edit(row)}>
              <FlaskConical />
              Change scenario
            </button>
            <button
              onClick={() => {
                useStore.setState({ selectedId: row.id })
                void retest(row)
              }}
            >
              <RefreshCw />
              Simulate check
            </button>
            <button className="bad" onClick={() => dispose('remove', row)}>
              <Trash2 />
              Remove example
            </button>
          </div>
        </Dialog>
      )}
    </div>
  )
}

export default function Connections() {
  const { active, edit } = useConnections()
  const rows = useStore((s) => s.connections)
  const selected = useStore((s) =>
    s.connections.find((c) => c.id === s.selectedId)
  )
  const [text, setText] = useState('')
  const [env, setEnv] = useState('')
  const filtered = rows.filter(
    (c) =>
      (!env || env === c.environment) &&
      (c.name + ' ' + c.baseUrl)
        .toLowerCase()
        .includes(text.trim().toLowerCase())
  )
  return (
    <>
      <section className="cp-panel" aria-label="Sample connections">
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
                setEnv('')
                setText('')
              }}
            >
              Clear filters
            </button>
          )}
          <ScenarioList />
        </div>
        <div className="cp-row cp-columns" aria-hidden>
          <span>AgentOS</span>
          <span>Environment</span>
          <span>Mock status</span>
          <span>Scenario</span>
          <span>Checked</span>
          <span className="text-right">Actions</span>
        </div>
        {!filtered.length && (
          <p className="cp-empty">
            {rows.length
              ? 'No matching examples.'
              : 'No examples. Reset examples to restore the defaults.'}
          </p>
        )}
        {filtered.map((row) => {
          const current = row.id === active?.id
          const status = row.checks.config?.ok
            ? current
              ? 'Simulated'
              : 'Ready'
            : row.checks.config?.status === 403
              ? 'Forbidden'
              : row.checks.config?.status === 401
                ? 'Unauthorized'
                : row.token
                  ? 'Unreachable'
                  : 'Token required'
          return (
            <div
              key={row.id}
              className="cp-row"
              data-selected={selected?.id === row.id}
            >
              <button
                className="cp-name"
                aria-pressed={selected?.id === row.id}
                onClick={() => useStore.setState({ selectedId: row.id })}
              >
                <ServerIcon env={row.environment} />
                <span>
                  <strong>{row.name}</strong>
                  <code>{row.baseUrl}</code>
                </span>
              </button>
              <EnvironmentBadge env={row.environment} />
              <span
                className={
                  'cp-status ' +
                  (row.checks.config?.ok || !row.token ? 'warn' : 'bad')
                }
              >
                {status}
              </span>
              <span className="sample-scenario">{scenarioName(row)}</span>
              <span>
                <span className="cp-mobile">Checked </span>
                {formatTime(checkedAt(row.checks))}
              </span>
              <Actions row={row} active={current} />
            </div>
          )
        })}
        <div className="cp-footnote">
          <FlaskConical />
          Sample identities only. Change a scenario to test failures.
        </div>
      </section>
      {selected && (
        <section className="cp-panel" aria-label="Simulated checks">
          <div className="cp-head">
            <h2>
              <FlaskConical />
              Simulated checks
            </h2>
            {selected.id === active?.id && selected.checks.config?.ok && (
              <Link className="cp-link" href="/?view=overview">
                <ArrowUpRight />
                Open overview
              </Link>
            )}
            <button className="cp-btn" onClick={() => edit(selected)}>
              <FlaskConical />
              Scenario
            </button>
            <button className="cp-btn" onClick={() => void retest(selected)}>
              <RefreshCw />
              Simulate check
            </button>
          </div>
          <div className="sample-checks">
            <SourceChecks row={selected}>
              <span>
                Sample ID <strong>{examples().sampleId(selected.id)}</strong>
              </span>
              <span>{scenarioName(selected)}</span>
            </SourceChecks>
          </div>
        </section>
      )}
    </>
  )
}
