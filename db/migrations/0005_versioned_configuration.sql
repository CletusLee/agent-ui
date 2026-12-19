-- 0005_versioned_configuration.sql
-- CFG-09..16: PostgreSQL-backed Versioned Configuration, immutable revision history,
-- and in-platform approval decisions. Backward compatible with legacy and gitops modes.

-- Authoritative server-side quota limits on cp_tenants (approved limit vs hard ceiling)
ALTER TABLE cp_tenants
  ADD COLUMN IF NOT EXISTS quota_limits JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Extend cp_config_plans with risk decision and rollback source metadata
ALTER TABLE cp_config_plans
  ADD COLUMN IF NOT EXISTS decision TEXT NOT NULL DEFAULT 'review';
ALTER TABLE cp_config_plans
  ADD COLUMN IF NOT EXISTS resource_keys TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE cp_config_plans
  ADD COLUMN IF NOT EXISTS source_revision INTEGER;

-- Extend cp_config_changes with versioned intent, optimistic change_revision, requirements & blocked status
ALTER TABLE cp_config_changes
  ADD COLUMN IF NOT EXISTS intent TEXT NOT NULL DEFAULT 'submit';
ALTER TABLE cp_config_changes
  ADD COLUMN IF NOT EXISTS change_revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE cp_config_changes
  ADD COLUMN IF NOT EXISTS approval_requirements JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE cp_config_changes
  ADD COLUMN IF NOT EXISTS resource_keys TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE cp_config_changes
  ADD COLUMN IF NOT EXISTS source_revision INTEGER;
ALTER TABLE cp_config_changes
  ADD COLUMN IF NOT EXISTS blocked_reasons JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE cp_config_changes
  DROP CONSTRAINT IF EXISTS cp_config_changes_status_check;
ALTER TABLE cp_config_changes
  ADD CONSTRAINT cp_config_changes_status_check
  CHECK (status IN ('draft', 'in_review', 'merged', 'applying', 'applied', 'blocked', 'rejected', 'superseded', 'failed', 'withdrawn'));

-- CFG-11: Immutable per-resource configuration revision history
CREATE TABLE IF NOT EXISTS cp_config_revisions (
  id UUID PRIMARY KEY,
  resource_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  tenant_id TEXT,
  environment TEXT CHECK (environment IS NULL OR environment IN ('DEV', 'UAT', 'PROD')),
  revision INTEGER NOT NULL,
  previous_revision INTEGER,
  schema_version TEXT NOT NULL DEFAULT 'agent-platform/v1alpha1',
  spec_snapshot JSONB,
  diff_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  reason TEXT NOT NULL DEFAULT '',
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL DEFAULT '',
  approvers JSONB NOT NULL DEFAULT '[]'::jsonb,
  source TEXT NOT NULL DEFAULT 'versioned'
    CHECK (source IN ('baseline', 'versioned', 'rollback', 'import', 'gitops')),
  request_id TEXT NOT NULL,
  change_id UUID,
  restored_from_revision INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (resource_key, revision)
);

CREATE INDEX IF NOT EXISTS idx_cp_config_revisions_key_rev
  ON cp_config_revisions (resource_key, revision DESC);
CREATE INDEX IF NOT EXISTS idx_cp_config_revisions_tenant_ts
  ON cp_config_revisions (tenant_id, created_at DESC);

-- CFG-12: Immutable in-platform review decisions (prevents duplicate votes & self-approval)
CREATE TABLE IF NOT EXISTS cp_config_change_decisions (
  id UUID PRIMARY KEY,
  change_id UUID NOT NULL REFERENCES cp_config_changes(id) ON DELETE CASCADE,
  reviewer_id TEXT NOT NULL,
  reviewer_name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL,
  tenant_id TEXT,
  decision TEXT NOT NULL CHECK (decision IN ('approve', 'reject')),
  reason TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_cp_change_decisions_idem
  ON cp_config_change_decisions (change_id, reviewer_id, idempotency_key);
CREATE UNIQUE INDEX IF NOT EXISTS idx_cp_change_decisions_unique_vote
  ON cp_config_change_decisions (change_id, reviewer_id, role, COALESCE(tenant_id, ''));
