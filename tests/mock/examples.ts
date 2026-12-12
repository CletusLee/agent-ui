import { CheckRunner, withChecks } from '@/control/checks'
import type { Connection, Environment } from '@/control/connections'
import { commitConnections, useStore } from '@/store'

export const scenarios = {
  normal: ['Healthy', 'All checks pass. Chat returns a labelled sample reply.'],
  missing: [
    'Missing credentials',
    'Configuration is skipped without a sample identity.'
  ],
  '401': ['401 · Unauthorized', 'Configuration rejects the sample identity.'],
  '403': ['403 · Forbidden', 'The sample identity cannot read configuration.'],
  offline: ['Offline', 'The sample deployment is unreachable.']
}
export type Scenario = keyof typeof scenarios
type Profile = [string, Environment, string, string]
type Fixture = {
  profiles: Profile[]
  credential: (id: string) => string
  scenarios: Record<string, Scenario>
  scenario: (id: string) => Scenario
  sampleId: (id: string) => string
}
export const examples = () =>
  (window as Window & { fixture?: Fixture }).fixture!

// Use the normal probe and config validation against the in-page transport.
// A failed probe never grants a connection, including after editing a sample.
export async function checkExample(
  [name, environment, baseUrl, id]: Profile,
  revision = 0
) {
  const f = examples()
  const row = {
    name,
    environment,
    baseUrl,
    id,
    revision,
    token: f.scenario(id) === 'missing' ? '' : f.credential(id),
    checks: {}
  } satisfies Connection
  const checks = await new CheckRunner().run(row, () => {})
  return withChecks(row, checks)
}

export async function prepare() {
  // Neither consume nor overwrite browser settings, even if this port was
  // previously used by the automation suites or a different direct UI.
  for (const area of ['localStorage', 'sessionStorage']) {
    const data = new Map<string, string>()
    Object.defineProperty(window, area, {
      value: {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => data.set(key, value),
        removeItem: (key: string) => data.delete(key)
      }
    })
  }
  const rows = await Promise.all(
    examples().profiles.map((p) => checkExample(p))
  )
  if (rows.length !== 5 || !rows[0].checks.config?.ok)
    throw Error('Sample deployment not available')
  useStore.setState({ hydrated: true })
  commitConnections(rows, rows[0].id, rows[0].id, true)
}
