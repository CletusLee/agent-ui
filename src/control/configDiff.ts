import type { Connection } from './connections'
import type { AgentOSConfigSummary } from '@/types/os'

export const kinds = ['agents', 'teams', 'workflows'] as const
export type Kind = (typeof kinds)[number]
export type Scope = Kind | 'all'
export type Component = { kind: Kind; id: string; name?: string }
type Tool = { key: string; label: string; version?: string }
type Edge = { target: string; via: string }
type Step = {
  path: string
  type?: string
  id?: string
  name?: string
  target?: string
}
type Entry = Component & {
  version?: string
  model?: string
  provider?: string
  tools?: Tool[]
  members?: string[]
  steps?: Step[]
  edges: Edge[]
  gap?: string
}
export type Snapshot = Pick<
  Connection,
  'id' | 'name' | 'environment' | 'revision'
> & {
  time: number
  scope: Scope
  gaps: string[]
  incomplete: Kind[]
  entries: Entry[]
}
export type Snapshots = { A?: Snapshot; B?: Snapshot }

// Inspect projected string values before JSON escaping can hide a quote or
// backslash in an echoed credential. No raw response objects are traversed.
export function containsToken(value: unknown, token: string): boolean {
  if (!token) return false
  if (typeof value === 'string') return value.includes(token)
  return (
    !!value &&
    typeof value === 'object' &&
    Object.values(value).some((item) => containsToken(item, token))
  )
}

const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)
const text = (v: unknown) =>
  typeof v === 'string' && v.trim() ? v.trim() : undefined
const version = (v: unknown) =>
  typeof v === 'number' && Number.isFinite(v) ? String(v) : text(v)
const unique = (list: string[]) => [...new Set(list)].sort()
export const keyOf = ({ kind, id }: Component) => kind.slice(0, -1) + '/' + id

function identity(...values: unknown[]) {
  const ids = values.filter((v) => v != null)
  const id = text(ids[0])
  return id && ids.every((v) => v === id) ? id : undefined
}

// Route parameters are encoded by the API client. Reject path segments a URL
// parser would normalize, repeated IDs, and credentials echoed by a server.
export function visibleComponents(
  config: AgentOSConfigSummary,
  scope: Scope,
  token: string
) {
  const gaps: string[] = []
  const incomplete: Kind[] = []
  const components = kinds
    .filter((k) => scope === 'all' || k === scope)
    .flatMap((kind) => {
      if (config.incomplete?.includes(kind))
        gaps.push(kind + ' list incomplete')
      const byId = new Map<string, Component>()
      const excluded = new Set<string>()
      for (const { id, name } of config[kind]) {
        if (
          !identity(id) ||
          id === '.' ||
          id === '..' ||
          (token && id.includes(token)) ||
          byId.has(id)
        ) {
          excluded.add(id)
          continue
        }
        byId.set(id, { kind, id, name: text(name) })
      }
      if (excluded.size)
        gaps.push(kind + ' with invalid or duplicate IDs excluded')
      if (excluded.size || config.incomplete?.includes(kind))
        incomplete.push(kind)
      return [...byId.values()].filter((c) => !excluded.has(c.id))
    })
  return { components, gaps, incomplete }
}

export function covers(snapshot: Snapshot, kind: Kind) {
  return (
    (snapshot.scope === 'all' || snapshot.scope === kind) &&
    !snapshot.incomplete.includes(kind)
  )
}

function truncated(source: Record<string, unknown>) {
  return (
    source.truncated === true ||
    source.has_more === true ||
    (record(source.meta) &&
      (source.meta.truncated === true || source.meta.has_more === true))
  )
}

function toolList(source: unknown) {
  const items = record(source) ? source.tools : source
  if (!Array.isArray(items) || (record(source) && truncated(source))) return
  const tools = new Map<string, Tool>()
  const names = new Map<string, boolean>()
  for (const t of items) {
    if (!record(t)) return
    const id = identity(t.id, t.tool_id)
    if (!id && (t.id != null || t.tool_id != null)) return
    const name = identity(t.name)
    if (!id && !name) return
    if (name) {
      if (names.has(name) && (!id || !names.get(name))) return
      names.set(name, !!id)
    }
    // A name without a stable ID is local to its declaring component.
    const key = id ? 'id/' + id : 'name/' + name
    if (tools.has(key)) return
    const versions = unique(
      [version(t.version), version(t.tool_version)].filter(
        (v): v is string => v !== undefined
      )
    )
    tools.set(key, {
      key,
      label: id && name ? name + ' (' + id + ')' : (id || name)!,
      version: versions.length === 1 ? versions[0] : undefined
    })
  }
  return [...tools.values()].sort((a, b) =>
    a.key < b.key ? -1 : a.key === b.key ? 0 : 1
  )
}

