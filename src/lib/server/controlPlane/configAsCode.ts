import { createHash } from 'node:crypto'
import type { ApprovedCredentialOption, ApprovedEndpointOption } from './config'
import { canonicalJson, parseSafeYaml, SafeYamlError } from './configYaml'
import { isDelegableRole, isFixedRole, isSensitiveAction } from './rbac'
import {
  CONFIG_RESOURCE_KINDS,
  SERVICE_CATEGORIES,
  type ConfigResourceKind,
  type ConfigSyncState,
  type DelegatedTeamAdminScope,
  type FixedRole,
  type RuntimeEnvironment
} from './types'

export const CONFIG_API_VERSION = 'agent-platform/v1alpha1'

const KIND_SET = new Set<string>(CONFIG_RESOURCE_KINDS)
const ENV_SET = new Set<string>(['DEV', 'UAT', 'PROD'])
const CATEGORY_SET = new Set<string>(SERVICE_CATEGORIES)
const STABLE_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/i
const FORBIDDEN_SELF_DECLARED_FIELDS = new Set([
  'status',
  'approvedBy',
  'approved_by',
  'active',
  'appliedCommit',
  'applied_commit',
  'effectiveStatus'
])
const SECRET_KEY_RE = /(?:password|secret|private[_-]?key|api[_-]?key|access[_-]?token|bearer|client[_-]?secret)/i
const SECRET_VALUE_RE = /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|sk-[a-zA-Z0-9]{16,}|ghp_[a-zA-Z0-9]{20,}|Bearer\s+[a-zA-Z0-9._-]{12,}|postgres(?:ql)?:\/\/[^/\s]+:[^@\s]+@)/i
const URL_VALUE_RE = /^https?:\/\//i
const REDACTED_MARKER_RE = /^(?:\[REDACTED\]|\*{4,}|<redacted>)$/i

export type ConfigResourceMetadata = {
  id: string
  tenantId?: string
  environment?: RuntimeEnvironment
  description?: string
  labels?: Record<string, string>
}

export type ConfigResourceDocument = {
  apiVersion: typeof CONFIG_API_VERSION
  kind: ConfigResourceKind
  metadata: ConfigResourceMetadata
  spec: Record<string, unknown>
}

export type ValidationIssue = {
  code: string
  path: string
  message: string
}

export type ResourceKey = string

export function makeResourceKey(doc: Pick<ConfigResourceDocument, 'kind' | 'metadata'>): ResourceKey {
  return [
    doc.kind,
    doc.metadata.tenantId ?? '_platform',
    doc.metadata.environment ?? '_global',
    doc.metadata.id
  ].join(':')
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v))
}

function scanForSecretsAndRedactions(
  value: unknown,
  path: string,
  issues: ValidationIssue[]
): void {
  if (typeof value === 'string') {
    if (SECRET_VALUE_RE.test(value)) {
      issues.push({
        code: 'plaintext_secret_forbidden',
        path,
        message: 'Plaintext secret or credential material is forbidden in config.'
      })
    }
    if (REDACTED_MARKER_RE.test(value.trim())) {
      issues.push({
        code: 'redacted_value_cannot_overwrite',
        path,
        message: 'Sanitized/redacted placeholder cannot be imported to overwrite protected fields.'
      })
    }
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) => scanForSecretsAndRedactions(item, `${path}[${idx}]`, issues))
    return
  }
  if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEY_RE.test(k) && k !== 'credentialRef' && k !== 'credentialMode') {
        issues.push({
          code: 'plaintext_secret_forbidden',
          path: `${path}.${k}`,
          message: `Secret-like field "${k}" is forbidden in config; use an approved Vault reference.`
        })
      }
      scanForSecretsAndRedactions(v, `${path}.${k}`, issues)
    }
  }
}

export function validateConfigFilePath(
  filePath: string,
  doc: ConfigResourceDocument,
  options?: { isSymlink?: boolean }
): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  if (options?.isSymlink) {
    issues.push({
      code: 'symlink_forbidden',
      path: filePath,
      message: 'Symbolic links are forbidden in configuration repositories.'
    })
    return issues
  }
  if (!filePath || filePath.includes('\\') || filePath.startsWith('/') || filePath.includes('..') || filePath.includes('\0')) {
    issues.push({
      code: 'invalid_config_path',
      path: filePath,
      message: 'Path traversal, absolute paths, and backslashes are forbidden.'
    })
    return issues
  }
  if (!filePath.endsWith('.yaml') && !filePath.endsWith('.yml')) {
    issues.push({
      code: 'invalid_config_path',
      path: filePath,
      message: 'Config file must use .yaml or .yml extension.'
    })
    return issues
  }

  const segments = filePath.split('/')
  if (doc.kind === 'Tenant') {
    if (segments[0] !== 'platform') {
      issues.push({
        code: 'path_scope_mismatch',
        path: filePath,
        message: 'Platform-level Tenant resource must live under platform/.'
      })
    }
    return issues
  }

  if (doc.metadata.tenantId) {
    if (segments[0] !== 'tenants' || segments[1] !== doc.metadata.tenantId) {
      issues.push({
        code: 'cross_tenant_path_mismatch',
        path: filePath,
        message: `Path "${filePath}" does not match metadata.tenantId "${doc.metadata.tenantId}".`
      })
    }
    if (doc.metadata.environment && segments[2] !== doc.metadata.environment) {
      issues.push({
        code: 'path_environment_mismatch',
        path: filePath,
        message: `Path "${filePath}" does not match metadata.environment "${doc.metadata.environment}".`
      })
    }
  } else if (segments[0] !== 'platform') {
    issues.push({
      code: 'path_scope_mismatch',
      path: filePath,
      message: 'Resources without tenantId must live under platform/.'
    })
  }
  return issues
}

export type ValidationOptions = {
  approvedEndpoints?: ApprovedEndpointOption[]
  approvedCredentials?: ApprovedCredentialOption[]
  expectedTenantId?: string
  expectedEnvironment?: RuntimeEnvironment
  filePath?: string
  isSymlink?: boolean
}

function checkUnknownKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  prefix: string,
  issues: ValidationIssue[]
): void {
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_SELF_DECLARED_FIELDS.has(key)) {
      issues.push({
        code: 'self_declared_status_forbidden',
        path: `${prefix}.${key}`,
        message: `Field "${key}" cannot be self-declared in config.`
      })
    } else if (!allowed.has(key)) {
      issues.push({
        code: 'unknown_field',
        path: `${prefix}.${key}`,
        message: `Unknown field "${key}" is not allowed by schema.`
      })
    }
  }
}

const TOP_LEVEL_KEYS = new Set(['apiVersion', 'kind', 'metadata', 'spec'])
const METADATA_KEYS = new Set(['id', 'tenantId', 'environment', 'description', 'labels'])

const SPEC_ALLOWED_KEYS: Record<ConfigResourceKind, ReadonlySet<string>> = {
  Tenant: new Set(['orgUnitId', 'name', 'isolationMode', 'environments', 'quota', 'dependencyList', 'retentionPlan']),
  Team: new Set(['name', 'slug', 'description', 'memberSource', 'memberIds', 'idpGroupId']),
  RoleBinding: new Set(['subjectType', 'subjectId', 'teamId', 'runtimeId', 'role', 'sensitiveActions']),
  Runtime: new Set([
    'name',
    'ownerTeamId',
    'endpointId',
    'credentialMode',
    'credentialRef',
    'teamCredentials',
    'enabled',
    'serviceCategory',
    'runtimeScope'
  ]),
  SharedService: new Set([
    'ownerTeamId',
    'serviceCategory',
    'runtimeId',
    'component',
    'contractVersion',
    'inputSchemaRef',
    'outputSchemaRef',
    'dataClasses',
    'visibility',
    'allowedTenantIds',
    'isolation'
  ]),
  ServiceSubscription: new Set([
    'providerTenantId',
    'publicationId',
    'contractVersion',
    'consumerRuntimeId',
    'workflowId',
    'stepId',
    'actions',
    'maxConcurrentRuns',
    'timeoutSeconds',
    'expiresAt'
  ])
}

/**
 * CFG-01: Normalize & validate a single resource from Form JSON, YAML text, or Git file.
 * Produces identical canonical object across all three input sources.
 */
