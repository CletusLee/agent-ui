#!/usr/bin/env node
/**
 * MGD-04: One-time restricted CLI to bootstrap the very first Platform Admin.
 * Refuses to run if any Platform Admin already exists. No default password.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { parseArgs } from 'node:util'
import { argon2id } from 'hash-wasm'
import pg from 'pg'

const { values } = parseArgs({
  options: {
    username: { type: 'string' },
    'display-name': { type: 'string' },
    team: { type: 'string' }
  }
})

const connectionString =
  process.env.CONTROL_PLANE_MIGRATION_URL?.trim() ||
  process.env.CONTROL_PLANE_DATABASE_URL?.trim()
const username = values.username?.trim() || process.env.BOOTSTRAP_ADMIN_USERNAME?.trim()
const displayName =
  values['display-name']?.trim() || process.env.BOOTSTRAP_ADMIN_DISPLAY_NAME?.trim() || username
const password = process.env.BOOTSTRAP_ADMIN_PASSWORD || ''
const defaultTeam = values.team?.trim() || process.env.BOOTSTRAP_ADMIN_TEAM?.trim() || ''

if (!connectionString) {
  console.error('ERROR: CONTROL_PLANE_MIGRATION_URL or CONTROL_PLANE_DATABASE_URL is required.')
  process.exit(1)
}
if (!username || !/^[a-zA-Z0-9._-]{2,64}$/.test(username)) {
  console.error('ERROR: Valid --username is required (2-64 chars, alphanumeric/._-).')
  process.exit(1)
}
if (password.length < 12) {
  console.error('ERROR: BOOTSTRAP_ADMIN_PASSWORD must be at least 12 characters.')
  process.exit(1)
}

const schema = process.env.CONTROL_PLANE_DB_SCHEMA?.trim() || ''
const client = new pg.Client({
  connectionString,
  options: schema ? `-c search_path=${schema}` : undefined
})

try {
  await client.connect()
  const existing = await client.query(`
    SELECT COUNT(*)::int AS cnt
    FROM cp_role_bindings
    WHERE role = 'platform_admin'
      AND team_id IS NULL
      AND environment IS NULL
      AND runtime_id IS NULL
  `)

  if ((existing.rows[0]?.cnt ?? 0) > 0) {
    console.error('REFUSED: A Platform Admin already exists. Bootstrap can only run once.')
    process.exit(2)
  }

  const salt = randomBytes(16)
  const passwordHash = await argon2id({
    password,
    salt,
    parallelism: 1,
    iterations: 2,
    memorySize: 19456,
    hashLength: 32,
    outputType: 'encoded'
  })

  const userId = randomUUID()
  await client.query('BEGIN')
  try {
    await client.query(
      `INSERT INTO cp_users (id, username, display_name, password_hash, status, auth_issuer)
       VALUES ($1, $2, $3, $4, 'active', 'local')`,
      [userId, username, displayName, passwordHash]
    )
    await client.query(
      `INSERT INTO cp_role_bindings (id, subject_type, subject_id, team_id, environment, runtime_id, role, sensitive_actions)
       VALUES ($1, 'user', $2, NULL, NULL, NULL, 'platform_admin', '{}')`,
      [randomUUID(), userId]
    )
    if (defaultTeam) {
      const teamId = randomUUID()
      const slug = defaultTeam.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
      await client.query(
        `INSERT INTO cp_teams (id, name, slug, description)
         VALUES ($1, $2, $3, 'Initial platform team')
         ON CONFLICT (slug) DO NOTHING`,
        [teamId, defaultTeam, slug]
      )
      const teamRow = await client.query(`SELECT id FROM cp_teams WHERE slug = $1`, [slug])
      if (teamRow.rows[0]) {
        await client.query(
          `INSERT INTO cp_team_members (team_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [teamRow.rows[0].id, userId]
        )
      }
    }
    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  }

  console.log(
    JSON.stringify({
      status: 'bootstrapped',
      userId,
      username,
      role: 'platform_admin'
    })
  )
} finally {
  await client.end()
}
