import type {
  SessionRunRecord,
  SessionComponentType,
  WorkflowStepResult
} from '@/types/os'

export type Identity = {
  db: string
  type: SessionComponentType
  component: string
  session: string
  run: string
}

// Native WorkflowRunSchema in Agno 3.2.1 omits session_id. With store_events,
// the two root lifecycle events can independently confirm the session. Never
// infer it from a request URL, a nested step or another session in the list.
function matchesSession(r: SessionRunRecord, expected: Identity) {
  if ('session_id' in r) return r.session_id === expected.session
  if (
    expected.type !== 'workflow' ||
    r.status !== 'COMPLETED' ||
    !Array.isArray(r.events)
  )
    return false

  let started = false
  let completed = false
  for (const entry of r.events) {
    if (!entry || typeof entry !== 'object') continue
    const event = entry as Record<string, unknown>
    if (event.event === 'WorkflowError' || event.event === 'WorkflowCancelled')
      return false
    if (
      event.event !== 'WorkflowStarted' &&
      event.event !== 'WorkflowCompleted'
    )
      continue
    if (
      event.nested_depth !== 0 ||
      event.parent_run_id ||
      event.run_id !== expected.run ||
      event.session_id !== expected.session ||
      event.workflow_id !== expected.component ||
      ('db_id' in event && event.db_id !== expected.db)
    )
      return false

    if (event.event === 'WorkflowStarted') {
      if (started) return false
      started = true
    } else {
      if (!started || completed) return false
      completed = true
    }
  }
  return completed
}

export function matchesRun(r: SessionRunRecord, expected: Identity) {
  return (
    !!r &&
    !!expected.session &&
    !!expected.run &&
    !!expected.db &&
    !!expected.component &&
    r.run_id === expected.run &&
    r[expected.type + '_id'] === expected.component &&
    (!('db_id' in r) || r.db_id === expected.db) &&
    !r.parent_run_id &&
    matchesSession(r, expected)
  )
}

const numeric = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0
const scalar = (v: unknown) =>
  typeof v === 'string' && v.trim() ? v : numeric(v) ? String(v) : undefined
export const stepStatus = (step: WorkflowStepResult) => {
  if (step.error) return 'FAILED'
  if (step.is_paused) return 'PAUSED'
  if (step.stop) return 'STOPPED'
  if (step.success === true) return 'COMPLETED'
  if (step.success === false) return 'FAILED'
  return scalar(step.status) || 'RECORDED'
}

type Timed = SessionRunRecord | WorkflowStepResult
export function duration(item?: Timed) {
  const values: number[] = []
  for (const source of [item, item?.metrics]) {
    if (!source) continue
    for (const key of [
      'duration_seconds',
      'duration_ms',
      'elapsed_time_ms',
      'elapsed_time_seconds'
    ]) {
      const v = source[key]
      if (numeric(v)) values.push(key.endsWith('_ms') ? v / 1000 : v)
    }
  }
  if (new Set(values).size === 1) return values[0]
}
export function tokens(item?: SessionRunRecord) {
  const count = item?.metrics?.total_tokens
  return numeric(count) && Number.isSafeInteger(count) ? count : undefined
}
export const displayNumber = (n: number, unit = '') =>
  n.toLocaleString('en-US', { maximumFractionDigits: 6 }) + unit
export function durationLabel(item?: Timed) {
  const value = duration(item)
  if (value !== undefined) return displayNumber(value, ' s')
  const unknown =
    item?.duration ??
    item?.metrics?.duration ??
    item?.elapsed_time ??
    item?.metrics?.elapsed_time
  return numeric(unknown)
    ? displayNumber(unknown) + ' (unit unknown)'
    : 'Unavailable'
}
export function delta(a?: number, b?: number, unit = '') {
  if (a === undefined || b === undefined) return 'Unavailable'
  const diff = b - a
  return (diff > 0 ? '+' : '') + displayNumber(diff, unit)
}

type FlatStep = {
  step: WorkflowStepResult
  path: string
  depth: number
  label: string
  key?: string
  lineage: string[]
  attemptBasis: 'number' | 'retry index' | 'missing' | 'invalid'
  ambiguous: boolean
}

// An attempt number and a retry index need not start at the same ordinal.
// Treat incompatible or contradictory evidence as ambiguous, not attempt 0.
function stepAttempt(step: WorkflowStepResult) {
  const values = [step.attempt, step.attempt_number].filter((v) => v != null)
  const retry = step.retry_index
  const invalid = { basis: 'invalid' as const, value: undefined }
  if (values.length && retry != null) return invalid
  if (!values.length && retry == null)
    return { basis: 'missing' as const, value: undefined }
  const ordinals = (retry != null ? [retry] : values).map((v) => {
    const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v
    return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
      ? n
      : undefined
  })
  if (ordinals[0] === undefined || new Set(ordinals).size !== 1) return invalid
  return {
    basis: retry != null ? ('retry index' as const) : ('number' as const),
    value: ordinals[0]
  }
}