function memberKey(member: unknown, config: AgentOSConfigSummary) {
  if (!record(member)) return
  const id = identity(member.id, member.agent_id, member.team_id)
  if (!id || (member.agent_id != null && member.team_id != null)) return
  const type = identity(
    member.type,
    member.component_type,
    member.agent_id != null
      ? 'agent'
      : member.team_id != null
        ? 'team'
        : undefined
  )
  if (type === 'agent' || type === 'team') return type + '/' + id
  if (member.type != null || member.component_type != null) return
  if (config.incomplete?.some((k) => k !== 'workflows')) return
  const agent = config.agents.some((a) => a.id === id)
  const team = config.teams.some((t) => t.id === id)
  if (agent !== team) return (agent ? 'agent/' : 'team/') + id
}

function workflowSteps(value: unknown, edges: Edge[]) {
  const paths: Step[] = []
  let complete = true
  function visit(items: unknown, parent: string) {
    if (!Array.isArray(items)) {
      complete = false
      return
    }
    items.forEach((s, i) => {
      if (!record(s)) {
        complete = false
        return
      }
      const path = parent + (i + 1)
      const stepId = identity(s.id, s.step_id)
      const name = text(s.name)
      const label = name || stepId
      const kind = text(s.type)
      if (!label || (!stepId && (s.id != null || s.step_id != null))) {
        complete = false
        return
      }
      if (truncated(s) || s.steps_truncated || s.else_steps_truncated)
        complete = false
      const refs: string[] = []
      let ambiguous = false
      for (const type of ['agent', 'team']) {
        const nested = s[type]
        const field = type + '_id'
        const ref = identity(
          record(nested) ? nested.id : undefined,
          record(nested) ? nested[field] : undefined,
          s[field],
          kind === type ? s.ref : undefined
        )
        if (ref) refs.push(type + '/' + ref)
        else if (nested != null || kind === type || s[field] != null)
          ambiguous = true
      }
      if (ambiguous || refs.length > 1) {
        complete = false
        return
      }
      if (refs.length === 1)
        edges.push({ target: refs[0], via: path + ' ' + label })
      paths.push({ path, type: kind, id: stepId, name, target: refs[0] })
      if (
        s.steps != null ||
        ['condition', 'parallel', 'loop', 'steps'].includes(kind || '')
      )
        visit(s.steps, path + '.')
      if (s.else_steps != null) visit(s.else_steps, path + '.else.')
    })
  }
  visit(value, '')
  return complete ? paths : undefined
}

// Build a new allowlisted object. Never retain a server object, even on failure.
export function projectEntry(
  component: Component,
  raw: unknown,
  config: AgentOSConfigSummary
): Entry {
  const { kind, id, name } = component
  const entry: Entry = { kind, id, name, edges: [] }
  if (
    !record(raw) ||
    identity(raw.id, raw[kind.slice(0, -1) + '_id']) !== id ||
    truncated(raw)
  ) {
    return { ...entry, gap: 'Unverified identity or incomplete response' }
  }
  entry.name = text(raw.name) || name
  entry.version = version(raw.version)
  if (kind === 'workflows') {
    if (!raw.steps_truncated)
      entry.steps = workflowSteps(raw.steps, entry.edges)
    if (!entry.steps) entry.gap = 'Incomplete step paths or references'
  } else {
    if (record(raw.model) && !truncated(raw.model)) {
      entry.model = text(raw.model.id) || text(raw.model.model)
      entry.provider = text(raw.model.provider)
    }
    if (!raw.tools_truncated) entry.tools = toolList(raw.tools)
    if (!entry.tools) entry.gap = 'Missing or ambiguous tools'
    if (kind === 'teams') {
      if (Array.isArray(raw.members) && !raw.members_truncated) {
        const members = raw.members.map((m) => memberKey(m, config))
        const known = unique(members.filter((m): m is string => !!m))
        entry.edges = known.map((target) => ({ target, via: 'member' }))
        if (members.every(Boolean)) entry.members = known
      }
      if (!entry.members)
        entry.gap = [entry.gap, 'Incomplete member identities']
          .filter(Boolean)
          .join(' · ')
    }
  }
  return entry
}

