import { readFileSync } from 'node:fs'

export type ControlPlaneMode = 'direct' | 'managed'
export type ConfigManagementMode = 'legacy' | 'gitops' | 'versioned'
export type TenantRbacMode = 'legacy_only' | 'dual_intersection' | 'tenant_rbac_only'
export type AuthProviderKind = 'postgres' | 'enterprise_stub'
export type AuthzProviderKind = 'postgres' | 'enterprise_stub'
export type AuditStoreKind = 'stdout' | 'postgres'

export type ApprovedEndpointOption = {
  id: string
  label: string
  baseUrl: string
  allowedEnvironments?: ('DEV' | 'UAT' | 'PROD')[]
  allowedTeams?: string[]
}

export type ApprovedCredentialOption = {
  id: string
  label: string
  vaultKvPath: string
  allowedEnvironments?: ('DEV' | 'UAT' | 'PROD')[]
  allowedTeams?: string[]
}

export type RuntimeOptionsConfig = {
  endpoints: ApprovedEndpointOption[]
  credentials: ApprovedCredentialOption[]
}

export class ControlPlaneConfigError extends Error {
  readonly code = 'invalid_configuration'
  constructor(message: string) {
    super(message)
    this.name = 'ControlPlaneConfigError'
  }
}

export function getControlPlaneMode(): ControlPlaneMode {
  const raw = (process.env.CONTROL_PLANE_MODE ?? 'direct').trim().toLowerCase()
  if (raw === '' || raw === 'direct') return 'direct'
  if (raw === 'managed') return 'managed'
  throw new ControlPlaneConfigError(
    `Unsupported CONTROL_PLANE_MODE "${raw}". Expected "direct" or "managed".`
  )
}

export function isManagedMode(): boolean {
  return getControlPlaneMode() === 'managed'
}

export function isMultiTenantEnabled(): boolean {
  return process.env.CONTROL_PLANE_MULTI_TENANT === 'true'
}

export function getConfigManagementMode(): ConfigManagementMode {
  const raw = (process.env.CONTROL_PLANE_CONFIG_MODE ?? 'legacy').trim().toLowerCase()
  if (raw === '' || raw === 'legacy') return 'legacy'
  if (raw === 'gitops') return 'gitops'
  if (raw === 'versioned') return 'versioned'
  throw new ControlPlaneConfigError(
    `Unsupported CONTROL_PLANE_CONFIG_MODE "${raw}". Expected "legacy", "gitops", or "versioned".`
  )
}

export function isGitOpsConfigEnabled(): boolean {
  return getConfigManagementMode() === 'gitops'
}

export function isVersionedConfigEnabled(): boolean {
  return getConfigManagementMode() === 'versioned'
}

export function isManagedConfigModeEnabled(): boolean {
  const mode = getConfigManagementMode()
  return mode === 'gitops' || mode === 'versioned'
}

export function getTenantRbacMode(): TenantRbacMode {
  const raw = (process.env.CONTROL_PLANE_TENANT_RBAC_MODE ?? 'legacy_only').trim().toLowerCase()
  if (raw === '' || raw === 'legacy_only') return 'legacy_only'
  if (raw === 'dual_intersection') return 'dual_intersection'
  if (raw === 'tenant_rbac_only') return 'tenant_rbac_only'
  throw new ControlPlaneConfigError(
    `Unsupported CONTROL_PLANE_TENANT_RBAC_MODE "${raw}". Expected "legacy_only", "dual_intersection", or "tenant_rbac_only".`
  )
}

export type GitOpsSourceConfig = {
  repoId: string
  protectedBranch: string
  policyVersion: string
  freshnessTtlSeconds: number
  planTtlSeconds: number
  autoMergeDocsOnly: boolean
}

