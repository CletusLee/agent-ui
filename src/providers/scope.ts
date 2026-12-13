import type { CapabilityStatus } from '@/control/capabilities'
import type { Connection, Extension } from '@/control/connections'
import type {
  Coverage,
  ProviderCategory,
  ProviderEvidence,
  ProviderOperation,
  ProviderResult,
  ProviderScope,
  ProviderSourceMode,
  SourceKind,
  SourcePreferences
} from './types'

export const CATEGORY_TO_EXTENSION: Record<ProviderCategory, Extension> = {
  agentDefinitions: 'agents',
  teamDefinitions: 'teams',
  workflowDefinitions: 'workflows',
  revision: 'revision',
  skills: 'catalog',
  workItems: 'work-items',
  experiments: 'experiments'
}

export const EXTENSION_TO_CATEGORY: Record<Extension, ProviderCategory> = {
  agents: 'agentDefinitions',
  teams: 'teamDefinitions',
  workflows: 'workflowDefinitions',
  revision: 'revision',
  catalog: 'skills',
  'work-items': 'workItems',
  experiments: 'experiments'
}

export const CATEGORY_LABELS: Record<ProviderCategory, string> = {
  agentDefinitions: 'Agent definitions',
  teamDefinitions: 'Team definitions',
  workflowDefinitions: 'Workflow definitions',
  revision: 'Definition revision',
  skills: 'Skills catalog',
  workItems: 'Work items',
  experiments: 'Experiments (Langfuse A/B)'
}

export const ALLOWED_MODES_BY_CATEGORY: Record<
  ProviderCategory,
  readonly ProviderSourceMode[]
> = {
  agentDefinitions: ['native', 'manifest', 'legacy'],
  teamDefinitions: ['native', 'manifest', 'legacy'],
  workflowDefinitions: ['native', 'manifest', 'legacy'],
  revision: ['native', 'manifest', 'legacy'],
  skills: ['native', 'manifest', 'legacy'],
  workItems: ['native', 'provider', 'legacy'],
  experiments: ['native', 'provider', 'legacy']
}

export const OPERATION_LABELS: Record<ProviderOperation, string> = {
  health: 'Health',
  info: 'Deployment info',
  config: 'Configuration',
  agents: 'Agents directory',
  teams: 'Teams directory',
  workflows: 'Workflows directory',
  models: 'Models directory',
  agentDetail: 'Agent details',
  teamDetail: 'Team details',
  workflowDetail: 'Workflow definition',
  workflowReferences: 'Workflow reverse references',
  skillsCatalog: 'Skills catalog',
  revision: 'Definition revision',
  workItems: 'Work items',
  experiments: 'Experiments list',
  experimentDetail: 'Experiment run detail'
}

export function defaultSourcePreferences(
  extensions: readonly Extension[] = []
): SourcePreferences {
  const has = (ext: Extension) => extensions.includes(ext)
  return {
    agentDefinitions: has('agents') ? 'legacy' : 'native',
    teamDefinitions: has('teams') ? 'legacy' : 'native',
    workflowDefinitions: has('workflows') ? 'legacy' : 'native',
    revision: has('revision') ? 'legacy' : 'native',
    skills: has('catalog') ? 'legacy' : 'native',
    workItems: has('work-items') ? 'legacy' : 'native',
    experiments: has('experiments') ? 'legacy' : 'native'
  }
}

export function resolveSourcePreferences(
  extensions: readonly Extension[] = [],
  overrides?: Partial<SourcePreferences>
): SourcePreferences {
  const base = defaultSourcePreferences(extensions)
  if (!overrides) return base
  const result = { ...base }
  for (const category of Object.keys(base) as ProviderCategory[]) {
    const chosen = overrides[category]
    if (chosen && ALLOWED_MODES_BY_CATEGORY[category].includes(chosen)) {
      if (chosen === 'legacy' && !extensions.includes(CATEGORY_TO_EXTENSION[category])) {
        // Explicit opt-in is required for /factory/* routes; stay on native if extension toggle is off.
        result[category] = 'native'
      } else {
        result[category] = chosen
      }
    }
  }
  return result
}

export function computeScopeKey(
  input: Omit<ProviderScope, 'scopeKey' | 'authToken'>
): string {
  return JSON.stringify([
    input.connectionId,
    input.baseUrl,
    input.credentialVersion,
    input.dataVersion ?? '',
    input.deploymentId ?? '',
    input.projectId ?? '',
    input.user ?? '',
    input.dbId ?? ''
  ])
}