export function parseAndValidateResource(
  input: string | Record<string, unknown>,
  options: ValidationOptions = {}
): { ok: true; document: ConfigResourceDocument; canonical: string; digest: string } | { ok: false; issues: ValidationIssue[] } {
  const issues: ValidationIssue[] = []
  let raw: Record<string, unknown>

  if (typeof input === 'string') {
    try {
      raw = parseSafeYaml(input)
    } catch (err) {
      if (err instanceof SafeYamlError) {
        return { ok: false, issues: [{ code: err.code, path: 'yaml', message: err.message }] }
      }
      return { ok: false, issues: [{ code: 'yaml_parse_error', path: 'yaml', message: 'Failed to parse YAML.' }] }
    }
  } else if (isPlainObject(input)) {
    raw = input
  } else {
    return { ok: false, issues: [{ code: 'invalid_document', path: '$', message: 'Config document must be an object or YAML string.' }] }
  }

  checkUnknownKeys(raw, TOP_LEVEL_KEYS, '$', issues)

  if (raw.apiVersion !== CONFIG_API_VERSION) {
    issues.push({
      code: 'unsupported_api_version',
      path: '$.apiVersion',
      message: `Unsupported apiVersion "${String(raw.apiVersion)}". Expected "${CONFIG_API_VERSION}".`
    })
  }

  if (typeof raw.kind !== 'string' || !KIND_SET.has(raw.kind)) {
    issues.push({
      code: 'unsupported_kind',
      path: '$.kind',
      message: `Unsupported kind "${String(raw.kind)}".`
    })
  }

  if (!isPlainObject(raw.metadata)) {
    issues.push({ code: 'invalid_metadata', path: '$.metadata', message: 'metadata must be an object.' })
  }
  if (!isPlainObject(raw.spec)) {
    issues.push({ code: 'invalid_spec', path: '$.spec', message: 'spec must be an object.' })
  }
  if (issues.length > 0) return { ok: false, issues }

  const kind = raw.kind as ConfigResourceKind
  const metaRaw = raw.metadata as Record<string, unknown>
  const specRaw = raw.spec as Record<string, unknown>

  checkUnknownKeys(metaRaw, METADATA_KEYS, '$.metadata', issues)
  checkUnknownKeys(specRaw, SPEC_ALLOWED_KEYS[kind], '$.spec', issues)
  scanForSecretsAndRedactions(metaRaw, '$.metadata', issues)
  scanForSecretsAndRedactions(specRaw, '$.spec', issues)

  const id = typeof metaRaw.id === 'string' ? metaRaw.id.trim() : ''
  if (!id || !STABLE_ID_RE.test(id)) {
    issues.push({
      code: 'invalid_id',
      path: '$.metadata.id',
      message: 'metadata.id must be a stable identifier (2-64 chars, alphanumeric/._-).'
    })
  }

  const tenantId = typeof metaRaw.tenantId === 'string' && metaRaw.tenantId.trim() ? metaRaw.tenantId.trim() : undefined
  const environment =
    typeof metaRaw.environment === 'string' && metaRaw.environment.trim()
      ? (metaRaw.environment.trim() as RuntimeEnvironment)
      : undefined

  if (environment && !ENV_SET.has(environment)) {
    issues.push({
      code: 'invalid_environment',
      path: '$.metadata.environment',
      message: `Invalid environment "${environment}".`
    })
  }

  // Scope requirements per kind
  if (kind === 'Tenant') {
    if (tenantId) {
      issues.push({ code: 'unexpected_tenant_id', path: '$.metadata.tenantId', message: 'Tenant resource must not set metadata.tenantId.' })
    }
    if (environment) {
      issues.push({ code: 'unexpected_environment', path: '$.metadata.environment', message: 'Tenant resource must not set metadata.environment.' })
    }
  } else if (kind === 'Team') {
    if (!tenantId) {
      issues.push({ code: 'missing_tenant_id', path: '$.metadata.tenantId', message: 'Team requires metadata.tenantId.' })
    }
  } else if (kind === 'Runtime' || kind === 'SharedService' || kind === 'ServiceSubscription') {
    if (!tenantId) {
      issues.push({ code: 'missing_tenant_id', path: '$.metadata.tenantId', message: `${kind} requires metadata.tenantId.` })
    }
    if (!environment) {
      issues.push({ code: 'missing_environment', path: '$.metadata.environment', message: `${kind} requires metadata.environment.` })
    }
  }

  if (options.expectedTenantId && tenantId && tenantId !== options.expectedTenantId) {
    issues.push({
      code: 'cross_tenant_scope_mismatch',
      path: '$.metadata.tenantId',
      message: `Document tenantId "${tenantId}" does not match target tenant "${options.expectedTenantId}".`
    })
  }
  if (options.expectedEnvironment && environment && environment !== options.expectedEnvironment) {
    issues.push({
      code: 'environment_scope_mismatch',
      path: '$.metadata.environment',
      message: `Document environment "${environment}" does not match target environment "${options.expectedEnvironment}".`
    })
  }

  // Kind-specific spec validation
  validateKindSpec(kind, specRaw, { tenantId, environment }, options, issues)

  if (issues.length > 0) return { ok: false, issues }

  const normalizedMeta: ConfigResourceMetadata = { id }
  if (tenantId) normalizedMeta.tenantId = tenantId
  if (environment) normalizedMeta.environment = environment
  if (typeof metaRaw.description === 'string' && metaRaw.description.trim()) {
    normalizedMeta.description = metaRaw.description.trim()
  }
  if (isPlainObject(metaRaw.labels)) {
    const labels: Record<string, string> = {}
    for (const [k, v] of Object.entries(metaRaw.labels)) {
      if (typeof v === 'string') labels[k] = v
    }
    if (Object.keys(labels).length) normalizedMeta.labels = labels
  }

  const normalizedSpec = normalizeSpec(kind, specRaw)
  const doc: ConfigResourceDocument = {
    apiVersion: CONFIG_API_VERSION,
    kind,
    metadata: normalizedMeta,
    spec: normalizedSpec
  }

  if (options.filePath) {
    issues.push(...validateConfigFilePath(options.filePath, doc, { isSymlink: options.isSymlink }))
    if (issues.length > 0) return { ok: false, issues }
  }

  const canonical = canonicalJson(doc)
  const digest = createHash('sha256').update(canonical).digest('hex')
  return { ok: true, document: doc, canonical, digest }
}

