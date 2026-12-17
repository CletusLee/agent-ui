#!/usr/bin/env node
/**
 * MGD-02: Versioned PostgreSQL migration runner for Managed Control Plane.
 * Uses a dedicated migration role (CONTROL_PLANE_MIGRATION_URL), never the runtime app role.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const __dirname = dirname(fileURLToPath(import.meta.url))
const migrationsDir = join(__dirname, '..', 'db', 'migrations')

const connectionString = process.env.CONTROL_PLANE_MIGRATION_URL?.trim()
if (!connectionString) {
  console.error('ERROR: CONTROL_PLANE_MIGRATION_URL is required to run migrations.')
  process.exit(1)
}

const schema = process.env.CONTROL_PLANE_DB_SCHEMA?.trim() || ''
if (schema && !/^[a-z_][a-z0-9_]{0,62}$/i.test(schema)) {
  console.error('ERROR: Invalid CONTROL_PLANE_DB_SCHEMA identifier.')
  process.exit(1)
}

const appRole = process.env.CONTROL_PLANE_APP_ROLE?.trim() || 'cp_app'
if (!/^[a-z_][a-z0-9_]{0,62}$/i.test(appRole)) {
  console.error('ERROR: Invalid CONTROL_PLANE_APP_ROLE identifier.')
  process.exit(1)
}

const client = new pg.Client({
  connectionString,
  options: schema ? `-c search_path=${schema}` : undefined
})

try {
  await client.connect()
  if (schema) {
    await client.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`)
    await client.query(`SET search_path TO "${schema}"`)
  }
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `)

  const appliedRes = await client.query('SELECT version FROM schema_migrations')
  const applied = new Set(appliedRes.rows.map((r) => r.version))

  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort()

  const newlyApplied = []
  for (const file of files) {
    const version = file.replace(/\.sql$/, '')
    if (applied.has(version)) continue
    const sql = readFileSync(join(migrationsDir, file), 'utf8')
    await client.query('BEGIN')
    try {
      await client.query(sql)
      await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [version])
      await client.query('COMMIT')
      newlyApplied.push(version)
    } catch (err) {
      await client.query('ROLLBACK')
      throw err
    }
  }

  // Grant least-privilege DML (no DDL) on control plane tables to app role if role exists
  const roleExists = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [appRole])
  if (roleExists.rowCount > 0) {
    const targetSchema = schema || 'public'
    await client.query(`GRANT USAGE ON SCHEMA "${targetSchema}" TO "${appRole}"`)
    await client.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${targetSchema}" TO "${appRole}"`
    )
    await client.query(
      `REVOKE CREATE ON SCHEMA "${targetSchema}" FROM "${appRole}"`
    )
  }

  console.log(
    JSON.stringify({
      status: 'ok',
      applied: newlyApplied,
      totalMigrations: files.length
    })
  )
} finally {
  await client.end()
}