export function getGitOpsSourceConfig(): GitOpsSourceConfig {
  const freshnessRaw = Number(process.env.CONTROL_PLANE_GITOPS_FRESHNESS_SECONDS ?? 300)
  const planTtlRaw = Number(process.env.CONTROL_PLANE_GITOPS_PLAN_TTL_SECONDS ?? 900)
  return {
    repoId: process.env.CONTROL_PLANE_GITOPS_REPO?.trim() || 'platform-config-repo',
    protectedBranch: process.env.CONTROL_PLANE_GITOPS_BRANCH?.trim() || 'main',
    policyVersion: process.env.CONTROL_PLANE_GITOPS_POLICY_VERSION?.trim() || 'v1',
    freshnessTtlSeconds: Number.isFinite(freshnessRaw) && freshnessRaw >= 30 ? Math.floor(freshnessRaw) : 300,
    planTtlSeconds: Number.isFinite(planTtlRaw) && planTtlRaw >= 60 ? Math.floor(planTtlRaw) : 900,
    autoMergeDocsOnly: process.env.CONTROL_PLANE_GITOPS_AUTO_MERGE_DOCS === 'true'
  }
}

export function getAuthProviderKind(): AuthProviderKind {
  const raw = (process.env.CONTROL_PLANE_AUTH_PROVIDER ?? 'postgres').trim().toLowerCase()
  if (raw === 'postgres' || raw === 'enterprise_stub') return raw
  throw new ControlPlaneConfigError(`Unsupported CONTROL_PLANE_AUTH_PROVIDER "${raw}".`)
}

export function getAuthzProviderKind(): AuthzProviderKind {
  const raw = (process.env.CONTROL_PLANE_AUTHZ_PROVIDER ?? 'postgres').trim().toLowerCase()
  if (raw === 'postgres' || raw === 'enterprise_stub') return raw
  throw new ControlPlaneConfigError(`Unsupported CONTROL_PLANE_AUTHZ_PROVIDER "${raw}".`)
}

export function getAuditStoreKind(): AuditStoreKind {
  const raw = (process.env.CONTROL_PLANE_AUDIT_STORE ?? 'stdout').trim().toLowerCase()
  if (raw === 'stdout' || raw === 'postgres') return raw
  throw new ControlPlaneConfigError(`Unsupported CONTROL_PLANE_AUDIT_STORE "${raw}".`)
}

export function getSessionTtlSeconds(): number {
  const raw = Number(process.env.CONTROL_PLANE_SESSION_TTL_SECONDS ?? 28800)
  if (!Number.isFinite(raw) || raw < 60 || raw > 604800) return 28800
  return Math.floor(raw)
}

export function allowInsecureLocalCookie(): boolean {
  return process.env.CONTROL_PLANE_INSECURE_LOCAL_COOKIE === 'true'
}

export type VaultConfig = {
  addr: string
  namespace?: string
  dbMount: string
  dbRole: string
  kvMount: string
  roleId?: string
  secretId?: string
  tokenFile?: string
}

function readOptionalFile(path?: string): string | undefined {
  if (!path?.trim()) return undefined
  try {
    return readFileSync(path.trim(), 'utf8').trim() || undefined
  } catch {
    return undefined
  }
}

export function getVaultConfig(): VaultConfig | null {
  const addr = process.env.VAULT_ADDR?.trim()
  if (!addr) return null
  const roleId = process.env.VAULT_ROLE_ID?.trim() || readOptionalFile(process.env.VAULT_ROLE_ID_FILE)
  const secretId = process.env.VAULT_SECRET_ID?.trim() || readOptionalFile(process.env.VAULT_SECRET_ID_FILE)
  return {
    addr: addr.replace(/\/+$/, ''),
    namespace: process.env.VAULT_NAMESPACE?.trim() || undefined,
    dbMount: (process.env.VAULT_DB_MOUNT?.trim() || 'database').replace(/^\/+|\/+$/g, ''),
    dbRole: process.env.VAULT_DB_ROLE?.trim() || 'cp-app',
    kvMount: (process.env.VAULT_KV_MOUNT?.trim() || 'secret').replace(/^\/+|\/+$/g, ''),
    roleId,
    secretId,
    tokenFile: process.env.VAULT_TOKEN_FILE?.trim() || undefined
  }
}

