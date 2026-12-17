-- 0001_control_plane_auth.sql
-- Versioned schema for Managed Control Plane authentication, teams, role bindings, and optional audit query store.

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cp_users (
  id UUID PRIMARY KEY,
  username TEXT NOT NULL,
  display_name TEXT NOT NULL,
  password_hash TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  auth_issuer TEXT NOT NULL DEFAULT 'local',
  auth_subject TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_cp_users_username_lower ON cp_users (LOWER(username));
CREATE UNIQUE INDEX IF NOT EXISTS idx_cp_users_external_identity
  ON cp_users (auth_issuer, auth_subject)
  WHERE auth_subject IS NOT NULL;

CREATE TABLE IF NOT EXISTS cp_sessions (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES cp_users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  csrf_token_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cp_sessions_user_active
  ON cp_sessions (user_id, expires_at)
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS cp_teams (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cp_team_members (
  team_id UUID NOT NULL REFERENCES cp_teams(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES cp_users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (team_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_cp_team_members_user ON cp_team_members (user_id);

CREATE TABLE IF NOT EXISTS cp_role_bindings (
  id UUID PRIMARY KEY,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('user', 'team')),
  subject_id UUID NOT NULL,
  team_id UUID REFERENCES cp_teams(id) ON DELETE CASCADE,
  environment TEXT CHECK (environment IS NULL OR environment IN ('DEV', 'UAT', 'PROD')),
  runtime_id UUID,
  role TEXT NOT NULL CHECK (role IN ('platform_admin', 'team_admin', 'developer', 'operator', 'viewer')),
  sensitive_actions TEXT[] NOT NULL DEFAULT '{}',
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cp_role_bindings_subject ON cp_role_bindings (subject_type, subject_id);
CREATE INDEX IF NOT EXISTS idx_cp_role_bindings_team ON cp_role_bindings (team_id);

CREATE TABLE IF NOT EXISTS cp_audit_events (
  id UUID PRIMARY KEY,
  timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL DEFAULT '',
  team_id UUID,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL DEFAULT '',
  resource_id TEXT NOT NULL DEFAULT '',
  result TEXT NOT NULL CHECK (result IN ('allow', 'deny', 'error')),
  request_id TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_cp_audit_events_ts ON cp_audit_events (timestamp DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_cp_audit_events_team_ts ON cp_audit_events (team_id, timestamp DESC, id DESC);