function stepLabel(step: Step) {
  return [
    step.path,
    step.type,
    step.id && 'ID ' + JSON.stringify(step.id),
    step.name && JSON.stringify(step.name),
    step.target
  ]
    .filter(Boolean)
    .join(' · ')
}

function sameSteps(left?: Step[], right?: Step[]) {
  if (!left || !right) return null
  if (left.length !== right.length) return false
  let complete = true
  for (const [i, step] of left.entries()) {
    for (const field of ['path', 'id', 'type', 'name', 'target'] as const) {
      const a = step[field],
        b = right[i][field]
      if (a === b) continue
      if (a && b) return false
      complete = false
    }
  }
  return complete ? true : null
}

export function difference(a?: Entry, b?: Entry, missingFromScope = false) {
  const kind = (a || b)!.kind
  const field = (
    label: string,
    left?: string[],
    right?: string[],
    same: boolean | null = JSON.stringify(left) === JSON.stringify(right)
  ) => ({
    label,
    left,
    right,
    state: missingFromScope
      ? 'Unknown'
      : !a
        ? 'B only'
        : !b
          ? 'A only'
          : !left || !right || same === null
            ? 'Unknown'
            : same
              ? 'Same'
              : 'Different'
  })
  const one = (v?: string) => (v ? [v] : undefined)
  const rows = [field('Name', one(a?.name), one(b?.name))]
  if (kind === 'workflows') {
    // Rendering joins labels with punctuation. Compare the fields themselves,
    // preserving both the order and the distinction between a name and an ID.
    const left = a?.steps,
      right = b?.steps
    rows.push(
      field(
        'Steps in order',
        left?.map(stepLabel),
        right?.map(stepLabel),
        sameSteps(left, right)
      )
    )
  } else {
    rows.push(
      field('Model ID', one(a?.model), one(b?.model)),
      field('Provider', one(a?.provider), one(b?.provider)),
      field(
        'Tools',
        a?.tools?.map((t) => t.label),
        b?.tools?.map((t) => t.label),
        a?.tools?.length === b?.tools?.length &&
          a?.tools?.every((t, i) => t.key === b?.tools?.[i].key)
      )
    )
    if (kind === 'teams') rows.push(field('Members', a?.members, b?.members))
  }
  if (a?.version || b?.version)
    rows.push(field('Component version', one(a?.version), one(b?.version)))
  const tools = unique(
    [...(a?.tools || []), ...(b?.tools || [])].map((t) => t.key)
  ).map((key) => {
    const left = a?.tools?.find((t) => t.key === key)
    const right = b?.tools?.find((t) => t.key === key)
    const label = (left || right)!.label
    rows.push(
      field('Tool version · ' + label, one(left?.version), one(right?.version))
    )
    return { key, label, left, right }
  })
  return {
    rows,
    tools,
    state:
      rows.find((r) => r.state === 'Different')?.state ||
      rows.find((r) => r.state !== 'Same')?.state ||
      'Same'
  }
}

export function reverseIndex(snapshot: Snapshot) {
  const index = new Map<string, Edge[]>()
  const owners = new Map<string, { id: string; label: string }[]>()
  const covered = new Set(snapshot.entries.map(keyOf))
  for (const entry of snapshot.entries) {
    for (const tool of entry.tools || []) {
      if (!tool.key.startsWith('id/')) continue
      const users = owners.get(tool.key) || []
      users.push({ id: keyOf(entry), label: tool.label })
      owners.set(tool.key, users)
    }
    for (const { target, via } of entry.edges) {
      if (!covered.has(target)) continue
      const incoming = index.get(target) || []
      incoming.push({ target: keyOf(entry), via })
      index.set(target, incoming)
    }
  }
  return { index, owners }
}

export function impact(
  { index, owners }: ReturnType<typeof reverseIndex>,
  entry: Entry | undefined,
  key: string
) {
  const tool = entry?.tools?.find((t) => t.key === key)
  const paths = new Set<string>()
  const visit = (id: string, path: string, seen: string[]) => {
    if (seen.includes(id) || paths.size >= 100) return
    const full = path + ' → ' + id
    if (paths.has(full)) return
    paths.add(full)
    for (const edge of index.get(id) || [])
      visit(edge.target, full + ' [' + edge.via + ']', [...seen, id])
  }
  if (key.startsWith('id/')) {
    for (const owner of owners.get(key) || []) visit(owner.id, owner.label, [])
  } else if (entry && tool) visit(keyOf(entry), tool.label, [])
  return [...paths]
}
