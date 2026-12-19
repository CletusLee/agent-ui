import type { PoolClient } from 'pg'
import type { ProposedChangeItem } from './configAsCode'
import { makeResourceKey } from './configAsCode'

/**
 * Lock current resources in stable order and verify revisions inside the same
 * transaction that applies them. The snapshot used to prepare a plan is not
 * a substitute for this check.
 */
export async function lockConfigRevisionTargets(
  client: PoolClient,
  changes: ProposedChangeItem[]
): Promise<boolean> {
  const ordered = changes.map(change => ({
    change,
    key: makeResourceKey({ kind: change.kind, metadata: {
      id: change.id, tenantId: change.tenantId, environment: change.environment
    } })
  })).sort((a, b) => a.key.localeCompare(b.key))
  if (new Set(ordered.map(item => item.key)).size !== ordered.length) return false
  for (const { change, key } of ordered) {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [key])
    let sql: string
    let params: unknown[]
    if (change.kind === 'Tenant') {
      sql = 'SELECT revision FROM cp_tenants WHERE id = $1 FOR UPDATE'
      params = [change.id]
    } else if (change.kind === 'Team' || change.kind === 'Runtime' || change.kind === 'RoleBinding') {
      const table = { Team: 'cp_teams', Runtime: 'cp_runtimes', RoleBinding: 'cp_role_bindings' }[change.kind]
      const env = change.kind === 'Team' ? '' : ' AND environment IS NOT DISTINCT FROM $3'
      sql = `SELECT revision FROM ${table} WHERE id::text = $1 AND tenant_id IS NOT DISTINCT FROM $2${env} FOR UPDATE`
      params = [change.id, change.tenantId ?? null, ...(env ? [change.environment ?? null] : [])]
    } else if (change.kind === 'SharedService' || change.kind === 'ServiceSubscription') {
      const table = change.kind === 'SharedService' ? 'cp_shared_services' : 'cp_service_subscriptions'
      const owner = change.kind === 'SharedService' ? 'provider_tenant_id' : 'consumer_tenant_id'
      sql = `SELECT revision FROM ${table} WHERE id = $1 AND ${owner} = $2 AND environment = $3 FOR UPDATE`
      params = [change.id, change.tenantId ?? null, change.environment ?? null]
    } else {
      return false
    }
    const current = await client.query<{ revision: number }>(sql, params)
    if (change.op === 'create') {
      if (current.rows.length !== 0) return false
    } else if (current.rows.length !== 1 || !Number.isSafeInteger(change.expectedRevision) ||
      current.rows[0].revision !== change.expectedRevision) {
      return false
    }
  }
  return true
}
