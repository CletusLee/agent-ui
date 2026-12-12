import { useState } from 'react'
import { FlaskConical } from 'lucide-react'
import {
  environments,
  type Connection,
  type Environment
} from '@/control/connections'
import { Dialog } from './Controls'
import { checkExample, examples, scenarios, type Scenario } from './examples'

export default function Editor({
  row,
  save,
  close
}: {
  row?: Connection
  tokenOnly: boolean
  confirm: (row: Connection, proceed: () => void) => void
  save: (row: Connection, activate: boolean) => void
  close: () => void
}) {
  const f = examples()
  const id = row?.id ?? String(f.profiles.length + 1)
  const url = row?.baseUrl ?? 'https://sample-' + id + '.example.org'
  const [name, setName] = useState(row?.name ?? 'Sample ' + id)
  const [env, setEnv] = useState<Environment>(row?.environment ?? 'DEV')
  const [scenario, setScenario] = useState(f.scenario(id))
  const [saving, setSaving] = useState(false)

  async function apply() {
    if (!name.trim() || saving) return
    setSaving(true)
    const profile: (typeof f.profiles)[number] = [name.trim(), env, url, id]
    const index = f.profiles.findIndex((p) => p[3] === id)
    if (index === -1) f.profiles.push(profile)
    else f.profiles[index] = profile
    f.scenarios[id] = scenario
    save(await checkExample(profile, (row?.revision ?? 0) + 1), false)
  }

  return (
    <Dialog
      title={row ? 'Change scenario' : 'Add example'}
      drawer
      close={close}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void apply()
        }}
      >
        <div className="cp-body">
          <div className="cp-note">
            <FlaskConical /> Sample identities only. Never enter credentials
            here.
          </div>
          <label>
            Example name
            <input
              required
              maxLength={64}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            Environment
            <select
              value={env}
              onChange={(e) => setEnv(e.target.value as Environment)}
            >
              {environments.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
          <label>
            Test scenario
            <select
              data-start
              value={scenario}
              onChange={(e) => setScenario(e.target.value as Scenario)}
            >
              {Object.entries(scenarios).map(([key, [label]]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <p role="status">{scenarios[scenario][1]}</p>
          <div className="cp-target">
            Simulated destination<code>{url}</code>
          </div>
          <p>
            Changes apply only to this example. Reload to restore the five
            defaults.
          </p>
        </div>
        <div className="cp-footer">
          <button className="cp-btn" type="button" onClick={close}>
            Cancel
          </button>
          <button className="cp-btn primary" disabled={!name.trim() || saving}>
            {row ? 'Apply scenario' : 'Add example'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
