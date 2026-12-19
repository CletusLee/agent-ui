-- Phase 2 staging tables. They do not activate or replace legacy authorization.
-- Inventory and approval must precede migration of existing bindings.
CREATE OR REPLACE FUNCTION cp_tenant_environments_unique(values_to_check TEXT[])
RETURNS BOOLEAN LANGUAGE SQL IMMUTABLE STRICT PARALLEL SAFE
AS $$ SELECT cardinality(values_to_check) = count(DISTINCT value)
      FROM unnest(values_to_check) AS item(value) $$;

CREATE TABLE IF NOT EXISTS cp_tenant_role_bindings (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES cp_tenants(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES cp_users(id) ON DELETE RESTRICT,
  role TEXT NOT NULL CHECK (role IN ('tenant_admin', 'developer', 'operator', 'viewer')),
  runtime_scoped BOOLEAN NOT NULL DEFAULT FALSE,
  environments TEXT[] NOT NULL CHECK (
    cardinality(environments) > 0
    AND array_position(environments, NULL) IS NULL
    AND environments <@ ARRAY['DEV', 'UAT', 'PROD']::TEXT[]
    AND cp_tenant_environments_unique(environments)
  ),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, user_id),
  UNIQUE (id, tenant_id)
);

-- runtime_id is constrained to the same owner tenant. The application also
-- validates the runtime environment against the binding environments.
CREATE UNIQUE INDEX IF NOT EXISTS idx_cp_runtimes_id_tenant
  ON cp_runtimes (id, tenant_id);
CREATE TABLE IF NOT EXISTS cp_tenant_role_binding_runtimes (
  binding_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  runtime_id UUID NOT NULL,
  PRIMARY KEY (binding_id, runtime_id),
  FOREIGN KEY (binding_id, tenant_id)
    REFERENCES cp_tenant_role_bindings(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (runtime_id, tenant_id)
    REFERENCES cp_runtimes(id, tenant_id) ON DELETE RESTRICT
);