export function buildProviderScope(
  connection: Pick<
    Connection,
    'id' | 'baseUrl' | 'revision' | 'token' | 'anonymous' | 'extensions' | 'checks'
  >,
  extra: {
    dataVersion?: string
    deploymentId?: string
    projectId?: string
    user?: string
    dbId?: string
    componentType?: 'agent' | 'team' | 'workflow'
    componentId?: string
    resourceId?: string
  } = {}
): ProviderScope {
  const dataVersion = extra.dataVersion ?? connection.checks.info?.version
  const deploymentId = extra.deploymentId ?? connection.checks.info?.osId
  const base: Omit<ProviderScope, 'scopeKey' | 'authToken'> = {
    connectionId: connection.id,
    baseUrl: connection.baseUrl,
    credentialVersion: connection.revision,
    anonymous: connection.anonymous,
    extensions: connection.extensions ?? [],
    dataVersion,
    deploymentId,
    projectId: extra.projectId,
    user: extra.user,
    dbId: extra.dbId,
    componentType: extra.componentType,
    componentId: extra.componentId,
    resourceId: extra.resourceId
  }
  return {
    ...base,
    authToken: connection.token || undefined,
    scopeKey: computeScopeKey(base)
  }
}

export function sanitizeProviderReason(
  message: string,
  authToken?: string
): string {
  let clean = message.trim()
  if (authToken && authToken.length >= 4 && clean.includes(authToken)) {
    clean = clean.split(authToken).join('[redacted]')
  }
  clean = clean.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
  clean = clean.replace(/Basic\s+[A-Za-z0-9+/=]+/gi, 'Basic [redacted]')
  return clean.slice(0, 280)
}

export function makeProviderResult<T>(params: {
  status: CapabilityStatus
  data?: T
  sourceKind: SourceKind
  providerId: string
  providerLabel: string
  coverage?: Coverage
  reason: string
  reasonCode: string
  retryable?: boolean
  matchStatus?: ProviderResult<T>['matchStatus']
  evidence?: ProviderEvidence
  authToken?: string
}): ProviderResult<T> {
  return {
    status: params.status,
    ...(params.data !== undefined ? { data: params.data } : {}),
    sourceKind: params.sourceKind,
    providerId: params.providerId,
    providerLabel: params.providerLabel,
    coverage: params.coverage ?? (params.status === 'available' ? 'complete' : 'unknown'),
    checkedAt: Date.now(),
    reason: sanitizeProviderReason(params.reason, params.authToken),
    reasonCode: params.reasonCode,
    retryable:
      params.retryable ??
      (params.status === 'error' || params.status === 'unknown'),
    ...(params.matchStatus ? { matchStatus: params.matchStatus } : {}),
    ...(params.evidence ? { evidence: params.evidence } : {})
  }
}

export function classifyReadError(
  error: unknown,
  authToken?: string
): {
  status: CapabilityStatus
  reasonCode: string
  reason: string
  http?: number
  retryable: boolean
} {
  const message =
    error instanceof Error
      ? sanitizeProviderReason(error.message, authToken)
      : 'Request failed.'
  const httpMatch = message.match(/\b(401|403|404|405|500|501|502|503|504)\b/)
  const http = httpMatch ? Number(httpMatch[1]) : undefined

  if (http === 401) {
    return {
      status: 'restricted',
      reasonCode: 'unauthorized',
      reason: 'Authentication required or rejected (HTTP 401).',
      http,
      retryable: false
    }
  }
  if (http === 403) {
    return {
      status: 'restricted',
      reasonCode: 'restricted',
      reason: 'Access denied for this source (HTTP 403).',
      http,
      retryable: false
    }
  }
  if (http === 404) {
    return {
      status: 'unknown',
      reasonCode: 'not_found',
      reason: 'Resource or endpoint was not found (HTTP 404).',
      http,
      retryable: true
    }
  }
  if (http === 501) {
    return {
      status: 'unsupported',
      reasonCode: 'unsupported',
      reason: 'This operation is not supported by the target source.',
      http,
      retryable: false
    }
  }
  if (/not configured|unavailable|503/i.test(message)) {
    return {
      status: http === 503 && /not configured/i.test(message) ? 'notConfigured' : 'error',
      reasonCode:
        http === 503 && /not configured/i.test(message)
          ? 'not_configured'
          : 'service_unavailable',
      reason: message,
      http,
      retryable: true
    }
  }
  if (/timed out|timeout/i.test(message)) {
    return {
      status: 'error',
      reasonCode: 'timeout',
      reason: message,
      http,
      retryable: true
    }
  }
  if (/invalid|unexpected|json/i.test(message)) {
    return {
      status: 'error',
      reasonCode: 'invalid_format',
      reason: message,
      http,
      retryable: true
    }
  }
  return {
    status: 'error',
    reasonCode: 'read_failed',
    reason: message || 'Unable to read from source.',
    http,
    retryable: true
  }
}