function validateKindSpec(
  kind: ConfigResourceKind,
  spec: Record<string, unknown>,
  ctx: { tenantId?: string; environment?: RuntimeEnvironment },
  options: ValidationOptions,
  issues: ValidationIssue[]
): void {
  if (kind === 'Tenant') {
    if (typeof spec.orgUnitId !== 'string' || !spec.orgUnitId.trim()) {
      issues.push({ code: 'missing_field', path: '$.spec.orgUnitId', message: 'Tenant.spec.orgUnitId is required.' })
    }
    if (typeof spec.name !== 'string' || !spec.name.trim()) {
      issues.push({ code: 'missing_field', path: '$.spec.name', message: 'Tenant.spec.name is required.' })
    }
    if (
      spec.isolationMode !== undefined &&
      !['dedicated_db', 'dedicated_schema', 'dedicated_deployment'].includes(String(spec.isolationMode))
    ) {
      issues.push({ code: 'invalid_field', path: '$.spec.isolationMode', message: 'Invalid isolationMode.' })
    }
    if (spec.environments !== undefined) {
      if (!Array.isArray(spec.environments) || !spec.environments.length || spec.environments.some((e) => !ENV_SET.has(String(e)))) {
        issues.push({ code: 'invalid_field', path: '$.spec.environments', message: 'environments must be non-empty list of DEV/UAT/PROD.' })
      }
    }
    if (spec.quota !== undefined && !isPlainObject(spec.quota)) {
      issues.push({ code: 'invalid_field', path: '$.spec.quota', message: 'quota must be an object.' })
    }
    return
  }

  if (kind === 'Team') {
    if (typeof spec.name !== 'string' || !spec.name.trim()) {
      issues.push({ code: 'missing_field', path: '$.spec.name', message: 'Team.spec.name is required.' })
    }
    const source = spec.memberSource ?? 'local'
    if (source !== 'local' && source !== 'idp') {
      issues.push({ code: 'invalid_field', path: '$.spec.memberSource', message: 'memberSource must be "local" or "idp".' })
    }
    // Dual-source prohibition: cannot manage both local memberIds and idpGroupId simultaneously
    if (source === 'idp' && Array.isArray(spec.memberIds) && spec.memberIds.length > 0) {
      issues.push({
        code: 'dual_membership_source_forbidden',
        path: '$.spec.memberIds',
        message: 'Cannot specify local memberIds when memberSource is "idp".'
      })
    }
    if (source === 'idp' && (typeof spec.idpGroupId !== 'string' || !spec.idpGroupId.trim())) {
      issues.push({ code: 'missing_field', path: '$.spec.idpGroupId', message: 'idpGroupId is required when memberSource is "idp".' })
    }
    return
  }

  if (kind === 'RoleBinding') {
    if (spec.subjectType !== 'user' && spec.subjectType !== 'team') {
      issues.push({ code: 'invalid_field', path: '$.spec.subjectType', message: 'subjectType must be "user" or "team".' })
    }
    if (typeof spec.subjectId !== 'string' || !spec.subjectId.trim()) {
      issues.push({ code: 'missing_field', path: '$.spec.subjectId', message: 'subjectId is required.' })
    }
    if (!isFixedRole(spec.role)) {
      issues.push({ code: 'invalid_role', path: '$.spec.role', message: `Role "${String(spec.role)}" is not one of the 5 fixed MGD roles.` })
    }
    if (spec.sensitiveActions !== undefined) {
      if (!Array.isArray(spec.sensitiveActions) || spec.sensitiveActions.some((a) => !isSensitiveAction(a))) {
        issues.push({ code: 'invalid_sensitive_action', path: '$.spec.sensitiveActions', message: 'Contains invalid sensitive action.' })
      }
    }
    return
  }

  if (kind === 'Runtime') {
    if (typeof spec.ownerTeamId !== 'string' || !spec.ownerTeamId.trim()) {
      issues.push({ code: 'missing_field', path: '$.spec.ownerTeamId', message: 'Runtime.spec.ownerTeamId is required.' })
    }
    if (typeof spec.endpointId !== 'string' || !spec.endpointId.trim()) {
      issues.push({ code: 'missing_field', path: '$.spec.endpointId', message: 'Runtime.spec.endpointId is required.' })
    } else if (URL_VALUE_RE.test(spec.endpointId.trim())) {
      issues.push({
        code: 'arbitrary_url_forbidden',
        path: '$.spec.endpointId',
        message: 'Arbitrary URLs are forbidden; use an approved endpointId.'
      })
    } else if (options.approvedEndpoints) {
      const ep = options.approvedEndpoints.find((e) => e.id === spec.endpointId)
      if (!ep) {
        issues.push({
          code: 'unapproved_endpoint',
          path: '$.spec.endpointId',
          message: `Endpoint "${spec.endpointId}" is not in the approved endpoint registry.`
        })
      } else if (ctx.environment && ep.allowedEnvironments?.length && !ep.allowedEnvironments.includes(ctx.environment)) {
        issues.push({
          code: 'endpoint_environment_mismatch',
          path: '$.spec.endpointId',
          message: `Endpoint "${spec.endpointId}" is not approved for ${ctx.environment}.`
        })
      }
    }

    const credMode = spec.credentialMode ?? 'service_account'
    if (credMode !== 'service_account' && credMode !== 'per_team') {
      issues.push({ code: 'invalid_field', path: '$.spec.credentialMode', message: 'credentialMode must be service_account or per_team.' })
    }
    if (credMode === 'service_account') {
      if (typeof spec.credentialRef !== 'string' || !spec.credentialRef.trim()) {
        issues.push({ code: 'missing_credential_ref', path: '$.spec.credentialRef', message: 'credentialRef is required for service_account mode.' })
      } else if (options.approvedCredentials) {
        const cred = options.approvedCredentials.find((c) => c.id === spec.credentialRef)
        if (!cred) {
          issues.push({
            code: 'unapproved_credential_ref',
            path: '$.spec.credentialRef',
            message: `Credential ref "${spec.credentialRef}" is not in the approved registry.`
          })
        } else if (ctx.environment && cred.allowedEnvironments?.length && !cred.allowedEnvironments.includes(ctx.environment)) {
          issues.push({
            code: 'credential_environment_mismatch',
            path: '$.spec.credentialRef',
            message: `Credential ref "${spec.credentialRef}" is not approved for ${ctx.environment}.`
          })
        }
      }
    }
    if (spec.enabled !== undefined && typeof spec.enabled !== 'boolean') {
      issues.push({ code: 'invalid_field', path: '$.spec.enabled', message: 'enabled must be boolean.' })
    }
    if (spec.serviceCategory !== undefined && !CATEGORY_SET.has(String(spec.serviceCategory))) {
      issues.push({ code: 'invalid_service_category', path: '$.spec.serviceCategory', message: 'Invalid serviceCategory.' })
    }
    return
  }

  if (kind === 'SharedService') {
    for (const reqKey of ['ownerTeamId', 'serviceCategory', 'runtimeId', 'contractVersion', 'inputSchemaRef', 'outputSchemaRef']) {
      if (typeof spec[reqKey] !== 'string' || !(spec[reqKey] as string).trim()) {
        issues.push({ code: 'missing_field', path: `$.spec.${reqKey}`, message: `SharedService.spec.${reqKey} is required.` })
      }
    }
    if (spec.serviceCategory && !CATEGORY_SET.has(String(spec.serviceCategory))) {
      issues.push({ code: 'invalid_service_category', path: '$.spec.serviceCategory', message: 'Invalid serviceCategory.' })
    }
    if (!isPlainObject(spec.component)) {
      issues.push({ code: 'missing_field', path: '$.spec.component', message: 'component object is required.' })
    } else {
      if (!['agent', 'team', 'workflow'].includes(String(spec.component.kind))) {
        issues.push({ code: 'invalid_field', path: '$.spec.component.kind', message: 'component.kind must be agent, team, or workflow.' })
      }
      if (typeof spec.component.id !== 'string' || !spec.component.id.trim()) {
        issues.push({ code: 'missing_field', path: '$.spec.component.id', message: 'component.id is required.' })
      }
    }
    if (spec.visibility !== undefined && spec.visibility !== 'private' && spec.visibility !== 'listed') {
      issues.push({ code: 'invalid_field', path: '$.spec.visibility', message: 'visibility must be private or listed.' })
    }
    if (spec.isolation !== undefined && spec.isolation !== 'consumer-tenant' && spec.isolation !== 'dedicated-deployment') {
      issues.push({ code: 'invalid_field', path: '$.spec.isolation', message: 'isolation must be consumer-tenant or dedicated-deployment.' })
    }
    return
  }

  if (kind === 'ServiceSubscription') {
    for (const reqKey of ['providerTenantId', 'publicationId', 'contractVersion', 'consumerRuntimeId', 'workflowId', 'stepId', 'expiresAt']) {
      if (typeof spec[reqKey] !== 'string' || !(spec[reqKey] as string).trim()) {
        issues.push({ code: 'missing_field', path: `$.spec.${reqKey}`, message: `ServiceSubscription.spec.${reqKey} is required.` })
      }
    }
    if (typeof spec.expiresAt === 'string' && Number.isNaN(Date.parse(spec.expiresAt))) {
      issues.push({ code: 'invalid_expires_at', path: '$.spec.expiresAt', message: 'expiresAt must be a valid ISO-8601 timestamp.' })
    }
    if (spec.actions !== undefined) {
      if (!Array.isArray(spec.actions) || !spec.actions.length || spec.actions.some((a) => a !== 'invoke')) {
        issues.push({ code: 'invalid_actions', path: '$.spec.actions', message: 'ServiceSubscription actions may only contain "invoke".' })
      }
    }
    if (spec.maxConcurrentRuns !== undefined && (!Number.isInteger(spec.maxConcurrentRuns) || Number(spec.maxConcurrentRuns) < 1)) {
      issues.push({ code: 'invalid_quota', path: '$.spec.maxConcurrentRuns', message: 'maxConcurrentRuns must be a positive integer.' })
    }
    if (spec.timeoutSeconds !== undefined && (!Number.isInteger(spec.timeoutSeconds) || Number(spec.timeoutSeconds) < 1)) {
      issues.push({ code: 'invalid_timeout', path: '$.spec.timeoutSeconds', message: 'timeoutSeconds must be a positive integer.' })
    }
  }
}

function normalizeSpec(kind: ConfigResourceKind, spec: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...spec }
  if (kind === 'Tenant') {
    out.isolationMode = spec.isolationMode ?? 'dedicated_schema'
    out.environments = Array.isArray(spec.environments) ? [...new Set(spec.environments.map(String))].sort() : ['DEV', 'UAT', 'PROD']
    out.quota = isPlainObject(spec.quota) ? spec.quota : {}
  } else if (kind === 'Team') {
    out.memberSource = spec.memberSource ?? 'local'
    if (Array.isArray(spec.memberIds)) out.memberIds = [...new Set(spec.memberIds.map(String))].sort()
  } else if (kind === 'RoleBinding') {
    out.sensitiveActions = Array.isArray(spec.sensitiveActions)
      ? [...new Set(spec.sensitiveActions.map(String))].sort()
      : []
  } else if (kind === 'Runtime') {
    out.credentialMode = spec.credentialMode ?? 'service_account'
    out.enabled = spec.enabled ?? true
    out.runtimeScope = spec.runtimeScope ?? 'dedicated'
  } else if (kind === 'SharedService') {
    out.visibility = spec.visibility ?? 'private'
    out.isolation = spec.isolation ?? 'consumer-tenant'
    out.dataClasses = Array.isArray(spec.dataClasses) ? [...new Set(spec.dataClasses.map(String))].sort() : []
    out.allowedTenantIds = Array.isArray(spec.allowedTenantIds) ? [...new Set(spec.allowedTenantIds.map(String))].sort() : []
  } else if (kind === 'ServiceSubscription') {
    out.actions = Array.isArray(spec.actions) ? [...new Set(spec.actions.map(String))].sort() : ['invoke']
    out.maxConcurrentRuns = spec.maxConcurrentRuns ?? 5
    out.timeoutSeconds = spec.timeoutSeconds ?? 30
  }
  return out
}

/**
 * CFG-01 / CFG-03: Full snapshot dependency-graph validation.
 * Rejects duplicate resources, missing refs, cross-environment refs, circular dependencies,
 * quota violations, and removing the last active platform_admin.
 */
