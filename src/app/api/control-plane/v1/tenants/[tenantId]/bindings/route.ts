import { getGitOpsSourceConfig } from '@/lib/server/controlPlane/config'
import { evaluateEffectiveSubscription } from '@/lib/server/controlPlane/configAsCode'
import { getSyncState } from '@/lib/server/controlPlane/configStore'
import { cpDb } from '@/lib/server/controlPlane/db'
import {
  cpJson,
  handleControlPlaneError,
  newRequestId,
  requireAuthenticated
} from '@/lib/server/controlPlane/http'
import { requireTenantScope } from '@/lib/server/controlPlane/tenants'
import type { RuntimeEnvironment } from '@/lib/server/controlPlane/types'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

type RouteContext = { params: Promise<{ tenantId: string }> }

/**
 * HYB-02: Read-only applied subscriptions for the consumer tenant.
 * Direct POST/PATCH bindings are intentionally NOT mounted (must go through Config as Code).
 */
export async function GET(request: Request, context: RouteContext) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId)
  if (!authResult.ok) return authResult.response

  try {
    const { tenantId: pathTenantId } = await context.params
    const scope = await requireTenantScope(request, authResult.principal, requestId, {
      pathTenantId,
      required: true
    })
    if (!scope.ok) return scope.response
    const tenantId = scope.tenantId!

    const url = new URL(request.url)
    const envRaw = url.searchParams.get('environment')?.trim().toUpperCase() || null
    const envFilter =
      envRaw && ['DEV', 'UAT', 'PROD'].includes(envRaw) ? (envRaw as RuntimeEnvironment) : null

    const [subsRes, suspRes, syncState] = await Promise.all([
      cpDb.query<{
        id: string
        environment: RuntimeEnvironment
        provider_tenant_id: string
        provider_tenant_name: string
        publication_id: string
        contract_version: string
        consumer_runtime_id: string
        provider_runtime_id: string
        workflow_id: string
        step_id: string
        actions: string[]
        max_concurrent_runs: number
        timeout_seconds: number
        expires_at: Date | string
        status: 'active' | 'revoked' | 'expired'
        applied_commit: string
        revision: number
      }>(
        `SELECT s.*, t.name AS provider_tenant_name, p.runtime_id AS provider_runtime_id
         FROM cp_service_subscriptions s
         JOIN cp_tenants t ON t.id = s.provider_tenant_id
         JOIN cp_shared_services p
           ON p.provider_tenant_id = s.provider_tenant_id
          AND p.environment = s.environment
          AND p.id = s.publication_id
         WHERE s.consumer_tenant_id = $1
         ORDER BY s.environment, s.workflow_id, s.step_id`,
        [tenantId]
      ),
      cpDb.query<{ target_kind: 'Runtime' | 'ServiceSubscription'; target_id: string; active: boolean }>(
        `SELECT target_kind, target_id, active FROM cp_config_suspensions WHERE active = TRUE`
      ),
      getSyncState('global')
    ])

    const gitOps = getGitOpsSourceConfig()
    const activeSuspensions = suspRes.rows.map((r) => ({
      targetKind: r.target_kind,
      targetId: r.target_id,
      active: r.active
    }))

    const items = subsRes.rows
      .filter((r) => !envFilter || r.environment === envFilter)
      .map((r) => {
        const expStr = r.expires_at instanceof Date ? r.expires_at.toISOString() : String(r.expires_at)
        const effective = evaluateEffectiveSubscription({
          subscriptionStatus: r.status,
          expiresAt: expStr,
          appliedCommit: r.applied_commit,
          syncState: syncState.syncState,
          lastCheckedAt: syncState.lastCheckedAt,
          freshnessTtlSeconds: gitOps.freshnessTtlSeconds,
          activeSuspensions,
          subscriptionId: r.id,
          providerRuntimeId: r.provider_runtime_id,
          consumerRuntimeId: r.consumer_runtime_id
        })
        return {
          bindingId: r.id,
          consumerTenantId: tenantId,
          environment: r.environment,
          providerTenantId: r.provider_tenant_id,
          providerTenantName: r.provider_tenant_name,
          publicationId: r.publication_id,
          contractVersion: r.contract_version,
          consumerRuntimeId: r.consumer_runtime_id,
          workflowId: r.workflow_id,
          stepId: r.step_id,
          actions: r.actions ?? ['invoke'],
          maxConcurrentRuns: r.max_concurrent_runs,
          timeoutSeconds: r.timeout_seconds,
          expiresAt: expStr,
          appliedCommit: r.applied_commit,
          revision: r.revision,
          effectiveStatus: effective.usable ? 'active' : effective.reasonCode,
          usable: effective.usable
        }
      })

    return cpJson({ tenantId, items })
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}
