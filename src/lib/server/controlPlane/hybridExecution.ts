import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { getConfigManagementMode, getGitOpsSourceConfig } from './config'
import { evaluateEffectiveSubscription } from './configAsCode'
import { getSyncState } from './configStore'
import { cpDb } from './db'
import type { RuntimeEnvironment } from './types'

export type DelegationClaims = {
  iss: string
  aud: string
  consumerTenantId: string
  providerTenantId: string
  publicationId: string
  environment: RuntimeEnvironment
  subject: string
  consumerRuntimeId: string
  capability: string
  action: 'invoke'
  exp: number
  iat: number
  jti: string
}

function getDelegationSecret(override?: string): string {
  return (
    override ||
    process.env.CONTROL_PLANE_DELEGATION_SECRET?.trim() ||
    process.env.CONTROL_PLANE_ENTERPRISE_SHARED_SECRET?.trim() ||
    'local-dev-delegation-key-do-not-use-in-prod'
  )
}

/**
 * HYB-03: Mint a short-lived, audience- and scope-bound HMAC-SHA256 delegation token.
 * Binds consumerTenantId, providerTenantId, publicationId, environment, subject, capability, action, and expiry.
 */
export function mintDelegationToken(
  claims: Omit<DelegationClaims, 'iat' | 'exp' | 'jti' | 'iss' | 'aud'>,
  options: { ttlSeconds?: number; secret?: string; nowMs?: number } = {}
): string {
  const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000)
  const ttl = Math.max(5, Math.min(300, options.ttlSeconds ?? 60))
  const fullClaims: DelegationClaims = {
    ...claims,
    iss: 'agent-control-plane',
    aud: `provider:${claims.providerTenantId}:${claims.environment}:${claims.publicationId}`,
    iat: nowSec,
    exp: nowSec + ttl,
    jti: randomUUID()
  }
  const payload = Buffer.from(JSON.stringify(fullClaims), 'utf8').toString('base64url')
  const sig = createHmac('sha256', getDelegationSecret(options.secret))
    .update(payload)
    .digest('base64url')
  return `${payload}.${sig}`
}

/**
 * HYB-03: Verify delegation token signature, issuer, audience, environment, expiry, and action.
 * Rejects tampered tokens, wrong audience, expired tokens, cross-environment reuse, or unauthorized actions.
 */
export function verifyDelegationToken(
  token: string,
  expected: {
    providerTenantId: string
    publicationId: string
    environment: RuntimeEnvironment
    action?: 'invoke'
    nowMs?: number
    secret?: string
  }
): { ok: true; claims: DelegationClaims } | { ok: false; code: string } {
  const parts = token.split('.')
  if (parts.length !== 2) return { ok: false, code: 'invalid_token_format' }
  const [payload, sig] = parts
  const expectedSig = createHmac('sha256', getDelegationSecret(expected.secret))
    .update(payload)
    .digest('base64url')

  const a = Buffer.from(sig, 'utf8')
  const b = Buffer.from(expectedSig, 'utf8')
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, code: 'invalid_signature' }
  }

  let claims: DelegationClaims
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as DelegationClaims
  } catch {
    return { ok: false, code: 'invalid_payload' }
  }

  if (claims.iss !== 'agent-control-plane') {
    return { ok: false, code: 'invalid_issuer' }
  }
  const expectedAud = `provider:${expected.providerTenantId}:${expected.environment}:${expected.publicationId}`
  if (claims.aud !== expectedAud) {
    return { ok: false, code: 'audience_mismatch' }
  }
  if (claims.environment !== expected.environment) {
    return { ok: false, code: 'cross_environment_forbidden' }
  }
  if (claims.providerTenantId !== expected.providerTenantId || claims.publicationId !== expected.publicationId) {
    return { ok: false, code: 'target_mismatch' }
  }
  if (expected.action && claims.action !== expected.action) {
    return { ok: false, code: 'action_not_allowed' }
  }
  const nowSec = Math.floor((expected.nowMs ?? Date.now()) / 1000)
  if (!Number.isFinite(claims.exp) || claims.exp <= nowSec) {
    return { ok: false, code: 'token_expired' }
  }
  return { ok: true, claims }
}

/**
 * HYB-03: Select the consumer tenant's data partition on the provider side.
 * Missing partition MUST fail closed — NEVER fall back to provider's default database/partition!
 */