export function validateSnapshotGraph(
  documents: ConfigResourceDocument[],
  options: { requirePlatformAdmin?: boolean } = {}
): { ok: true; byKey: Map<ResourceKey, ConfigResourceDocument> } | { ok: false; issues: ValidationIssue[] } {
  const issues: ValidationIssue[] = []
  const byKey = new Map<ResourceKey, ConfigResourceDocument>()

  const tenants = new Map<string, ConfigResourceDocument>()
  const teams = new Map<string, ConfigResourceDocument>()
  const runtimes = new Map<string, ConfigResourceDocument>()
  const sharedServices = new Map<string, ConfigResourceDocument>()
  const subscriptions: ConfigResourceDocument[] = []
  const roleBindings: ConfigResourceDocument[] = []

  for (const doc of documents) {
    const key = makeResourceKey(doc)
    if (byKey.has(key)) {
      issues.push({
        code: 'duplicate_resource',
        path: key,
        message: `Duplicate resource definition for "${key}".`
      })
      continue
    }
    byKey.set(key, doc)

    if (doc.kind === 'Tenant') tenants.set(doc.metadata.id, doc)
    else if (doc.kind === 'Team') teams.set(`${doc.metadata.tenantId}:${doc.metadata.id}`, doc)
    else if (doc.kind === 'Runtime') runtimes.set(`${doc.metadata.tenantId}:${doc.metadata.environment}:${doc.metadata.id}`, doc)
    else if (doc.kind === 'SharedService') sharedServices.set(`${doc.metadata.tenantId}:${doc.metadata.environment}:${doc.metadata.id}`, doc)
    else if (doc.kind === 'ServiceSubscription') subscriptions.push(doc)
    else if (doc.kind === 'RoleBinding') roleBindings.push(doc)
  }

  // Validate Tenant references for Teams & Runtimes
  for (const team of teams.values()) {
    if (team.metadata.tenantId && !tenants.has(team.metadata.tenantId)) {
      issues.push({
        code: 'missing_tenant_ref',
        path: makeResourceKey(team),
        message: `Team references unknown tenant "${team.metadata.tenantId}".`
      })
    }
  }

  for (const rt of runtimes.values()) {
    const tid = rt.metadata.tenantId!
    if (!tenants.has(tid)) {
      issues.push({ code: 'missing_tenant_ref', path: makeResourceKey(rt), message: `Runtime references unknown tenant "${tid}".` })
    }
    const ownerTeamId = String(rt.spec.ownerTeamId ?? '')
    if (!teams.has(`${tid}:${ownerTeamId}`)) {
      issues.push({
        code: 'missing_team_ref',
        path: makeResourceKey(rt),
        message: `Runtime references unknown ownerTeamId "${ownerTeamId}" in tenant "${tid}".`
      })
    }
  }

  // Validate SharedService references (same tenant & same environment!)
  for (const svc of sharedServices.values()) {
    const tid = svc.metadata.tenantId!
    const env = svc.metadata.environment!
    const rtId = String(svc.spec.runtimeId ?? '')
    if (!runtimes.has(`${tid}:${env}:${rtId}`)) {
      issues.push({
        code: 'missing_or_cross_env_runtime_ref',
        path: makeResourceKey(svc),
        message: `SharedService runtimeId "${rtId}" does not exist in tenant "${tid}" environment "${env}".`
      })
    }
    const ownerTeamId = String(svc.spec.ownerTeamId ?? '')
    if (!teams.has(`${tid}:${ownerTeamId}`)) {
      issues.push({
        code: 'missing_team_ref',
        path: makeResourceKey(svc),
        message: `SharedService ownerTeamId "${ownerTeamId}" does not exist in tenant "${tid}".`
      })
    }
  }

  // Validate ServiceSubscription references, cross-env prohibition, step uniqueness, quotas, and cycles
  const stepSlots = new Set<string>()
  const graphEdges = new Map<string, Set<string>>()

  for (const sub of subscriptions) {
    const consumerTid = sub.metadata.tenantId!
    const env = sub.metadata.environment!
    const providerTid = String(sub.spec.providerTenantId)
    const pubId = String(sub.spec.publicationId)
    const consumerRtId = String(sub.spec.consumerRuntimeId)
    const contractVersion = String(sub.spec.contractVersion)
    const workflowId = String(sub.spec.workflowId)
    const stepId = String(sub.spec.stepId)
    const subKey = makeResourceKey(sub)

    if (!tenants.has(consumerTid)) {
      issues.push({ code: 'missing_tenant_ref', path: subKey, message: `Unknown consumer tenant "${consumerTid}".` })
    }
    if (!runtimes.has(`${consumerTid}:${env}:${consumerRtId}`)) {
      issues.push({
        code: 'missing_or_cross_env_runtime_ref',
        path: subKey,
        message: `Consumer runtime "${consumerRtId}" not found in "${consumerTid}" (${env}).`
      })
    }

    const pub = sharedServices.get(`${providerTid}:${env}:${pubId}`)
    if (!pub) {
      // Check if it exists in another environment to give a clear cross_environment error
      const existsOtherEnv = ['DEV', 'UAT', 'PROD'].some(
        (otherEnv) => otherEnv !== env && sharedServices.has(`${providerTid}:${otherEnv}:${pubId}`)
      )
      issues.push({
        code: existsOtherEnv ? 'cross_environment_ref_forbidden' : 'missing_publication_ref',
        path: subKey,
        message: existsOtherEnv
          ? `Cross-environment subscription to "${providerTid}/${pubId}" is forbidden.`
          : `Referenced SharedService "${providerTid}/${pubId}" not found in ${env}.`
      })
    } else {
      if (String(pub.spec.contractVersion) !== contractVersion) {
        issues.push({
          code: 'contract_version_mismatch',
          path: subKey,
          message: `Subscription contractVersion "${contractVersion}" does not match publication "${String(pub.spec.contractVersion)}".`
        })
      }
      if (pub.spec.visibility === 'listed') {
        const allowed = Array.isArray(pub.spec.allowedTenantIds) ? pub.spec.allowedTenantIds.map(String) : []
        if (consumerTid !== providerTid && !allowed.includes(consumerTid)) {
          issues.push({
            code: 'tenant_not_allowed_by_publication',
            path: subKey,
            message: `Tenant "${consumerTid}" is not in allowedTenantIds for "${pubId}".`
          })
        }
      } else if (pub.spec.visibility === 'private' && consumerTid !== providerTid) {
        issues.push({
          code: 'publication_is_private',
          path: subKey,
          message: `SharedService "${pubId}" is private and cannot be subscribed cross-tenant.`
        })
      }
    }

    // One active target per workflow step
    const slotKey = `${consumerTid}:${env}:${consumerRtId}:${workflowId}:${stepId}`
    if (stepSlots.has(slotKey)) {
      issues.push({
        code: 'duplicate_step_binding',
        path: subKey,
        message: `Workflow "${workflowId}" step "${stepId}" may have at most one active subscription target.`
      })
    } else {
      stepSlots.add(slotKey)
    }

    // Quota check
    const consumerTenant = tenants.get(consumerTid)
    const quota = consumerTenant && isPlainObject(consumerTenant.spec.quota) ? consumerTenant.spec.quota : null
    if (quota && typeof quota.maxConcurrentRuns === 'number') {
      const requested = Number(sub.spec.maxConcurrentRuns ?? 5)
      if (requested > quota.maxConcurrentRuns) {
        issues.push({
          code: 'quota_exceeded',
          path: subKey,
          message: `Requested maxConcurrentRuns (${requested}) exceeds tenant quota (${quota.maxConcurrentRuns}).`
        })
      }
    }

    // Build dependency graph edge: consumer (tenant:env:runtime:workflow) -> provider (tenant:env:runtime:component)
    const fromNode = `${consumerTid}:${env}:${consumerRtId}:${workflowId}`
    if (pub) {
      const comp = pub.spec.component as { id: string }
      const toNode = `${providerTid}:${env}:${String(pub.spec.runtimeId)}:${comp.id}`
      if (!graphEdges.has(fromNode)) graphEdges.set(fromNode, new Set())
      graphEdges.get(fromNode)!.add(toNode)
    }
  }

  // Cycle detection (DFS 3-color)
  const color = new Map<string, 0 | 1 | 2>()
  const hasCycle = (node: string): boolean => {
    color.set(node, 1)
    const neighbors = graphEdges.get(node)
    if (neighbors) {
      for (const next of neighbors) {
        const c = color.get(next) ?? 0
        if (c === 1) return true
        if (c === 0 && hasCycle(next)) return true
      }
    }
    color.set(node, 2)
    return false
  }
  for (const node of graphEdges.keys()) {
    if ((color.get(node) ?? 0) === 0 && hasCycle(node)) {
      issues.push({
        code: 'circular_dependency_forbidden',
        path: node,
        message: `Circular service dependency detected involving "${node}".`
      })
      break
    }
  }

  // Ensure at least one global platform_admin remains if required
  if (options.requirePlatformAdmin) {
    const hasAdmin = roleBindings.some(
      (rb) =>
        rb.spec.role === 'platform_admin' &&
        !rb.metadata.tenantId &&
        !rb.metadata.environment &&
        !rb.spec.teamId &&
        !rb.spec.runtimeId
    )
    if (!hasAdmin) {
      issues.push({
        code: 'last_platform_admin_protected',
        path: '$.RoleBinding',
        message: 'Cannot remove the last active platform_admin binding.'
      })
    }
  }

  if (issues.length > 0) return { ok: false, issues }
  return { ok: true, byKey }
}

export type ProposedChangeItem = {
  op: 'create' | 'update' | 'delete'
  kind: ConfigResourceKind
  id: string
  tenantId?: string
  environment?: RuntimeEnvironment
  expectedRevision?: number
  document?: ConfigResourceDocument
  yaml?: string
  reason?: string
}

