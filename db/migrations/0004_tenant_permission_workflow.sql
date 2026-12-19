-- 0004_tenant_permission_workflow.sql
-- HYB-07: Add 'withdrawn' lifecycle status for cp_config_changes and index for mine=true queries.

ALTER TABLE cp_config_changes
  DROP CONSTRAINT IF EXISTS cp_config_changes_status_check;

ALTER TABLE cp_config_changes
  ADD CONSTRAINT cp_config_changes_status_check
  CHECK (status IN ('draft', 'in_review', 'merged', 'applying', 'applied', 'rejected', 'superseded', 'failed', 'withdrawn'));

CREATE INDEX IF NOT EXISTS idx_cp_config_changes_created_by
  ON cp_config_changes (created_by, created_at DESC);
