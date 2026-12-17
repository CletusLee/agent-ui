import { randomUUID } from 'node:crypto'
import { getAuditStoreKind } from './config'
import { cpDb } from './db'

export type AuditResult = 'allow' | 'deny' | 'error'

export type AuditEventInput = {
  actorId: string
  actorName?: string
  teamId?: string | null
  action: string
  resourceType?: string
  resourceId?: string
  result: AuditResult
  requestId: string
  metadata?: Record<string, string | number | boolean | null>
}

export type AuditEventRecord = {
  id: string
  timestamp: string
  actorId: string
  actorName: string
  teamId: string | null
  action: string
  resourceType: string
  resourceId: string
  result: AuditResult
  requestId: string
}

const FORBIDDEN_KEY_PATTERN = /pass|secret|token|cookie|auth|dsn|vault|prompt|payload|content|key/i

function sanitizeValue(value: unknown): string {
  if (value === null || value === undefined) return ''
  const str = String(value)
  if (/bearer\s+\S+/i.test(str) || /postgres(ql)?:\/\//i.test(str) || str.includes('$argon2')) {
    return '[redacted]'
  }
  return str.slice(0, 160)
}

function sanitizeMetadata(
  meta?: Record<string, string | number | boolean | null>
): Record<string, string | number | boolean | null> {
  if (!meta) return {}
  const out: Record<string, string | number | boolean | null> = {}
  for (const [k, v] of Object.entries(meta)) {
    if (FORBIDDEN_KEY_PATTERN.test(k)) continue
    out[k] = typeof v === 'string' ? sanitizeValue(v) : v
  }
  return out
}

export async function emitAuditEvent(input: AuditEventInput): Promise<void> {
  const id = randomUUID()
  const timestamp = new Date().toISOString()
  const record = {
    type: 'control_plane_audit',
    id,
    timestamp,
    actorId: sanitizeValue(input.actorId),
    actorName: sanitizeValue(input.actorName ?? ''),
    teamId: input.teamId ?? null,
    action: sanitizeValue(input.action),
    resourceType: sanitizeValue(input.resourceType ?? ''),
    resourceId: sanitizeValue(input.resourceId ?? ''),
    result: input.result,
    requestId: sanitizeValue(input.requestId),
    metadata: sanitizeMetadata(input.metadata)
  }

  // MGD-05 / MGD-05c: Always emit sanitized structured JSON to stdout.
  console.log(JSON.stringify(record))

  if (getAuditStoreKind() === 'postgres') {
    try {
      await cpDb.query(
        `INSERT INTO cp_audit_events (id, timestamp, actor_id, actor_name, team_id, action, resource_type, resource_id, result, request_id, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`,
        [
          record.id,
          record.timestamp,
          record.actorId,
          record.actorName,
          record.teamId,
          record.action,
          record.resourceType,
          record.resourceId,
          record.result,
          record.requestId,
          JSON.stringify(record.metadata)
        ]
      )
    } catch {
      // Audit DB write failure must not break main request path; stdout already recorded.
    }
  }
}

export async function queryAuditEvents(options: {
  isPlatformAdmin: boolean
  managedTeamIds: string[]
  cursor?: string | null
  limit?: number
}): Promise<{
  state: 'not_configured' | 'ready'
  items: AuditEventRecord[]
  nextCursor: string | null
}> {
  if (getAuditStoreKind() !== 'postgres') {
    return { state: 'not_configured', items: [], nextCursor: null }
  }

  const limit = Math.min(Math.max(options.limit ?? 30, 1), 100)
  const params: unknown[] = []
  const where: string[] = []

  // MGD-05c: Trim by actor's team scope BEFORE pagination.
  if (!options.isPlatformAdmin) {
    if (!options.managedTeamIds.length) {
      return { state: 'ready', items: [], nextCursor: null }
    }
    params.push(options.managedTeamIds)
    where.push(`team_id = ANY($${params.length}::uuid[])`)
  }

  if (options.cursor) {
    const [ts, id] = options.cursor.split('|')
    if (ts && id) {
      params.push(ts, id)
      where.push(`(timestamp, id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`)
    }
  }

  params.push(limit + 1)
  const whereClause = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const sql = `
    SELECT id, timestamp, actor_id, actor_name, team_id, action, resource_type, resource_id, result, request_id
    FROM cp_audit_events
    ${whereClause}
    ORDER BY timestamp DESC, id DESC
    LIMIT $${params.length}
  `
  const res = await cpDb.query<{
    id: string
    timestamp: Date | string
    actor_id: string
    actor_name: string
    team_id: string | null
    action: string
    resource_type: string
    resource_id: string
    result: AuditResult
    request_id: string
  }>(sql, params)

  const hasMore = res.rows.length > limit
  const slice = hasMore ? res.rows.slice(0, limit) : res.rows
  const items: AuditEventRecord[] = slice.map((r) => ({
    id: r.id,
    timestamp: r.timestamp instanceof Date ? r.timestamp.toISOString() : String(r.timestamp),
    actorId: r.actor_id,
    actorName: r.actor_name,
    teamId: r.team_id,
    action: r.action,
    resourceType: r.resource_type,
    resourceId: r.resource_id,
    result: r.result,
    requestId: r.request_id
  }))

  const last = items[items.length - 1]
  const nextCursor = hasMore && last ? `${last.timestamp}|${last.id}` : null
  return { state: 'ready', items, nextCursor }
}