export type ApprovalRequirement = {
  rule: string
  role: 'tenant_reviewer' | 'provider_reviewer' | 'platform_reviewer'
  tenantId?: string
  minCount: number
  description: string
}

export type PlanDiffItem = {
  op: 'create' | 'update' | 'delete'
  key: ResourceKey
  kind: ConfigResourceKind
  id: string
  tenantId?: string
  environment?: RuntimeEnvironment
  privilegeExpansion: boolean
  isShrinkOrRevoke: boolean
  changedFields: string[]
  affectedWorkflows: string[]
}

export type PlanEvaluationResult = {
  ok: boolean
  digest: string
  diff: PlanDiffItem[]
  blockingReasons: ValidationIssue[]
  approvalRequirements: ApprovalRequirement[]
  affectedTenants: string[]
  nextDocuments: ConfigResourceDocument[]
}

function isSubscriptionExpansion(prev: ConfigResourceDocument, next: ConfigResourceDocument): boolean {
  const prevRuns = Number(prev.spec.maxConcurrentRuns ?? 0)
  const nextRuns = Number(next.spec.maxConcurrentRuns ?? 0)
  const prevTimeout = Number(prev.spec.timeoutSeconds ?? 0)
  const nextTimeout = Number(next.spec.timeoutSeconds ?? 0)
  const prevExp = Date.parse(String(prev.spec.expiresAt ?? ''))
  const nextExp = Date.parse(String(next.spec.expiresAt ?? ''))
  return nextRuns > prevRuns || nextTimeout > prevTimeout || nextExp > prevExp
}

function isRoleBindingExpansion(prev: ConfigResourceDocument, next: ConfigResourceDocument): boolean {
  const rank: Record<FixedRole, number> = {
    viewer: 1,
    developer: 2,
    operator: 3,
    team_admin: 4,
    platform_admin: 5
  }
  const prevRole = prev.spec.role as FixedRole
  const nextRole = next.spec.role as FixedRole
  if ((rank[nextRole] ?? 0) > (rank[prevRole] ?? 0)) return true
  const prevSens = new Set((prev.spec.sensitiveActions as string[]) ?? [])
  const nextSens = (next.spec.sensitiveActions as string[]) ?? []
  return nextSens.some((s) => !prevSens.has(s))
}

export type ActorAuthzContext = {
  isPlatformAdmin: boolean
  managedScopes: DelegatedTeamAdminScope[]
  teamIds: string[]
  tenantIds: string[]
}

export function hasDelegatedScope(
  authz: ActorAuthzContext,
  teamId: string | undefined | null,
  environment: RuntimeEnvironment | undefined | null
): boolean {
  if (authz.isPlatformAdmin) return true
  if (!teamId) return false
  return authz.managedScopes.some((s) => {
    if (s.teamId !== teamId) return false
    if (s.environment === null) return true
    if (!environment) return false
    return s.environment === environment
  })
}

export function canActorManageAnyInTenant(
  authz: ActorAuthzContext,
  tenantId: string,
  tenantTeamIds: Set<string>
): boolean {
  if (authz.isPlatformAdmin) return true
  if (!authz.tenantIds.includes(tenantId)) return false
  return authz.managedScopes.some((s) => tenantTeamIds.has(s.teamId))
}

/**
 * HYB-05: Per-resource authorization check for reading raw YAML and proposing changes.
 * Prevents a Team Admin of Team A (UAT) from reading YAML or proposing on Team B or PROD.
 */
export function evaluateResourceAccess(params: {
  authz: ActorAuthzContext
  doc: ConfigResourceDocument
  existingMap: Map<ResourceKey, ConfigResourceDocument>
}): { canViewYaml: boolean; availableActions: string[] } {
  const { authz, doc, existingMap } = params
  if (authz.isPlatformAdmin) {
    return { canViewYaml: true, availableActions: ['read', 'propose_update', 'propose_delete'] }
  }

  const env = doc.metadata.environment ?? null
  if (doc.kind === 'Tenant') {
    return { canViewYaml: false, availableActions: ['read'] }
  }
  if (doc.kind === 'Team') {
    const allowed = hasDelegatedScope(authz, doc.metadata.id, null)
    return allowed
      ? { canViewYaml: true, availableActions: ['read', 'propose_update'] }
      : { canViewYaml: false, availableActions: ['read'] }
  }
  if (doc.kind === 'Runtime' || doc.kind === 'SharedService') {
    const ownerTeamId = typeof doc.spec.ownerTeamId === 'string' ? doc.spec.ownerTeamId : null
    const allowed = hasDelegatedScope(authz, ownerTeamId, env)
    return allowed
      ? { canViewYaml: true, availableActions: ['read', 'propose_update', 'propose_delete'] }
      : { canViewYaml: false, availableActions: ['read'] }
  }
  if (doc.kind === 'RoleBinding') {
    const teamId = typeof doc.spec.teamId === 'string' ? doc.spec.teamId : null
    const role = typeof doc.spec.role === 'string' ? doc.spec.role : ''
    const inScope = hasDelegatedScope(authz, teamId, env)
    if (!inScope) return { canViewYaml: false, availableActions: ['read'] }
    if (isDelegableRole(role)) {
      return { canViewYaml: true, availableActions: ['read', 'propose_update', 'propose_delete'] }
    }
    return { canViewYaml: true, availableActions: ['read'] }
  }
  if (doc.kind === 'ServiceSubscription') {
    const consumerRtId = typeof doc.spec.consumerRuntimeId === 'string' ? doc.spec.consumerRuntimeId : null
    const consumerRt = consumerRtId
      ? existingMap.get(`Runtime:${doc.metadata.tenantId}:${env}:${consumerRtId}`)
      : undefined
    const consumerOwnerTeam = consumerRt && typeof consumerRt.spec.ownerTeamId === 'string' ? consumerRt.spec.ownerTeamId : null
    const canConsumerManage = consumerOwnerTeam
      ? hasDelegatedScope(authz, consumerOwnerTeam, env)
      : authz.managedScopes.some((s) => (s.environment === null || s.environment === env) && authz.tenantIds.includes(doc.metadata.tenantId ?? ''))
    if (canConsumerManage) {
      return { canViewYaml: true, availableActions: ['read', 'propose_update', 'propose_delete'] }
    }
    // Provider team admin may propose revoking only their own publication's subscription
    const providerTid = typeof doc.spec.providerTenantId === 'string' ? doc.spec.providerTenantId : null
    const pubId = typeof doc.spec.publicationId === 'string' ? doc.spec.publicationId : null
    if (providerTid && pubId && authz.tenantIds.includes(providerTid)) {
      const pub = existingMap.get(`SharedService:${providerTid}:${env}:${pubId}`)
      const pubOwnerTeam = pub && typeof pub.spec.ownerTeamId === 'string' ? pub.spec.ownerTeamId : null
      if (hasDelegatedScope(authz, pubOwnerTeam, env)) {
        return { canViewYaml: false, availableActions: ['read', 'propose_revoke'] }
      }
    }
    return { canViewYaml: false, availableActions: ['read'] }
  }
  return { canViewYaml: false, availableActions: ['read'] }
}

/**
 * A YAML restriction must also apply to the JSON representation of the same
 * resource. Only explicitly listed display fields are exposed without full
 * configuration access.
 */
export function configResourceForReader(
  doc: ConfigResourceDocument,
  actorId: string,
  canViewFull: boolean
): ConfigResourceDocument | null {
  if (canViewFull) return doc
  if (doc.kind === 'RoleBinding' &&
      (doc.spec.subjectType !== 'user' || doc.spec.subjectId !== actorId)) return null
  const displayKeys: Record<ConfigResourceKind, readonly string[]> = {
    Tenant: ['name', 'orgUnitId', 'isolationMode', 'environments'],
    Team: ['name'],
    RoleBinding: ['subjectType', 'subjectId', 'role'],
    Runtime: ['name', 'serviceCategory', 'runtimeScope', 'enabled'],
    SharedService: ['serviceCategory', 'contractVersion', 'visibility'],
    ServiceSubscription: ['providerTenantId', 'publicationId', 'contractVersion']
  }
  const spec: Record<string, unknown> = {}
  for (const key of displayKeys[doc.kind]) {
    if (Object.hasOwn(doc.spec, key)) spec[key] = doc.spec[key]
  }
  if (doc.kind === 'SharedService' && isPlainObject(doc.spec.component)) {
    const component = doc.spec.component
    spec.component = {
      ...(typeof component.kind === 'string' ? { kind: component.kind } : {}),
      ...(typeof component.id === 'string' ? { id: component.id } : {})
    }
  }
  if (doc.kind === 'Tenant' && isPlainObject(doc.spec.quota) &&
      typeof doc.spec.quota.maxConcurrentRuns === 'number') {
    spec.quota = { maxConcurrentRuns: doc.spec.quota.maxConcurrentRuns }
  }
  return {
    apiVersion: doc.apiVersion,
    kind: doc.kind,
    metadata: {
      id: doc.metadata.id,
      ...(doc.metadata.tenantId ? { tenantId: doc.metadata.tenantId } : {}),
      ...(doc.metadata.environment ? { environment: doc.metadata.environment } : {})
    },
    spec
  }
}