export type PostgresConfig = {
  host: string
  port: number
  database: string
  schema?: string
  ssl: boolean
  staticUrl?: string
}

export function getPostgresConfig(): PostgresConfig {
  const schema = process.env.CONTROL_PLANE_DB_SCHEMA?.trim() || undefined
  if (schema && !/^[a-z_][a-z0-9_]{0,62}$/i.test(schema)) {
    throw new ControlPlaneConfigError('Invalid CONTROL_PLANE_DB_SCHEMA identifier.')
  }
  const staticUrl = process.env.CONTROL_PLANE_DATABASE_URL?.trim() || undefined
  const host = process.env.CONTROL_PLANE_DB_HOST?.trim() || '127.0.0.1'
  const port = Number(process.env.CONTROL_PLANE_DB_PORT ?? 5432)
  const database = process.env.CONTROL_PLANE_DB_NAME?.trim() || 'agent_control_plane'
  const ssl = process.env.CONTROL_PLANE_DB_SSL === 'true'
  return {
    host,
    port: Number.isFinite(port) && port > 0 ? port : 5432,
    database,
    schema,
    ssl,
    staticUrl
  }
}

export function loadRuntimeOptions(): RuntimeOptionsConfig {
  const filePath = process.env.CONTROL_PLANE_RUNTIME_OPTIONS_FILE?.trim()
  const rawJson = filePath
    ? readOptionalFile(filePath)
    : process.env.CONTROL_PLANE_RUNTIME_OPTIONS?.trim()
  if (!rawJson) return { endpoints: [], credentials: [] }
  try {
    const parsed = JSON.parse(rawJson) as Partial<RuntimeOptionsConfig>
    const endpoints: ApprovedEndpointOption[] = Array.isArray(parsed.endpoints)
      ? parsed.endpoints.filter(
          (e): e is ApprovedEndpointOption =>
            Boolean(e && typeof e.id === 'string' && typeof e.label === 'string' && typeof e.baseUrl === 'string')
        )
      : []
    const credentials: ApprovedCredentialOption[] = Array.isArray(parsed.credentials)
      ? parsed.credentials.filter(
          (c): c is ApprovedCredentialOption =>
            Boolean(c && typeof c.id === 'string' && typeof c.label === 'string' && typeof c.vaultKvPath === 'string')
        )
      : []
    return { endpoints, credentials }
  } catch {
    return { endpoints: [], credentials: [] }
  }
}

export type OptionalIntegrationSummary = {
  id: string
  label: string
  state: 'not_configured' | 'unknown'
  checkedAt: string | null
}

/**
 * MGD-03a / MGD-03b: Never probes optional integrations or reads Vault when listing services.
 * Only inspects whether non-secret deployment config is present.
 */
export function getOptionalIntegrationSummaries(): OptionalIntegrationSummary[] {
  const specs = [
    { id: 'grafana_tempo', label: 'Grafana / Tempo', env: ['GRAFANA_URL', 'TEMPO_URL'] },
    { id: 'elk_loki', label: 'ELK / Loki', env: ['AUDIT_QUERY_URL', 'LOKI_URL', 'ELASTICSEARCH_URL'] },
    { id: 'langfuse', label: 'Langfuse', env: ['LANGFUSE_BASE_URL', 'LANGFUSE_HOST'] },
    { id: 'git_jira', label: 'GitHub / GitLab / Jira', env: ['GITHUB_API_URL', 'GITLAB_API_URL', 'JIRA_BASE_URL'] },
    { id: 'smtp_webhook', label: 'SMTP / Webhook', env: ['SMTP_HOST', 'ALERT_WEBHOOK_URL'] }
  ]
  return specs.map((spec) => {
    const configured = spec.env.some((key) => Boolean(process.env[key]?.trim()))
    return {
      id: spec.id,
      label: spec.label,
      state: configured ? 'unknown' : 'not_configured',
      checkedAt: null
    }
  })
}
