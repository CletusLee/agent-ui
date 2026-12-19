// Disposable PostgreSQL test; requires Docker and the postgres:16-alpine image.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import pg from 'pg'
import ts from 'typescript'

const name = 'agentui-dependency-' + randomUUID().slice(0, 8)
const password = randomUUID()
const docker = args => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
let pool
try {
  docker(['run', '-d', '--rm', '--name', name, '-e', 'POSTGRES_PASSWORD=' + password, '-p', '127.0.0.1::5432', 'postgres:16-alpine'])
  const port = Number(docker(['port', name, '5432/tcp']).split(':').pop())
  pool = new pg.Pool({ host: '127.0.0.1', port, user: 'postgres', password, max: 25 })
  const deadline = Date.now() + 30000
  while (true) {
    try { await pool.query('SELECT 1'); break } catch (error) {
      if (Date.now() > deadline) throw error
      await new Promise(resolve => setTimeout(resolve, 300))
    }
  }
  await pool.query(`CREATE TABLE cp_workflow_run_dependencies (
    id text PRIMARY KEY, correlation_id text, consumer_tenant_id text, environment text,
    parent_runtime_id text, parent_run_id text, workflow_id text, step_id text, binding_id text,
    provider_tenant_id text, publication_id text, contract_version text, operation_id text,
    input_digest text, status text, attempt integer, child_run_id text,
    UNIQUE (consumer_tenant_id, environment, parent_runtime_id, step_id, operation_id))`)
  const cpDb = {
    query: (...args) => pool.query(...args),
    withTransaction: async fn => {
      const client = await pool.connect()
      try { await client.query('BEGIN'); const result = await fn(client); await client.query('COMMIT'); return result }
      catch (error) { await client.query('ROLLBACK'); throw error }
      finally { client.release() }
    }
  }
  const source = readFileSync(new URL('../src/lib/server/controlPlane/hybridExecution.ts', import.meta.url), 'utf8')
  const exports = {}
  const req = createRequire(import.meta.url)
  Function('require', 'exports', ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(specifier => {
    if (specifier === './db') return { cpDb }
    if (specifier.startsWith('./')) return {}
    return req(specifier)
  }, exports)
  const base = { correlationId: 'c', consumerTenantId: 'tenant', environment: 'UAT', parentRuntimeId: 'runtime', parentRunId: 'run', workflowId: 'wf', stepId: 'step', bindingId: 'binding', providerTenantId: 'provider', publicationId: 'pub', contractVersion: 'v1', operationId: 'same', inputPayload: { a: 1 }, maxConcurrentRuns: 100 }
  const duplicates = await Promise.all(Array.from({ length: 20 }, () => exports.recordOrDedupWorkflowDependency(base)))
  assert.equal(duplicates.filter(x => x.ok && !x.deduplicated).length, 1)
  assert.equal(new Set(duplicates.map(x => x.id)).size, 1)
  assert.deepEqual(await exports.recordOrDedupWorkflowDependency({ ...base, inputPayload: { a: 2 } }),
    { ok: false, status: 409, code: 'operation_id_conflict' })
  await pool.query('DELETE FROM cp_workflow_run_dependencies')
  const quota = await Promise.all(Array.from({ length: 20 }, (_, i) => exports.recordOrDedupWorkflowDependency({ ...base, operationId: String(i), maxConcurrentRuns: 1 })))
  assert.equal(quota.filter(x => x.ok).length, 1)
  assert.equal(quota.filter(x => !x.ok && x.code === 'tenant_quota_exceeded').length, 19)
  await pool.query('CREATE TABLE cp_users (id uuid, username text, display_name text, status text, auth_issuer text, revision int, created_at timestamptz)')
  await pool.query('CREATE TABLE cp_team_members (user_id uuid, team_id uuid)')
  const user = randomUUID(), team = randomUUID(), otherTeam = randomUUID()
  await pool.query("INSERT INTO cp_users VALUES ($1, 'Alice', 'Alice', 'active', 'local', 1, now())", [user])
  await pool.query('INSERT INTO cp_team_members VALUES ($1, $2), ($1, $3)', [user, team, otherTeam])
  const route = readFileSync(new URL('../src/app/api/control-plane/v1/users/route.ts', import.meta.url), 'utf8')
  const userQuery = route.match(/`(SELECT (?:DISTINCT )?u\.id,[\s\S]*?ORDER BY LOWER\(u\.username\) ASC)`/)
  assert.ok(userQuery, 'tenant administrator query was not found')
  const users = await pool.query(userQuery[1], [[team, otherTeam]])
  assert.equal(users.rows.length, 1)
  assert.equal(users.rows[0].username, 'Alice')
  console.log('Concurrent deduplication, quota and tenant administrator user query passed')
} finally {
  if (pool) await pool.end()
  try { docker(['rm', '-f', name]) } catch {}
}