/**
 * HYB-05: Strict per-change target authorization check.
 * Every dimension (tenant, team, environment, resource, op, delegable role) must match.
 */
function checkChangeAuthorization(params: {
  authz: ActorAuthzContext
  scopeType: 'platform' | 'tenant'
  tenantId?: string
  ch: ProposedChangeItem
  prev?: ConfigResourceDocument
  nextDoc?: ConfigResourceDocument
  existingMap: Map<ResourceKey, ConfigResourceDocument>
}): ValidationIssue | null {
  const { authz, scopeType, tenantId, ch, prev, nextDoc, existingMap } = params
  const key = makeResourceKey({
    kind: ch.kind,
    metadata: { id: ch.id, tenantId: ch.tenantId, environment: ch.environment }
  })

  if (authz.isPlatformAdmin) {
    return null
  }

  // Non-platform-admin can never use platform scope or touch Tenant resources
  if (scopeType === 'platform' || ch.kind === 'Tenant') {
    return {
      code: 'forbidden_platform_admin_required',
      path: key,
      message: 'Only Platform Admin may modify platform-level or Tenant resources.'
    }
  }

  const targetEnv = ch.environment ?? prev?.metadata.environment ?? nextDoc?.metadata.environment ?? null

  // Provider-initiated revoke: only op === 'delete' on a binding targeting a publication owned by actor's team
  const isProviderRevoke =
    ch.kind === 'ServiceSubscription' &&
    ch.op === 'delete' &&
    Boolean(prev) &&
    String(prev!.spec.providerTenantId ?? '') === (tenantId ?? '') &&
    Boolean(tenantId && authz.tenantIds.includes(tenantId))

  const targetTenantId = ch.tenantId ?? tenantId
  if (!isProviderRevoke && (!targetTenantId || !authz.tenantIds.includes(targetTenantId))) {
    return {
      code: 'forbidden_out_of_scope',
      path: key,
      message: 'You are not authorized to modify resources in this tenant.'
    }
  }

  if (ch.kind === 'Team') {
    if (ch.op === 'create' || ch.op === 'delete') {
      return {
        code: 'forbidden_platform_admin_required',
        path: key,
        message: 'Creating or deleting Teams requires Platform Admin approval.'
      }
    }
    if (!hasDelegatedScope(authz, ch.id, null)) {
      return {
        code: 'forbidden_out_of_scope',
        path: key,
        message: 'You can only update Teams within your delegated scope.'
      }
    }
    return null
  }

  if (ch.kind === 'RoleBinding') {
    const prevTeam = prev && typeof prev.spec.teamId === 'string' ? prev.spec.teamId : null
    const nextTeam = nextDoc && typeof nextDoc.spec.teamId === 'string' ? nextDoc.spec.teamId : null
    const targetTeam = nextTeam ?? prevTeam
    if (!targetTeam || !hasDelegatedScope(authz, targetTeam, targetEnv)) {
      return {
        code: targetEnv ? 'forbidden_environment_scope' : 'forbidden_out_of_scope',
        path: key,
        message: 'You do not have delegated Team Admin permission for this team and environment.'
      }
    }
    if (prev && !isDelegableRole(prev.spec.role)) {
      return {
        code: 'forbidden_role_delegation',
        path: key,
        message: `Team Admin cannot modify or remove "${String(prev.spec.role)}" role bindings.`
      }
    }
    if (nextDoc && !isDelegableRole(nextDoc.spec.role)) {
      return {
        code: 'forbidden_role_delegation',
        path: key,
        message: `Team Admin may only delegate developer, operator, or viewer roles (not "${String(nextDoc.spec.role)}").`
      }
    }
    return null
  }

  if (ch.kind === 'Runtime' || ch.kind === 'SharedService') {
    const prevTeam = prev && typeof prev.spec.ownerTeamId === 'string' ? prev.spec.ownerTeamId : null
    const nextTeam = nextDoc && typeof nextDoc.spec.ownerTeamId === 'string' ? nextDoc.spec.ownerTeamId : null
    if (prevTeam && !hasDelegatedScope(authz, prevTeam, prev?.metadata.environment ?? targetEnv)) {
      return {
        code: 'forbidden_out_of_scope',
        path: key,
        message: 'You do not have delegated Team Admin permission for the existing owning team/environment.'
      }
    }
    if (nextTeam && !hasDelegatedScope(authz, nextTeam, targetEnv)) {
      return {
        code: 'forbidden_out_of_scope',
        path: key,
        message: 'You do not have delegated Team Admin permission for the target owning team/environment.'
      }
    }
    if (!prevTeam && !nextTeam) {
      return {
        code: 'forbidden_out_of_scope',
        path: key,
        message: 'Missing owning team scope.'
      }
    }
    return null
  }

  if (ch.kind === 'ServiceSubscription') {
    // Provider-initiated revoke: only op === 'delete' on a binding targeting a publication owned by actor's team
    if (ch.op === 'delete' && prev) {
      const providerTid = String(prev.spec.providerTenantId ?? '')
      const pubId = String(prev.spec.publicationId ?? '')
      if (providerTid && providerTid === tenantId && authz.tenantIds.includes(providerTid) && pubId) {
        const pub = existingMap.get(`SharedService:${providerTid}:${prev.metadata.environment}:${pubId}`)
        const pubOwnerTeam = pub && typeof pub.spec.ownerTeamId === 'string' ? pub.spec.ownerTeamId : null
        if (hasDelegatedScope(authz, pubOwnerTeam, prev.metadata.environment ?? targetEnv)) {
          return null
        }
      }
    }
    const consumerRtId = String(nextDoc?.spec.consumerRuntimeId ?? prev?.spec.consumerRuntimeId ?? '')
    const consumerRt = consumerRtId
      ? existingMap.get(`Runtime:${targetTenantId}:${targetEnv}:${consumerRtId}`)
      : undefined
    const ownerTeam = consumerRt && typeof consumerRt.spec.ownerTeamId === 'string' ? consumerRt.spec.ownerTeamId : null
    if (ownerTeam) {
      if (!hasDelegatedScope(authz, ownerTeam, targetEnv)) {
        return {
          code: 'forbidden_environment_scope',
          path: key,
          message: 'You do not have delegated Team Admin permission for this consumer runtime and environment.'
        }
      }
      return null
    }
    // Fallback if runtime wasn't in existing map yet: require matching team_admin scope in that environment
    const hasEnvScope = authz.managedScopes.some(
      (s) => s.environment === null || s.environment === targetEnv
    )
    if (!hasEnvScope) {
      return {
        code: 'forbidden_environment_scope',
        path: key,
        message: 'You do not have delegated Team Admin permission in this environment.'
      }
    }
    return null
  }

  return {
    code: 'forbidden_out_of_scope',
    path: key,
    message: 'Unauthorized configuration change.'
  }
}

/**
 * CFG-03 / CFG-08: Compute a deterministic, non-mutating Plan with diff,
 * dependency checks, and required review policies.
 */
