import { projectConfig } from '@/api/os'
import { commitConnections, useStore } from '@/store'
import {
  sources,
  type Source,
  type Connection,
  type Check,
  type Checks,
  settlePending
} from './connections'
import { directOptions, invalidateToken } from './transport'

const errors: Record<number, string> = {
  401: 'Token rejected',
  403: 'Restricted',
  404: 'Not found',
  503: 'Temporarily unavailable'
}
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

function project(source: Source, payload: unknown, token: string): Check {
  const invalid = { label: 'Invalid response' }
  if (!record(payload)) return invalid
  if (source === 'health') {
    if (typeof payload.status !== 'string') return invalid
    return payload.status === 'ok'
      ? { label: 'OK', ok: true }
      : { label: 'Unhealthy' }
  }
  if (source === 'info') {
    const id = payload.os_id
    const osId =
      typeof id === 'string' &&
      !id.includes(token || '\0') &&
      /^[\w.:-]{1,128}$/.test(id)
        ? id
        : undefined
    const raw = payload.agno_version
    const version =
      typeof raw === 'string' &&
      !raw.includes(token || '\0') &&
      /^[\w.+-]{1,48}$/.test(raw)
        ? raw
        : undefined
    return {
      label: version ? 'Agno ' + version : 'Unknown version',
      version,
      osId,
      ok: true
    }
  }
  const lists = [payload.agents, payload.teams, payload.workflows]
  if (lists.some((value) => value !== undefined && !Array.isArray(value)))
    return invalid
  if (
    payload.session != null &&
    (!record(payload.session) ||
      (payload.session.dbs !== undefined &&
        !Array.isArray(payload.session.dbs)))
  )
    return invalid
  if (
    !lists.some(Array.isArray) &&
    !(record(payload.session) && Array.isArray(payload.session.dbs))
  )
    return invalid
  const config = projectConfig(payload)
  if (
    [config.agents, config.teams, config.workflows].some(
      (entries, i) =>
        Array.isArray(lists[i]) && entries.length !== lists[i].length
    )
  )
    return invalid
  if (
    record(payload.session) &&
    Array.isArray(payload.session.dbs) &&
    payload.session.dbs.some(
      (db) => !record(db) || typeof db.db_id !== 'string' || !db.db_id.trim()
    )
  )
    return invalid
  return { label: 'Readable', ok: true, config }
}

async function probe(
  row: Connection,
  source: Source,
  caller: AbortSignal
): Promise<Check> {
  if (source === 'config' && !row.token && !row.anonymous)
    return { label: 'Skipped · token required' }
  const timeout = AbortSignal.timeout(15000)
  const signal = AbortSignal.any([caller, timeout])
  let status: number | undefined
  const request = async () => {
    const response = await fetch(row.baseUrl + '/' + source, {
      ...directOptions,
      method: 'GET',
      signal,
      headers:
        source === 'config' && row.token
          ? { Authorization: 'Bearer ' + row.token }
          : {}
    })
    status = response.status
    if (status !== 200)
      return {
        label:
          status === 401 && (source !== 'config' || !row.token)
            ? 'Authentication required'
            : (errors[status] ?? 'Unexpected status')
      }
    const payload: unknown = await response.json()
    return project(source, payload, row.token)
  }
  try {
    const result = await Promise.race([
      request(),
      new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true
        })
      })
    ])
    return { ...result, status }
  } catch {
    return {
      status,
      label: caller.aborted
        ? 'Cancelled'
        : timeout.aborted
          ? 'Timed out'
          : status
            ? 'Invalid response'
            : 'Unreachable'
    }
  }
}

// A run owns each source independently. Superseded callbacks cannot republish a result.
export class CheckRunner {
  private sequence = 0
  private controllers = new Map<Source, AbortController>()
  cancel(source?: Source) {
    for (const [key, controller] of this.controllers) {
      if (!source || key === source) controller.abort()
    }
  }
  dispose() {
    this.sequence++
    this.cancel()
    this.controllers.clear()
  }
  async run(
    row: Connection,
    update: (source: Source, check: Check) => void,
    only?: Source
  ) {
    const sequence = this.sequence
    const checks: Checks = {}
    await Promise.all(
      (only ? [only] : sources).map(async (source) => {
        this.cancel(source)
        const controller = new AbortController()
        this.controllers.set(source, controller)
        update(source, { label: 'Checking', pending: true })
        const result = await probe(row, source, controller.signal)
        if (this.controllers.get(source) !== controller) return
        this.controllers.delete(source)
        checks[source] = { ...result, time: Date.now() }
        update(source, checks[source]!)
      })
    )
    return this.sequence === sequence ? checks : ({} as Checks)
  }
}

const runners = new Map<string, CheckRunner>()
export function cancelChecks(id: string, source?: Source) {
  runners.get(id)?.cancel(source)
}
export function discardChecks(id: string) {
  runners.get(id)?.dispose()
  runners.delete(id)
}

// An editor or switch test may be probing the existing credential. Only that
// exact saved revision can be revoked, never a replacement or another profile.
export function rejectSavedToken(
  row: Connection,
  source: Source,
  check: Check
) {
  if (source !== 'config' || check.status !== 401) return
  const current = useStore.getState().connections.find((c) => c.id === row.id)
  if (
    !current ||
    current.revision !== row.revision ||
    current.baseUrl !== row.baseUrl ||
    current.token !== row.token
  )
    return
  discardChecks(row.id)
  invalidateToken(row, 'config')
  return useStore.getState().connections.find((c) => c.id === row.id)
}

export function testSaved(row: Connection, only?: Source) {
  const scope = useStore.getState().scope
  const id = row.id
  const runner = runners.get(row.id) ?? new CheckRunner()
  if (!runners.has(row.id)) {
    runners.set(row.id, runner)
    scope.signal.addEventListener('abort', () => discardChecks(id), {
      once: true
    })
  }
  return runner.run(
    row,
    (source, check) => {
      const { connections, activeId, selectedId } = useStore.getState()
      const index = connections.findIndex(
        (c) =>
          c.id === row.id &&
          c.baseUrl === row.baseUrl &&
          c.revision === row.revision
      )
      if (index < 0 || scope.signal.aborted) return
      const current = connections[index]
      const rows = [...connections]
      const result = check.pending
        ? { ...current.checks[source], ...check }
        : check
      rows[index] = {
        ...current,
        checks: { ...current.checks, [source]: result }
      }
      if (source === 'config' && check.status === 401) {
        rows[index] = settlePending(withChecks(current, rows[index].checks))
        discardChecks(row.id)
      }
      if (
        source === 'config' &&
        !check.pending &&
        (activeId === row.id || check.status === 401)
      ) {
        commitConnections(rows, activeId, selectedId)
      } else {
        useStore.setState({ connections: rows })
      }
    },
    only
  )
}

export function withChecks(row: Connection, checks: Checks) {
  return checks.config?.status === 401
    ? { ...row, token: '', revision: row.revision + 1, checks }
    : { ...row, checks }
}
