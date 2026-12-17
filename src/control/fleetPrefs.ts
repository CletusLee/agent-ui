export type FleetViewMode = 'split' | 'table' | 'cards'
export type FleetGroupBy = 'none' | 'environment' | 'team'
export type FleetSortBy = 'fault_first' | 'environment' | 'name' | 'checked_at'

export type FleetUserPrefs = {
  pinnedIds: string[]
  recentIds: string[]
  viewMode: FleetViewMode
  groupBy: FleetGroupBy
  sortBy: FleetSortBy
}

const DEFAULT_PREFS: FleetUserPrefs = {
  pinnedIds: [],
  recentIds: [],
  viewMode: 'split',
  groupBy: 'none',
  sortBy: 'fault_first'
}

const DIRECT_KEY = 'agent-ui.cp-prefs.v1'
const MANAGED_PREFIX = 'agent-ui.cp-prefs.managed.v1.'
export const MAX_PINNED = 5
export const MAX_RECENT = 3

function storageKey(scope: 'direct' | `managed:${string}`): string {
  if (scope === 'direct') return DIRECT_KEY
  return MANAGED_PREFIX + scope.slice('managed:'.length)
}

function sanitizeIds(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !item || item.length > 128 || seen.has(item)) continue
    seen.add(item)
    out.push(item)
    if (out.length >= max) break
  }
  return out
}

export function loadFleetPrefs(scope: 'direct' | `managed:${string}`): FleetUserPrefs {
  if (typeof window === 'undefined') return { ...DEFAULT_PREFS }
  try {
    const raw = window.localStorage.getItem(storageKey(scope))
    if (!raw) return { ...DEFAULT_PREFS }
    const parsed = JSON.parse(raw) as Partial<FleetUserPrefs>
    return {
      pinnedIds: sanitizeIds(parsed.pinnedIds, MAX_PINNED),
      recentIds: sanitizeIds(parsed.recentIds, MAX_RECENT),
      viewMode:
        parsed.viewMode === 'table' || parsed.viewMode === 'cards' || parsed.viewMode === 'split'
          ? parsed.viewMode
          : 'split',
      groupBy:
        parsed.groupBy === 'environment' || parsed.groupBy === 'team' || parsed.groupBy === 'none'
          ? parsed.groupBy
          : 'none',
      sortBy:
        parsed.sortBy === 'environment' ||
        parsed.sortBy === 'name' ||
        parsed.sortBy === 'checked_at' ||
        parsed.sortBy === 'fault_first'
          ? parsed.sortBy
          : 'fault_first'
    }
  } catch {
    return { ...DEFAULT_PREFS }
  }
}

export function saveFleetPrefs(
  scope: 'direct' | `managed:${string}`,
  prefs: FleetUserPrefs
): void {
  if (typeof window === 'undefined') return
  try {
    const clean: FleetUserPrefs = {
      pinnedIds: sanitizeIds(prefs.pinnedIds, MAX_PINNED),
      recentIds: sanitizeIds(prefs.recentIds, MAX_RECENT),
      viewMode: prefs.viewMode,
      groupBy: prefs.groupBy,
      sortBy: prefs.sortBy
    }
    window.localStorage.setItem(storageKey(scope), JSON.stringify(clean))
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

export function clearManagedFleetPrefs(userId?: string | null): void {
  if (typeof window === 'undefined') return
  try {
    if (userId) {
      window.localStorage.removeItem(MANAGED_PREFIX + userId)
      return
    }
    const toRemove: string[] = []
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i)
      if (key && key.startsWith(MANAGED_PREFIX)) toRemove.push(key)
    }
    for (const key of toRemove) window.localStorage.removeItem(key)
  } catch {
    // Ignore storage errors
  }
}

export function togglePinnedId(
  current: string[],
  id: string
): { pinnedIds: string[]; limitReached: boolean; pinned: boolean } {
  if (current.includes(id)) {
    return {
      pinnedIds: current.filter((x) => x !== id),
      limitReached: false,
      pinned: false
    }
  }
  if (current.length >= MAX_PINNED) {
    return { pinnedIds: current, limitReached: true, pinned: false }
  }
  return {
    pinnedIds: [id, ...current],
    limitReached: false,
    pinned: true
  }
}

export function recordRecentId(current: string[], id: string): string[] {
  if (!id) return current
  return [id, ...current.filter((x) => x !== id)].slice(0, MAX_RECENT)
}

export function prunePrefsIds(prefs: FleetUserPrefs, validIds: ReadonlySet<string>): FleetUserPrefs {
  return {
    ...prefs,
    pinnedIds: prefs.pinnedIds.filter((id) => validIds.has(id)),
    recentIds: prefs.recentIds.filter((id) => validIds.has(id))
  }
}

const ENV_RANK: Record<string, number> = {
  PROD: 0,
  UAT: 1,
  DEV: 2,
  LOCAL: 3
}

const HEALTH_RANK: Record<string, number> = {
  offline: 0,
  error: 1,
  unauthorized: 2,
  missing_credential: 3,
  unchecked: 4,
  available: 5,
  disabled: 6
}

export function isFaultHealth(health: string): boolean {
  return (
    health === 'offline' ||
    health === 'error' ||
    health === 'unauthorized' ||
    health === 'missing_credential'
  )
}

export function sortFleetItems<
  T extends {
    name: string
    environment: string
    health: string
    checkedAt?: string | number | null
  }
>(items: readonly T[], sortBy: FleetSortBy): T[] {
  return [...items].sort((a, b) => {
    if (sortBy === 'fault_first') {
      const ha = HEALTH_RANK[a.health] ?? 9
      const hb = HEALTH_RANK[b.health] ?? 9
      if (ha !== hb) return ha - hb
      const ea = ENV_RANK[a.environment] ?? 9
      const eb = ENV_RANK[b.environment] ?? 9
      if (ea !== eb) return ea - eb
      return a.name.localeCompare(b.name)
    }
    if (sortBy === 'environment') {
      const ea = ENV_RANK[a.environment] ?? 9
      const eb = ENV_RANK[b.environment] ?? 9
      if (ea !== eb) return ea - eb
      return a.name.localeCompare(b.name)
    }
    if (sortBy === 'checked_at') {
      const ta = typeof a.checkedAt === 'number' ? a.checkedAt : a.checkedAt ? Date.parse(a.checkedAt) || 0 : 0
      const tb = typeof b.checkedAt === 'number' ? b.checkedAt : b.checkedAt ? Date.parse(b.checkedAt) || 0 : 0
      if (ta !== tb) return tb - ta
      return a.name.localeCompare(b.name)
    }
    return a.name.localeCompare(b.name)
  })
}