export function selectConsumerDataPartition(
  verifiedConsumerTenantId: string,
  environment: RuntimeEnvironment,
  availablePartitions: Record<string, { dbSchema: string; vectorIndex: string; toolCredentialRef: string }>
):
  | { ok: true; partition: { dbSchema: string; vectorIndex: string; toolCredentialRef: string } }
  | { ok: false; code: 'missing_consumer_partition' } {
  const key = `${verifiedConsumerTenantId}:${environment}`
  const partition = availablePartitions[key]
  if (!partition || !partition.dbSchema || !partition.vectorIndex) {
    return { ok: false, code: 'missing_consumer_partition' }
  }
  return { ok: true, partition }
}

export type PreflightStepResult = {
  stepId: string
  mode: 'local' | 'remote'
  version: string | null
  status: 'ready' | 'blocked'
  reasonCode: string
  ownerTeamId: string | null
  providerTenantId: string | null
  publicationId: string | null
}

/**
 * HYB-03: Workflow preflight check before starting a parent Run.
 * Verifies all required remote steps have an applied, non-expired, non-suspended subscription
 * matching environment & contractVersion and within tenant quota. Never starts a Run or issues tickets.
 */
export async function runWorkflowPreflight(params: {
  consumerTenantId: string
  consumerRuntimeId: string
  environment: RuntimeEnvironment
  workflowId: string
  version?: string | null
  requiredSteps?: Array<{ stepId: string; mode: 'local' | 'remote'; requiredPublicationId?: string; requiredContractVersion?: string }>
}): Promise<{ canStart: boolean; steps: PreflightStepResult[] }> {
  const gitOps = getGitOpsSourceConfig()
  const syncState = await getSyncState('global')

  // Load consumer's applied subscriptions for this runtime + workflow + env
  const [subsRes, suspRes, activeRunsRes] = await Promise.all([
    cpDb.query<{
      id: string
      provider_tenant_id: string
      publication_id: string
      contract_version: string
      step_id: string
      max_concurrent_runs: number
      expires_at: Date | string
      status: 'active' | 'revoked' | 'expired'
      applied_commit: string | null
      provider_runtime_id: string
      provider_owner_team_id: string
      pub_contract_version: string
      pub_status: string
    }>(
      `SELECT s.id, s.provider_tenant_id, s.publication_id, s.contract_version, s.step_id,
              s.max_concurrent_runs, s.expires_at, s.status, s.applied_commit,
              p.runtime_id AS provider_runtime_id, p.owner_team_id AS provider_owner_team_id,
              p.contract_version AS pub_contract_version, p.status AS pub_status
       FROM cp_service_subscriptions s
       JOIN cp_shared_services p
         ON p.provider_tenant_id = s.provider_tenant_id
        AND p.environment = s.environment
        AND p.id = s.publication_id
       WHERE s.consumer_tenant_id = $1
         AND s.environment = $2
         AND s.consumer_runtime_id = $3
         AND s.workflow_id = $4`,
      [params.consumerTenantId, params.environment, params.consumerRuntimeId, params.workflowId]
    ),
    cpDb.query<{ target_kind: 'Runtime' | 'ServiceSubscription'; target_id: string; active: boolean }>(
      `SELECT target_kind, target_id, active
       FROM cp_config_suspensions
       WHERE active = TRUE AND environment = $1`,
      [params.environment]
    ),
    cpDb.query<{ step_id: string; cnt: string }>(
      `SELECT step_id, COUNT(*)::text AS cnt
       FROM cp_workflow_run_dependencies
       WHERE consumer_tenant_id = $1
         AND environment = $2
         AND parent_runtime_id = $3
         AND status IN ('pending', 'running')
       GROUP BY step_id`,
      [params.consumerTenantId, params.environment, params.consumerRuntimeId]
    )
  ])

  const activeSuspensions = suspRes.rows.map((r) => ({
    targetKind: r.target_kind,
    targetId: r.target_id,
    active: r.active
  }))
  const runningByStep = new Map(activeRunsRes.rows.map((r) => [r.step_id, Number(r.cnt)]))
  const subsByStep = new Map(subsRes.rows.map((r) => [r.step_id, r]))

  const stepsToCheck =
    params.requiredSteps && params.requiredSteps.length > 0
      ? params.requiredSteps
      : subsRes.rows.map((s) => ({
          stepId: s.step_id,
          mode: 'remote' as const,
          requiredPublicationId: s.publication_id,
          requiredContractVersion: s.contract_version
        }))

  const results: PreflightStepResult[] = []

  for (const step of stepsToCheck) {
    if (step.mode === 'local') {
      const rtSuspended = activeSuspensions.some(
        (s) => s.targetKind === 'Runtime' && s.targetId === params.consumerRuntimeId
      )
      results.push({
        stepId: step.stepId,
        mode: 'local',
        version: params.version ?? null,
        status: rtSuspended ? 'blocked' : 'ready',
        reasonCode: rtSuspended ? 'runtime_suspended' : 'local_ready',
        ownerTeamId: null,
        providerTenantId: null,
        publicationId: null
      })
      continue
    }

    const sub = subsByStep.get(step.stepId)
    if (!sub) {
      results.push({
        stepId: step.stepId,
        mode: 'remote',
        version: step.requiredContractVersion ?? null,
        status: 'blocked',
        reasonCode: 'subscription_not_authorized',
        ownerTeamId: null,
        providerTenantId: null,
        publicationId: step.requiredPublicationId ?? null
      })
      continue
    }

    if (step.requiredPublicationId && sub.publication_id !== step.requiredPublicationId) {
      results.push({
        stepId: step.stepId,
        mode: 'remote',
        version: sub.contract_version,
        status: 'blocked',
        reasonCode: 'publication_mismatch',
        ownerTeamId: sub.provider_owner_team_id,
        providerTenantId: sub.provider_tenant_id,
        publicationId: sub.publication_id
      })
      continue
    }

    if (step.requiredContractVersion && sub.contract_version !== step.requiredContractVersion) {
      results.push({
        stepId: step.stepId,
        mode: 'remote',
        version: sub.contract_version,
        status: 'blocked',
        reasonCode: 'contract_version_mismatch',
        ownerTeamId: sub.provider_owner_team_id,
        providerTenantId: sub.provider_tenant_id,
        publicationId: sub.publication_id
      })
      continue
    }

    if (sub.pub_status !== 'active') {
      results.push({
        stepId: step.stepId,
        mode: 'remote',
        version: sub.contract_version,
        status: 'blocked',
        reasonCode: 'publication_disabled',
        ownerTeamId: sub.provider_owner_team_id,
        providerTenantId: sub.provider_tenant_id,
        publicationId: sub.publication_id
      })
      continue
    }

    const effective = evaluateEffectiveSubscription({
      subscriptionStatus: sub.status,
      expiresAt: sub.expires_at instanceof Date ? sub.expires_at.toISOString() : String(sub.expires_at),
      appliedCommit: sub.applied_commit,
      syncState: syncState.syncState,
      lastCheckedAt: syncState.lastCheckedAt,
      freshnessTtlSeconds: gitOps.freshnessTtlSeconds,
      requireSyncFreshness: getConfigManagementMode() !== 'versioned',
      activeSuspensions,
      subscriptionId: sub.id,
      providerRuntimeId: sub.provider_runtime_id,
      consumerRuntimeId: params.consumerRuntimeId
    })

    if (!effective.usable) {
      results.push({
        stepId: step.stepId,
        mode: 'remote',
        version: sub.contract_version,
        status: 'blocked',
        reasonCode: effective.reasonCode,
        ownerTeamId: sub.provider_owner_team_id,
        providerTenantId: sub.provider_tenant_id,
        publicationId: sub.publication_id
      })
      continue
    }

    const currentRunning = runningByStep.get(step.stepId) ?? 0
    if (currentRunning >= sub.max_concurrent_runs) {
      results.push({
        stepId: step.stepId,
        mode: 'remote',
        version: sub.contract_version,
        status: 'blocked',
        reasonCode: 'tenant_quota_exceeded',
        ownerTeamId: sub.provider_owner_team_id,
        providerTenantId: sub.provider_tenant_id,
        publicationId: sub.publication_id
      })
      continue
    }

    results.push({
      stepId: step.stepId,
      mode: 'remote',
      version: sub.contract_version,
      status: 'ready',
      reasonCode: 'allowed',
      ownerTeamId: sub.provider_owner_team_id,
      providerTenantId: sub.provider_tenant_id,
      publicationId: sub.publication_id
    })
  }

  // Neither request-provided steps nor subscriptions prove the workflow's full
  // definition. Keep per-step diagnostics, but never assert full readiness until
  // the steps are loaded from a trusted workflow definition.
  results.push({
    stepId: params.workflowId,
    mode: 'local',
    version: params.version ?? null,
    status: 'blocked',
    reasonCode: 'workflow_definition_unverified',
    ownerTeamId: null,
    providerTenantId: null,
    publicationId: null
  })
  return { canStart: false, steps: results }
}

