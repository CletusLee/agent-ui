-- 0002_runtime_registry.sql
-- Versioned schema for Managed Control Plane Multi-AgentOS Runtime Registry.

CREATE TABLE IF NOT EXISTS cp_runtimes (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  environment TEXT NOT NULL CHECK (environment IN ('DEV', 'UAT', 'PROD')),
  team_id UUID NOT NULL REFERENCES cp_teams(id) ON DELETE RESTRICT,
  endpoint_id TEXT NOT NULL,
  credential_mode TEXT NOT NULL CHECK (credential_mode IN ('service_account', 'per_team')),
  credential_id TEXT,
  team_credentials JSONB NOT NULL DEFAULT '{}'::jsonb,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  health_status TEXT NOT NULL DEFAULT 'unchecked'
    CHECK (health_status IN ('available', 'offline', 'unauthorized', 'missing_credential', 'error', 'unchecked')),
  version TEXT,
  capabilities JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_checked_at TIMESTAMPTZ,
  last_check_report JSONB,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cp_runtimes_team_env ON cp_runtimes (team_id, environment);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_cp_role_bindings_runtime'
  ) THEN
    ALTER TABLE cp_role_bindings
      ADD CONSTRAINT fk_cp_role_bindings_runtime
      FOREIGN KEY (runtime_id) REFERENCES cp_runtimes(id) ON DELETE CASCADE;
  END IF;
END $$;