export function evaluateConfigPlan(params: {
  baseCommit: string
  actorId: string
  scopeType: 'platform' | 'tenant'
  tenantId?: string
  existingDocuments: ConfigResourceDocument[]
  existingRevisions?: Map<ResourceKey, number>
  changes: ProposedChangeItem[]
  approvedEndpoints?: ApprovedEndpointOption[]
  approvedCredentials?: ApprovedCredentialOption[]
  requirePlatformAdmin?: boolean
  actorVisibleTenantIds?: Set<string>
  actorAuthorization?: ActorAuthzContext
}): PlanEvaluationResult {
  const blockingReasons: ValidationIssue[] = []
  const diff: PlanDiffItem[] = []
  const approvalReqMap = new Map<string, ApprovalRequirement>()
  const affectedTenants = new Set<string>()
  const existingMap = new Map<ResourceKey, ConfigResourceDocument>()

  for (const doc of params.existingDocuments) {
    existingMap.set(makeResourceKey(doc), doc)
  }
  const workingMap = new Map<ResourceKey, ConfigResourceDocument>(existingMap)

  let hasAnyExpansion = false
  let hasAnyRevoke = false

  for (const ch of params.changes) {
    const key = makeResourceKey({
      kind: ch.kind,
      metadata: { id: ch.id, tenantId: ch.tenantId, environment: ch.environment }
    })
    const prev = existingMap.get(key)

    // Tenant-scoped caller cannot touch platform resources or other tenants
    // Exception: provider-initiated delete/revoke of a ServiceSubscription targeting provider's own publication
    const isProviderRevokeCandidate =
      params.scopeType === 'tenant' &&
      ch.kind === 'ServiceSubscription' &&
      ch.op === 'delete' &&
      prev &&
      prev.spec.providerTenantId === params.tenantId
    if (params.scopeType === 'tenant' && !isProviderRevokeCandidate) {
      if (ch.kind === 'Tenant' || (ch.tenantId && ch.tenantId !== params.tenantId)) {
        blockingReasons.push({
          code: 'cross_tenant_write_forbidden',
          path: key,
          message: 'Cannot modify platform or another tenant resource from a tenant-scoped plan.'
        })
        continue
      }
    }

    // Revision check on update/delete
    if ((ch.op === 'update' || ch.op === 'delete') && params.existingRevisions) {
      const actualRev = params.existingRevisions.get(key)
      if (prev && (!Number.isSafeInteger(ch.expectedRevision) || Number(ch.expectedRevision) < 1)) {
        blockingReasons.push({
          code: 'expected_revision_required',
          path: key,
          message: 'Updates and removals require the revision previously displayed to the caller.'
        })
        continue
      }
      if (prev && actualRev === undefined) {
        blockingReasons.push({
          code: 'current_revision_unavailable',
          path: key,
          message: 'The current resource revision is unavailable.'
        })
        continue
      }
      if (actualRev !== undefined && ch.expectedRevision !== undefined && ch.expectedRevision !== actualRev) {
        blockingReasons.push({
          code: 'revision_conflict',
          path: key,
          message: `Expected revision ${ch.expectedRevision}, actual revision is ${actualRev}.`
        })
        continue
      }
    }

    if (ch.op === 'delete') {
      if (!prev) {
        blockingReasons.push({ code: 'resource_not_found', path: key, message: `Resource "${key}" does not exist.` })
        continue
      }
      if (params.actorAuthorization) {
        const authzErr = checkChangeAuthorization({
          authz: params.actorAuthorization,
          scopeType: params.scopeType,
          tenantId: params.tenantId,
          ch,
          prev,
          existingMap
        })
        if (authzErr) {
          blockingReasons.push(authzErr)
          continue
        }
      }
      workingMap.delete(key)
      hasAnyRevoke = true
      if (prev.metadata.tenantId) affectedTenants.add(prev.metadata.tenantId)
      if (prev.kind === 'ServiceSubscription' && typeof prev.spec.providerTenantId === 'string') {
        affectedTenants.add(prev.spec.providerTenantId)
      }

      // Tenant removal requires dependency list & retention plan + platform approval
      if (prev.kind === 'Tenant') {
        if (!ch.reason || !ch.reason.trim()) {
          blockingReasons.push({
            code: 'tenant_removal_requires_plan',
            path: key,
            message: 'Tenant removal requires dependency list and data retention plan in reason.'
          })
        }
        approvalReqMap.set('platform:tenant_removal', {
          rule: 'tenant_removal',
          role: 'platform_reviewer',
          minCount: 1,
          description: 'Removing a tenant requires independent platform review, a dependency list and a retention plan.'
        })
      }

      diff.push({
        op: 'delete',
        key,
        kind: ch.kind,
        id: ch.id,
        tenantId: prev.metadata.tenantId,
        environment: prev.metadata.environment,
        privilegeExpansion: false,
        isShrinkOrRevoke: true,
        changedFields: ['*'],
        affectedWorkflows: prev.kind === 'ServiceSubscription' ? [String(prev.spec.workflowId)] : []
      })
      continue
    }

    // create or update
    const input = ch.yaml ?? ch.document
    if (!input) {
      blockingReasons.push({ code: 'missing_document', path: key, message: 'Create/update requires document or yaml.' })
      continue
    }

    const parsed = parseAndValidateResource(input, {
      approvedEndpoints: params.approvedEndpoints,
      approvedCredentials: params.approvedCredentials,
      expectedTenantId: params.scopeType === 'tenant' ? params.tenantId : undefined
    })
    if (!parsed.ok) {
      blockingReasons.push(...parsed.issues)
      continue
    }

    const nextDoc = parsed.document
    const nextKey = makeResourceKey(nextDoc)
    if (nextKey !== key) {
      blockingReasons.push({
        code: 'change_key_mismatch',
        path: key,
        message: `Document identity "${nextKey}" does not match change target "${key}".`
      })
      continue
    }

    if (ch.op === 'create' && prev) {
      blockingReasons.push({ code: 'resource_already_exists', path: key, message: `Resource "${key}" already exists.` })
      continue
    }
    if (ch.op === 'update' && !prev) {
      blockingReasons.push({ code: 'resource_not_found', path: key, message: `Resource "${key}" does not exist.` })
      continue
    }

    if (params.actorAuthorization) {
      const authzErr = checkChangeAuthorization({
        authz: params.actorAuthorization,
        scopeType: params.scopeType,
        tenantId: params.tenantId,
        ch,
        prev,
        nextDoc,
        existingMap
      })
      if (authzErr) {
        blockingReasons.push(authzErr)
        continue
      }
    }

    // SharedService contract immutability check
    if (ch.op === 'update' && prev && nextDoc.kind === 'SharedService') {
      const immutableFields = ['contractVersion', 'inputSchemaRef', 'outputSchemaRef']
      for (const f of immutableFields) {
        if (prev.spec[f] !== nextDoc.spec[f]) {
          blockingReasons.push({
            code: 'contract_immutable',
            path: `${key}.spec.${f}`,
            message: `Published contract field "${f}" cannot be mutated in place; publish a new version.`
          })
        }
      }
    }

    // Self-grant prohibition on RoleBinding
    if (nextDoc.kind === 'RoleBinding' && nextDoc.spec.subjectType === 'user' && nextDoc.spec.subjectId === params.actorId) {
      blockingReasons.push({
        code: 'self_grant_forbidden',
        path: key,
        message: 'Self-granting or elevating own RoleBinding is forbidden.'
      })
    }

    workingMap.set(key, nextDoc)
    if (nextDoc.metadata.tenantId) affectedTenants.add(nextDoc.metadata.tenantId)

    let privilegeExpansion = false
    let isShrinkOrRevoke = false
    const changedFields: string[] = []

    if (!prev) {
      privilegeExpansion = nextDoc.kind === 'RoleBinding' || nextDoc.kind === 'ServiceSubscription'
      changedFields.push(...Object.keys(nextDoc.spec))
    } else {
      for (const k of new Set([...Object.keys(prev.spec), ...Object.keys(nextDoc.spec)])) {
        if (canonicalJson(prev.spec[k]) !== canonicalJson(nextDoc.spec[k])) {
          changedFields.push(k)
        }
      }
      if (nextDoc.kind === 'ServiceSubscription') {
        privilegeExpansion = isSubscriptionExpansion(prev, nextDoc)
        isShrinkOrRevoke = !privilegeExpansion && changedFields.length > 0
      } else if (nextDoc.kind === 'RoleBinding') {
        privilegeExpansion = isRoleBindingExpansion(prev, nextDoc)
        isShrinkOrRevoke = !privilegeExpansion && changedFields.length > 0
      }
    }

    if (privilegeExpansion) hasAnyExpansion = true
    if (isShrinkOrRevoke) hasAnyRevoke = true

    // Determine approval requirements (CFG-08 baseline)
    if (nextDoc.metadata.environment === 'PROD' || nextDoc.kind === 'Tenant' || (nextDoc.kind === 'RoleBinding' && !nextDoc.metadata.tenantId)) {
      approvalReqMap.set('platform:prod_or_policy', {
        rule: 'prod_or_platform_policy',
        role: 'platform_reviewer',
        minCount: 1,
        description: 'Production and platform authorization changes require independent platform review.'
      })
    }
    if ((nextDoc.kind === 'Runtime' || nextDoc.kind === 'Team') && ch.op === 'create') {
      approvalReqMap.set('platform:runtime_or_team_create', {
        rule: 'runtime_or_team_create',
        role: 'platform_reviewer',
        minCount: 1,
        description: 'Creating runtimes or teams requires platform approval.'
      })
    }
    if (nextDoc.kind === 'ServiceSubscription') {
      const consumerTid = nextDoc.metadata.tenantId!
      const providerTid = String(nextDoc.spec.providerTenantId)
      affectedTenants.add(providerTid)
      if (ch.op === 'create' || privilegeExpansion) {
        approvalReqMap.set(`consumer:${consumerTid}`, {
          rule: 'cross_tenant_consumer_approval',
          role: 'tenant_reviewer',
          tenantId: consumerTid,
          minCount: 1,
          description: `An authorized reviewer for the consumer (${consumerTid}) must approve.`
        })
        if (providerTid !== consumerTid) {
          approvalReqMap.set(`provider:${providerTid}`, {
            rule: 'cross_tenant_provider_approval',
            role: 'provider_reviewer',
            tenantId: providerTid,
            minCount: 1,
            description: `An authorized reviewer for the provider (${providerTid}) must approve.`
          })
        }
      }
    } else if (nextDoc.metadata.tenantId && !approvalReqMap.has(`tenant:${nextDoc.metadata.tenantId}`)) {
      approvalReqMap.set(`tenant:${nextDoc.metadata.tenantId}`, {
        rule: 'tenant_reviewer',
        role: 'tenant_reviewer',
        tenantId: nextDoc.metadata.tenantId,
        minCount: 1,
        description: `An authorized reviewer for the tenant (${nextDoc.metadata.tenantId}) must approve.`
      })
    }

    diff.push({
      op: ch.op,
      key,
      kind: nextDoc.kind,
      id: nextDoc.metadata.id,
      tenantId: nextDoc.metadata.tenantId,
      environment: nextDoc.metadata.environment,
      privilegeExpansion,
      isShrinkOrRevoke,
      changedFields,
      affectedWorkflows: nextDoc.kind === 'ServiceSubscription' ? [String(nextDoc.spec.workflowId)] : []
    })
  }

  // CFG-08: Revoke/shrink PR cannot smuggle privilege expansion
  if (hasAnyRevoke && hasAnyExpansion) {
    blockingReasons.push({
      code: 'revoke_cannot_smuggle_expansion',
      path: '$',
      message: 'A shrink/revoke change cannot be bundled with privilege expansion in the same change request.'
    })
  }

  // Full dependency graph validation on resulting snapshot
  const nextDocuments = [...workingMap.values()]
  const graphCheck = validateSnapshotGraph(nextDocuments, {
    requirePlatformAdmin: params.requirePlatformAdmin
  })
  if (!graphCheck.ok) {
    for (const issue of graphCheck.issues) {
      // Mask invisible cross-tenant dependency details (CFG-06 / section 3.2)
      if (params.actorVisibleTenantIds && issue.path.includes(':')) {
        const pathTenant = issue.path.split(':')[1]
        if (pathTenant && pathTenant !== '_platform' && !params.actorVisibleTenantIds.has(pathTenant)) {
          blockingReasons.push({
            code: issue.code,
            path: 'restricted_dependency',
            message: 'Blocked by an active dependency outside your authorized tenant scope.'
          })
          continue
        }
      }
      blockingReasons.push(issue)
    }
  }

  const digestPayload = canonicalJson({
    baseCommit: params.baseCommit,
    scopeType: params.scopeType,
    tenantId: params.tenantId ?? null,
    diff
  })
  const digest = createHash('sha256').update(digestPayload).digest('hex')

  return {
    ok: blockingReasons.length === 0,
    digest,
    diff,
    blockingReasons,
    approvalRequirements: [...approvalReqMap.values()],
    affectedTenants: [...affectedTenants].sort(),
    nextDocuments
  }
}