/**
 * HYB-03 / HYB-04: Atomic operationId deduplication & quota check before invoking a remote step.
 * - Same operationId + same inputDigest => returns existing dependency record (no duplicate PR/run!).
 * - Same operationId + different inputDigest => returns 409 operation_id_conflict.
 * - Quota exceeded for consumer tenant => returns 429 tenant_quota_exceeded (other tenants unaffected!).
 */
export async function recordOrDedupWorkflowDependency(params: {
  correlationId: string
  consumerTenantId: string
  environment: RuntimeEnvironment
  parentRuntimeId: string
  parentRunId: string
  workflowId: string
  stepId: string
  bindingId: string
  providerTenantId: string
  publicationId: string
  contractVersion: string
  operationId: string
  inputPayload: unknown
  maxConcurrentRuns: number
}): Promise<
  | { ok: true; id: string; deduplicated: boolean; status: string; childRunId: string | null }
  | { ok: false; status: 409 | 429; code: string }
> {
  const inputDigest = createHash('sha256')
    .update(JSON.stringify(params.inputPayload ?? null))
    .digest('hex')

  return cpDb.withTransaction(async (client) => {
    // Serialize both the idempotency key and the quota bucket across processes.
    // All callers acquire these locks in the same order until the transaction ends.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      JSON.stringify(['dependency-operation', params.consumerTenantId, params.environment, params.parentRuntimeId, params.stepId, params.operationId])
    ])
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      JSON.stringify(['dependency-quota', params.consumerTenantId, params.environment, params.bindingId])
    ])

    // Check existing operationId first
    const existingRes = await client.query<{
      id: string
      input_digest: string
      status: string
      child_run_id: string | null
    }>(
      `SELECT id, input_digest, status, child_run_id
       FROM cp_workflow_run_dependencies
       WHERE consumer_tenant_id = $1
         AND environment = $2
         AND parent_runtime_id = $3
         AND step_id = $4
         AND operation_id = $5`,
      [params.consumerTenantId, params.environment, params.parentRuntimeId, params.stepId, params.operationId]
    )
    if (existingRes.rows[0]) {
      const row = existingRes.rows[0]
      if (row.input_digest !== inputDigest) {
        return { ok: false, status: 409, code: 'operation_id_conflict' }
      }
      return {
        ok: true,
        id: row.id,
        deduplicated: true,
        status: row.status,
        childRunId: row.child_run_id
      }
    }

    // Enforce per-tenant concurrency quota
    const quotaRes = await client.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM cp_workflow_run_dependencies
       WHERE consumer_tenant_id = $1
         AND environment = $2
         AND binding_id = $3
         AND status IN ('pending', 'running')`,
      [params.consumerTenantId, params.environment, params.bindingId]
    )
    if (Number(quotaRes.rows[0]?.cnt ?? 0) >= params.maxConcurrentRuns) {
      return { ok: false, status: 429, code: 'tenant_quota_exceeded' }
    }

    const id = randomUUID()
    await client.query(
      `INSERT INTO cp_workflow_run_dependencies
        (id, correlation_id, consumer_tenant_id, environment, parent_runtime_id, parent_run_id,
         workflow_id, step_id, binding_id, provider_tenant_id, publication_id, contract_version,
         operation_id, input_digest, status, attempt)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'running',1)`,
      [
        id,
        params.correlationId,
        params.consumerTenantId,
        params.environment,
        params.parentRuntimeId,
        params.parentRunId,
        params.workflowId,
        params.stepId,
        params.bindingId,
        params.providerTenantId,
        params.publicationId,
        params.contractVersion,
        params.operationId,
        inputDigest
      ]
    )
    return { ok: true, id, deduplicated: false, status: 'running', childRunId: null }
  })
}
