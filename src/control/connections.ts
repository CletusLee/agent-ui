import type { AgentOSConfigSummary } from '@/types/os'

export const environments = ['LOCAL', 'DEV', 'UAT', 'PROD'] as const
export type Environment = (typeof environments)[number]
export const sources = ['health', 'info', 'config'] as const
export type Source = (typeof sources)[number]

export type Check = {
  label: string
  status?: number
  time?: number
  ok?: boolean
  config?: AgentOSConfigSummary
  version?: string
  osId?: string
  pending?: boolean
}

export type Checks = Partial<Record<Source, Check>>
export type Profile = {
  id: string
  name: string
  environment: Environment
  baseUrl: string
}
export const extensions = [
  'agents',
  'teams',
  'workflows',
  'revision',
  'catalog',
  'work-items',
  'experiments'
] as const
export type Extension = (typeof extensions)[number]
export type Connection = Profile & {
  extensions?: Extension[]
  anonymous?: boolean
  managed?: boolean
  tenantId?: string
  token: string
  revision: number
  checks: Checks
}

export function normalizeBase(value: string, environment: Environment) {
  const raw = value.trim()
  if (
    !/^https?:\/\/[^/]/i.test(raw) ||
    /[?#\\\s]/.test(raw) ||
    raw.split('/')[2].includes('@')
  )
    return ''
  try {
    const url = new URL(raw)
    const loopback =
      ['localhost', '[::1]'].includes(url.hostname) ||
      /^127\.\d+\.\d+\.\d+$/.test(url.hostname)
    if (url.protocol !== 'https:' && (!loopback || environment === 'PROD'))
      return ''
    if (url.username || url.password || !url.hostname) return ''
    const path = decodeURIComponent(url.pathname)
    if (
      typeof window !== 'undefined' &&
      url.origin === location.origin &&
      /^\/api\/(agentos|integrations)(\/|$)/i.test(path)
    )
      return ''
    return url.href.replace(/\/+$/, '')
  } catch {
    return ''
  }
}

export function newId() {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) =>
    n.toString(16).padStart(8, '0')
  ).join('')
}

const storageKey = 'endpoint-storage'
export function persistConnections(
  connections: Connection[],
  activeId: string | null
) {
  try {
    const rows = connections.map(({ id, name, environment, baseUrl }) => ({
      id,
      name,
      environment,
      baseUrl
    }))
    localStorage.setItem(
      storageKey,
      JSON.stringify({ version: 1, connections: rows, activeId })
    )
    return true
  } catch {
    return false
  }
}

export function restoreConnections() {
  const empty = {
    connections: [] as Connection[],
    activeId: null,
    storageError: false
  }
  try {
    const raw = localStorage.getItem(storageKey)
    if (!raw) return empty
    const data = JSON.parse(raw)
    let profiles: Profile[]
    if (data?.version === 1 && Array.isArray(data.connections)) {
      profiles = data.connections
    } else {
      const old = data?.state?.selectedEndpoint ?? data?.selectedEndpoint
      const baseUrl = typeof old === 'string' && normalizeBase(old, 'DEV')
      if (!baseUrl) throw new Error()
      profiles = [
        {
          id: newId(),
          name: new URL(baseUrl).hostname,
          environment: 'DEV',
          baseUrl
        }
      ]
    }
    const ids = new Set<string>()
    const connections = profiles.map(({ id, name, environment, baseUrl }) => {
      if (
        typeof id !== 'string' ||
        !id ||
        ids.has(id) ||
        typeof name !== 'string' ||
        !name.trim() ||
        !environments.includes(environment) ||
        typeof baseUrl !== 'string'
      )
        throw new Error()
      const target = normalizeBase(baseUrl, environment)
      if (!target) throw new Error()
      ids.add(id)
      return {
        id,
        name,
        environment,
        baseUrl: target,
        token: '',
        revision: 0,
        checks: {}
      }
    })
    const activeId =
      data.version === 1 && ids.has(data.activeId)
        ? (data.activeId as string)
        : null
    return {
      connections,
      activeId,
      storageError: !persistConnections(connections, activeId)
    }
  } catch {
    return { ...empty, storageError: true }
  }
}

export function connectionStatus(row: Connection, active: boolean) {
  const { config, health, info } = row.checks
  if (config?.pending) return 'Checking'
  if (
    row.anonymous &&
    (config?.status === 401 || config?.label === 'Token rejected')
  )
    return 'Token required'
  if (config?.status === 401 || config?.label === 'Token rejected')
    return 'Token rejected'
  if (!row.token && !row.anonymous) {
    if (health?.label === 'Unreachable' && info?.label === 'Unreachable')
      return 'Unreachable'
    if (health?.status || info?.status) return 'Reachable · token required'
    return 'Token required'
  }
  if (config?.ok) return active ? 'Connected' : 'Available'
  return config?.label ?? 'Not tested'
}

export const checkedAt = (checks: Checks) =>
  Math.max(0, ...Object.values(checks).map((c) => c.time ?? 0))

export const formatTime = (time?: number) =>
  time
    ? new Date(time).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      })
    : '—'

export function settlePending(row: Connection) {
  const checks = { ...row.checks }
  for (const source of sources) {
    if (checks[source]?.pending)
      checks[source] = { label: 'Cancelled', time: Date.now() }
  }
  return { ...row, checks }
}