// Numeric paths are for display only. Match on the entire chain of IDs and attempts.
export function flattenWorkflowStepResults(
  steps?: WorkflowStepResult[] | null
) {
  const rows: FlatStep[] = []
  function visit(items: WorkflowStepResult[], parent?: FlatStep) {
    if (!Array.isArray(items)) return
    items.forEach((step, index) => {
      if (!step || typeof step !== 'object') return
      const id = scalar(step.step_id)
      const { basis, value: attempt } = stepAttempt(step)
      const part = JSON.stringify([id, basis, attempt])
      const lineage = [...(parent?.lineage || []), part]
      const row: FlatStep = {
        step,
        depth: lineage.length - 1,
        path: (parent ? parent.path + '.' : '') + (index + 1),
        label:
          (parent ? parent.label + ' / ' : '') +
          (scalar(step.step_name) || id || 'Unknown step') +
          (attempt !== undefined
            ? (basis === 'retry index' ? ' retry index ' : ' #') + attempt
            : ''),
        key: id ? JSON.stringify(lineage) : undefined,
        lineage,
        attemptBasis: basis,
        ambiguous: !id || basis === 'invalid' || !!parent?.ambiguous
      }
      rows.push(row)
      if (step.steps) visit(step.steps, row)
    })
  }
  visit(steps || [])
  return rows
}

function incompatibleEvidence(a: unknown, b: unknown) {
  if (a == null && b == null) return false
  const left = scalar(a)
  return left === undefined || left !== scalar(b)
}

export function pairSteps(a?: SessionRunRecord, b?: SessionRunRecord) {
  const left = flattenWorkflowStepResults(a?.step_results)
  const right = flattenWorkflowStepResults(b?.step_results)
  const conflicts = new Set<string>()
  const incompleteBranches = new Set<string>()
  // Every occurrence of a step at one path must use compatible ordinals.
  const attempts = new Map<string, Set<string>>()
  const prefix = (row: FlatStep) =>
    JSON.stringify([...row.lineage.slice(0, -1), scalar(row.step.step_id)])
  for (const row of [...left, ...right]) {
    const group = prefix(row)
    if (!attempts.has(group)) attempts.set(group, new Set())
    attempts.get(group)!.add(row.attemptBasis)
  }
  for (const row of [...left, ...right]) {
    if (!row.key) continue
    const variants = attempts.get(prefix(row))!
    if (variants.size > 1) conflicts.add(row.key)
  }
  const index = (items: FlatStep[]) => {
    const map = new Map<string, FlatStep>()
    for (const row of items) {
      if (!row.key) continue
      if (map.has(row.key)) conflicts.add(row.key)
      map.set(row.key, row)
    }
    return map
  }
  const first = index(left),
    second = index(right)
  const differentVersion = [
    'workflow_version',
    'workflow_revision',
    'revision'
  ].some((field) => incompatibleEvidence(a?.[field], b?.[field]))
  for (const [key, row] of first) {
    const other = second.get(key)
    if (!other) continue
    // An omitted child collection is not an explicit empty collection. Keep
    // the parent result, but don't claim the other side skipped those steps.
    if (
      row.step.steps_truncated ||
      other.step.steps_truncated ||
      Array.isArray(row.step.steps) !== Array.isArray(other.step.steps)
    )
      incompleteBranches.add(key)
    for (const field of [
      'step_type',
      'step_version',
      'version',
      'executor_type'
    ]) {
      if (incompatibleEvidence(row.step[field], other.step[field]))
        conflicts.add(key)
    }
  }
  const ambiguous = (row: FlatStep) =>
    differentVersion ||
    a?.step_results_truncated === true ||
    b?.step_results_truncated === true ||
    row.ambiguous ||
    row.lineage.some((_, i) => {
      const prefix = JSON.stringify(row.lineage.slice(0, i + 1))
      return (
        conflicts.has(prefix) ||
        (i < row.depth && incompleteBranches.has(prefix))
      )
    })
  const pairs: { left?: FlatStep; right?: FlatStep; state: string }[] = []
  const used = new Set<FlatStep>()
  for (const row of left) {
    const match = row.key && !ambiguous(row) ? second.get(row.key) : undefined
    if (match && !ambiguous(match)) {
      pairs.push({ left: row, right: match, state: 'Paired' })
      used.add(match)
    } else
      pairs.push({
        left: row,
        state:
          ambiguous(row) || !Array.isArray(b?.step_results)
            ? 'Unpaired A'
            : 'A only'
      })
  }
  for (const row of right) {
    if (!used.has(row))
      pairs.push({
        right: row,
        state:
          ambiguous(row) || !Array.isArray(a?.step_results)
            ? 'Unpaired B'
            : 'B only'
      })
  }
  return pairs
}

export function publicText(v: unknown) {
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string')
    return String(v)
  if (!v || typeof v !== 'object' || Array.isArray(v)) return
  const selected = Object.entries(v).filter(
    ([key, value]) =>
      [
        'input',
        'output',
        'text',
        'message',
        'error',
        'content',
        'work_item_id',
        'scenario',
        'status',
        'code',
        'result'
      ].includes(key) && ['string', 'number', 'boolean'].includes(typeof value)
  )
  if (selected.length)
    return JSON.stringify(Object.fromEntries(selected), null, 2)
}

export function toolCalls(value: unknown) {
  if (!Array.isArray(value)) return
  return value.map((tool) => {
    if (typeof tool !== 'object' || !tool) return 'Unknown tool'
    const name =
      scalar(tool.tool_name) ||
      scalar(tool.name) ||
      scalar(tool.function?.name) ||
      'Unknown tool'
    return [
      name,
      scalar(tool.status) ||
        (tool.tool_call_error === true || tool.success === false
          ? 'Failed'
          : tool.success === true
            ? 'Succeeded'
            : undefined)
    ]
      .filter(Boolean)
      .join(' · ')
  })
}
