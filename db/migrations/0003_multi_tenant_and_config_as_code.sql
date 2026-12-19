-- 0003_multi_tenant_and_config_as_code.sql
-- Versioned schema for Hybrid Multi-Tenant (HYB-01..04) and Config as Code (CFG-01..08).
-- Backward-compatible with existing Managed Control Plane deployments (nullable tenant_id on legacy rows).

CREATE TABLE IF NOT EXISTS cp_tenants (
  id TEXT PRIMARY KEY,
  org_unit_id TEXT NOT NULL,
  name TEXT NOT NULL,
  isolation_mode TEXT NOT NULL DEFAULT 'dedicated_schema'
    CHECK (isolation_mode IN ('dedicated_db', 'dedicated_schema', 'dedicated_deployment')),
  environments TEXT[] NOT NULL DEFAULT ARRAY['DEV', 'UAT', 'PROD'],
  quota JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  applied_commit TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cp_tenant_members (
  tenant_id TEXT NOT NULL REFERENCES cp_tenants(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES cp_users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_cp_tenant_members_user ON cp_tenant_members (user_id);

-- Extend existing tables with optional tenant attribution & service metadata
ALTER TABLE cp_teams ADD COLUMN IF NOT EXISTS tenant_id TEXT REFERENCES cp_tenants(id) ON DELETE RESTRICT;
ALTER TABLE cp_teams ADD COLUMN IF NOT EXISTS member_source TEXT NOT NULL DEFAULT 'local' CHECK (member_source IN ('local', 'idp'));
ALTER TABLE cp_teams ADD COLUMN IF NOT EXISTS applied_commit TEXT;
CREATE INDEX IF NOT EXISTS idx_cp_teams_tenant ON cp_teams (tenant_id);

ALTER TABLE cp_runtimes ADD COLUMN IF NOT EXISTS tenant_id TEXT REFERENCES cp_tenants(id) ON DELETE RESTRICT;
ALTER TABLE cp_runtimes ADD COLUMN IF NOT EXISTS service_category TEXT;
ALTER TABLE cp_runtimes ADD COLUMN IF NOT EXISTS runtime_scope TEXT NOT NULL DEFAULT 'dedicated' CHECK (runtime_scope IN ('dedicated', 'shared'));
ALTER TABLE cp_runtimes ADD COLUMN IF NOT EXISTS applied_commit TEXT;
CREATE INDEX IF NOT EXISTS idx_cp_runtimes_tenant_env ON cp_runtimes (tenant_id, environment);

ALTER TABLE cp_role_bindings ADD COLUMN IF NOT EXISTS tenant_id TEXT REFERENCES cp_tenants(id) ON DELETE CASCADE;
ALTER TABLE cp_role_bindings ADD COLUMN IF NOT EXISTS applied_commit TEXT;
CREATE INDEX IF NOT EXISTS idx_cp_role_bindings_tenant ON cp_role_bindings (tenant_id);

ALTER TABLE cp_audit_events ADD COLUMN IF NOT EXISTS tenant_id TEXT;
CREATE INDEX IF NOT EXISTS idx_cp_audit_events_tenant_ts ON cp_audit_events (tenant_id, timestamp DESC, id DESC);

-- HYB-02 / CFG-01: SharedService publications (immutable contract versions per provider)
CREATE TABLE IF NOT EXISTS cp_shared_services (
  id TEXT NOT NULL,
  provider_tenant_id TEXT NOT NULL REFERENCES cp_tenants(id) ON DELETE RESTRICT,
  environment TEXT NOT NULL CHECK (environment IN ('DEV', 'UAT', 'PROD')),
  owner_team_id UUID NOT NULL REFERENCES cp_teams(id) ON DELETE RESTRICT,
  service_category TEXT NOT NULL,
  runtime_id UUID NOT NULL REFERENCES cp_runtimes(id) ON DELETE RESTRICT,
  component_kind TEXT NOT NULL CHECK (component_kind IN ('agent', 'team', 'workflow')),
  component_id TEXT NOT NULL,
  contract_version TEXT NOT NULL,
  input_schema_ref TEXT NOT NULL,
  output_schema_ref TEXT NOT NULL,
  data_classes TEXT[] NOT NULL DEFAULT '{}',
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'listed')),
  allowed_tenant_ids TEXT[] NOT NULL DEFAULT '{}',
  isolation TEXT NOT NULL DEFAULT 'consumer-tenant' CHECK (isolation IN ('consumer-tenant', 'dedicated-deployment')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  applied_commit TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (provider_tenant_id, environment, id)
);

CREATE INDEX IF NOT EXISTS idx_cp_shared_services_category ON cp_shared_services (environment, service_category);

-- HYB-02 / CFG-01: ServiceSubscription bindings (only created via applied config snapshot)
CREATE TABLE IF NOT EXISTS cp_service_subscriptions (
  id TEXT NOT NULL,
  consumer_tenant_id TEXT NOT NULL REFERENCES cp_tenants(id) ON DELETE RESTRICT,
  environment TEXT NOT NULL CHECK (environment IN ('DEV', 'UAT', 'PROD')),
  provider_tenant_id TEXT NOT NULL REFERENCES cp_tenants(id) ON DELETE RESTRICT,
  publication_id TEXT NOT NULL,
  contract_version TEXT NOT NULL,
  consumer_runtime_id UUID NOT NULL REFERENCES cp_runtimes(id) ON DELETE RESTRICT,
  workflow_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  actions TEXT[] NOT NULL DEFAULT ARRAY['invoke'],
  max_concurrent_runs INTEGER NOT NULL DEFAULT 5 CHECK (max_concurrent_runs >= 1),
  timeout_seconds INTEGER NOT NULL DEFAULT 30 CHECK (timeout_seconds >= 1),
  expires_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'expired')),
  approval_evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
  applied_commit TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (consumer_tenant_id, environment, id),
  FOREIGN KEY (provider_tenant_id, environment, publication_id)
    REFERENCES cp_shared_services (provider_tenant_id, environment, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_cp_service_subscriptions_step_unique
  ON cp_service_subscriptions (consumer_tenant_id, environment, consumer_runtime_id, workflow_id, step_id, contract_version)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_cp_service_subscriptions_provider
  ON cp_service_subscriptions (provider_tenant_id, environment, publication_id);

-- CFG-03: Preview plans (no mutation of applied state, short-lived digest binding)
CREATE TABLE IF NOT EXISTS cp_config_plans (
  id UUID PRIMARY KEY,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('platform', 'tenant')),
  tenant_id TEXT,
  environment TEXT CHECK (environment IS NULL OR environment IN ('DEV', 'UAT', 'PROD')),
  base_commit TEXT NOT NULL,
  digest TEXT NOT NULL,
  policy_version TEXT NOT NULL DEFAULT 'v1',
  changes JSONB NOT NULL,
  diff JSONB NOT NULL,
  blocking_reasons JSONB NOT NULL DEFAULT '[]'::jsonb,
  approval_requirements JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cp_config_plans_scope ON cp_config_plans (scope_type, tenant_id, created_at DESC);

-- CFG-03 / CFG-04 / CFG-08: Config change requests (PR lifecycle)
CREATE TABLE IF NOT EXISTS cp_config_changes (
  id UUID PRIMARY KEY,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('platform', 'tenant')),
  tenant_id TEXT,
  environment TEXT CHECK (environment IS NULL OR environment IN ('DEV', 'UAT', 'PROD')),
  plan_id UUID NOT NULL REFERENCES cp_config_plans(id) ON DELETE RESTRICT,
  digest TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'in_review'
    CHECK (status IN ('draft', 'in_review', 'merged', 'applying', 'applied', 'rejected', 'superseded', 'failed')),
  pr_ref TEXT,
  base_commit TEXT NOT NULL,
  desired_commit TEXT,
  applied_commit TEXT,
  approvals JSONB NOT NULL DEFAULT '[]'::jsonb,
  affected_tenants TEXT[] NOT NULL DEFAULT '{}',
  error_summary TEXT,
  created_by TEXT NOT NULL,
  request_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_cp_config_changes_idempotency
  ON cp_config_changes (created_by, scope_type, COALESCE(tenant_id, ''), idempotency_key);

CREATE INDEX IF NOT EXISTS idx_cp_config_changes_scope ON cp_config_changes (scope_type, tenant_id, created_at DESC);

-- CFG-05 / CFG-07: Sync state & lock per config source
CREATE TABLE IF NOT EXISTS cp_config_sync_state (
  scope_key TEXT PRIMARY KEY,
  desired_commit TEXT,
  applied_commit TEXT,
  last_checked_at TIMESTAMPTZ,
  sync_state TEXT NOT NULL DEFAULT 'Unknown'
    CHECK (sync_state IN ('Pending', 'Applying', 'Failed', 'Unknown', 'Drifted', 'Synced')),
  drift_items JSONB NOT NULL DEFAULT '[]'::jsonb,
  error_reason TEXT,
  snapshot_hash TEXT,
  lock_holder TEXT,
  lock_until TIMESTAMPTZ,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- CFG-07: Emergency suspensions (independent of Git sync / rollback / restart)
CREATE TABLE IF NOT EXISTS cp_config_suspensions (
  id UUID PRIMARY KEY,
  target_kind TEXT NOT NULL CHECK (target_kind IN ('Runtime', 'ServiceSubscription')),
  target_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES cp_tenants(id) ON DELETE RESTRICT,
  provider_tenant_id TEXT,
  publication_id TEXT,
  environment TEXT NOT NULL CHECK (environment IN ('DEV', 'UAT', 'PROD')),
  reason TEXT NOT NULL,
  review_at TIMESTAMPTZ NOT NULL,
  ticket_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  unlocked_by TEXT,
  unlocked_at TIMESTAMPTZ,
  unlock_reason TEXT,
  request_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cp_config_suspensions_active
  ON cp_config_suspensions (target_kind, target_id, environment)
  WHERE active = TRUE;

-- HYB-03 / HYB-04: Cross-tenant workflow run dependencies & atomic operationId dedup
CREATE TABLE IF NOT EXISTS cp_workflow_run_dependencies (
  id UUID PRIMARY KEY,
  correlation_id TEXT NOT NULL,
  consumer_tenant_id TEXT NOT NULL REFERENCES cp_tenants(id) ON DELETE RESTRICT,
  environment TEXT NOT NULL CHECK (environment IN ('DEV', 'UAT', 'PROD')),
  parent_runtime_id UUID NOT NULL REFERENCES cp_runtimes(id) ON DELETE RESTRICT,
  parent_run_id TEXT NOT NULL,
  workflow_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  binding_id TEXT,
  provider_tenant_id TEXT,
  publication_id TEXT,
  contract_version TEXT,
  operation_id TEXT NOT NULL,
  input_digest TEXT NOT NULL,
  child_runtime_id UUID,
  child_run_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'running', 'completed', 'failed', 'unknown', 'cancelled', 'blocked')),
  attempt INTEGER NOT NULL DEFAULT 1,
  duration_ms INTEGER,
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_cp_workflow_dep_operation_unique
  ON cp_workflow_run_dependencies (consumer_tenant_id, environment, parent_runtime_id, step_id, operation_id);

CREATE INDEX IF NOT EXISTS idx_cp_workflow_dep_parent
  ON cp_workflow_run_dependencies (consumer_tenant_id, parent_runtime_id, parent_run_id);