export type ApprovalEvidenceRecord = {
  reviewerId: string
  role: 'tenant_reviewer' | 'provider_reviewer' | 'platform_reviewer'
  tenantId?: string
  approvedDigest: string
  approvedBaseCommit: string
  approvedAt: string
  reviewerActive: boolean
  reviewerStillAuthorized: boolean
}

export type GitMergeEvidence = {
  repoId: string
  branch: string
  prRef: string | null
  authorId: string
  claimedAuthorId: string
  baseCommit: string
  mergedCommit: string
  diffDigest: string
  approvals: ApprovalEvidenceRecord[]
}

/**
 * CFG-04 & CFG-08: Verify PR/merge/approval evidence before trusted sync may apply a snapshot.
 */
export function verifyMergeAndApprovalEvidence(params: {
  trustedRepoId: string
  trustedBranch: string
  expectedBaseCommit: string
  expectedDigest: string
  requirements: ApprovalRequirement[]
  evidence: GitMergeEvidence
}): { ok: true } | { ok: false; reasons: string[] } {
  const reasons: string[] = []
  const { evidence } = params

  if (evidence.repoId !== params.trustedRepoId) {
    reasons.push('untrusted_config_source')
  }
  if (evidence.branch !== params.trustedBranch) {
    reasons.push('unprotected_branch')
  }
  if (!evidence.prRef) {
    reasons.push('direct_push_forbidden')
  }
  if (!evidence.authorId || evidence.authorId !== evidence.claimedAuthorId) {
    reasons.push('author_identity_mismatch')
  }
  if (evidence.baseCommit !== params.expectedBaseCommit) {
    reasons.push('base_commit_mismatch')
  }
  if (evidence.diffDigest !== params.expectedDigest) {
    reasons.push('diff_digest_changed_after_approval')
  }

  const validApprovals = evidence.approvals.filter((a) => {
    if (a.reviewerId === evidence.authorId) {
      reasons.push('self_approval_forbidden')
      return false
    }
    if (!a.reviewerActive || !a.reviewerStillAuthorized) {
      reasons.push('reviewer_permission_revoked')
      return false
    }
    if (a.approvedDigest !== params.expectedDigest || a.approvedBaseCommit !== params.expectedBaseCommit) {
      reasons.push('approval_bound_to_stale_diff')
      return false
    }
    return true
  })

  // Track distinct reviewers across consumer & provider requirements (same person cannot represent both sides!)
  const usedReviewersForCrossTenant = new Set<string>()
  for (const req of params.requirements) {
    const matching = validApprovals.filter((a) => {
      if (a.role !== req.role) return false
      if (req.tenantId && a.tenantId !== req.tenantId) return false
      if (
        (req.rule === 'cross_tenant_consumer_approval' || req.rule === 'cross_tenant_provider_approval') &&
        usedReviewersForCrossTenant.has(a.reviewerId)
      ) {
        return false
      }
      return true
    })

    if (matching.length < req.minCount) {
      reasons.push(`missing_approval:${req.rule}`)
    } else if (req.rule === 'cross_tenant_consumer_approval' || req.rule === 'cross_tenant_provider_approval') {
      usedReviewersForCrossTenant.add(matching[0].reviewerId)
    }
  }

  if (reasons.length > 0) {
    return { ok: false, reasons: [...new Set(reasons)] }
  }
  return { ok: true }
}

/**
 * CFG-05 & CFG-07: Evaluate whether an applied ServiceSubscription is currently executable.
 * Expiry takes effect immediately (no sync required). Active suspension or stale sync fails closed.
 */
export function evaluateEffectiveSubscription(params: {
  subscriptionStatus: 'active' | 'revoked' | 'expired'
  expiresAt: string
  appliedCommit: string | null
  syncState: ConfigSyncState
  lastCheckedAt: string | null
  freshnessTtlSeconds: number
  requireSyncFreshness?: boolean
  activeSuspensions: Array<{ targetKind: 'Runtime' | 'ServiceSubscription'; targetId: string; active: boolean }>
  subscriptionId: string
  providerRuntimeId: string
  consumerRuntimeId: string
  now?: Date
}): { usable: boolean; reasonCode: string } {
  const now = params.now ?? new Date()
  if (!params.appliedCommit) {
    return { usable: false, reasonCode: 'not_applied' }
  }
  if (params.subscriptionStatus !== 'active') {
    return { usable: false, reasonCode: `subscription_${params.subscriptionStatus}` }
  }
  const expMs = Date.parse(params.expiresAt)
  if (!Number.isFinite(expMs) || expMs <= now.getTime()) {
    return { usable: false, reasonCode: 'subscription_expired' }
  }
  // Emergency suspension always takes precedence over Git sync / rollback
  const suspended = params.activeSuspensions.some(
    (s) =>
      s.active &&
      ((s.targetKind === 'ServiceSubscription' && s.targetId === params.subscriptionId) ||
        (s.targetKind === 'Runtime' &&
          (s.targetId === params.providerRuntimeId || s.targetId === params.consumerRuntimeId)))
  )
  if (suspended) {
    return { usable: false, reasonCode: 'emergency_suspended' }
  }
  // Fail closed when authorization freshness cannot be confirmed
  if (params.requireSyncFreshness === false) {
    return { usable: true, reasonCode: 'allowed' }
  }
  if (params.syncState === 'Unknown') {
    return { usable: false, reasonCode: 'sync_state_unknown' }
  }
  if (!params.lastCheckedAt) {
    return { usable: false, reasonCode: 'sync_freshness_unknown' }
  }
  const ageSec = (now.getTime() - Date.parse(params.lastCheckedAt)) / 1000
  if (!Number.isFinite(ageSec) || ageSec > params.freshnessTtlSeconds) {
    return { usable: false, reasonCode: 'sync_freshness_expired' }
  }
  return { usable: true, reasonCode: 'allowed' }
}

/**
 * CFG-02: Validate readiness before switching a legacy Managed deployment to GitOps Config as Code.
 */
export function evaluateMigrationSwitchReadiness(params: {
  unattributedTeamCount: number
  unattributedRuntimeCount: number
  unattributedBindingCount: number
  expectedPreFreezeRevisionHash: string
  actualPreFreezeRevisionHash: string
  activePlatformAdminCount: number
  shadowDiffCount: number
  externalAuthzEnforcementProven: boolean
}): { ready: boolean; blockingReasons: string[] } {
  const blockingReasons: string[] = []
  const counts = [
    params.unattributedTeamCount, params.unattributedRuntimeCount,
    params.unattributedBindingCount, params.activePlatformAdminCount, params.shadowDiffCount
  ]
  if (counts.some((count) => !Number.isSafeInteger(count) || count < 0)) {
    blockingReasons.push('invalid_readiness_counts')
  }
  if (params.unattributedTeamCount > 0 || params.unattributedRuntimeCount > 0 || params.unattributedBindingCount > 0) {
    blockingReasons.push('unattributed_resources_exist')
  }
  if (!params.expectedPreFreezeRevisionHash?.trim() || !params.actualPreFreezeRevisionHash?.trim() ||
      params.expectedPreFreezeRevisionHash !== params.actualPreFreezeRevisionHash) {
    blockingReasons.push('pre_freeze_revision_drifted')
  }
  if (params.activePlatformAdminCount < 1) {
    blockingReasons.push('last_platform_admin_would_be_lost')
  }
  if (params.shadowDiffCount > 0) {
    blockingReasons.push('unexpected_shadow_diff')
  }
  if (!params.externalAuthzEnforcementProven) {
    blockingReasons.push('external_authz_enforcement_unproven')
  }
  return { ready: blockingReasons.length === 0, blockingReasons }
}
