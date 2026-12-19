import { hasDelegatedScope } from '@/lib/server/controlPlane/configAsCode'
import { loadActorAuthzContext } from '@/lib/server/controlPlane/configStore'
import { cpDb } from '@/lib/server/controlPlane/db'
import {
  cpError,
  cpJson,
  handleControlPlaneError,
  newRequestId,
  requireAuthenticated
} from '@/lib/server/controlPlane/http'
import { requireTenantScope } from '@/lib/server/controlPlane/tenants'
import type { RuntimeEnvironment } from '@/lib/server/controlPlane/types'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

type RouteContext = { params: Promise<{ tenantId: string; id: string }> }

/**
 * HYB-02 / HYB-06: Provider authorized admin views consumer authorization status for a publication.
 * Uses scoped team/environment delegation (not global managedTeamIds.length).
 * Strictly excludes Run, input, or consumer business content.
 */
export async function GET(request: Request, context: RouteContext) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId)
  if (!authResult.ok) return authResult.response

  try {
    const { tenantId: pathTenantId, id: publicationId } = await context.params
    const scope = await requireTenantScope(request, authResult.principal, requestId, {
      pathTenantId,
      required: true
    })
    if (!scope.ok) return scope.response
    const providerTenantId = scope.tenantId!

    const actorAuthz = await loadActorAuthzContext(authResult.principal.id)
    if (!actorAuthz) {
      return cpError(403, 'forbidden', requestId)
    }

    const url = new URL(request.url)
    const envRaw = url.searchParams.get('environment')?.trim().toUpperCase() || null
    const envFilter =
      envRaw && ['DEV', 'UAT', 'PROD'].includes(envRaw) ? (envRaw as RuntimeEnvironment) : null
    const statusFilter = url.searchParams.get('status')?.trim().toLowerCase() || null
    const q = url.searchParams.get('q')?.trim().toLowerCase() || null
    const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1)
    const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize') ?? 25) || 25))

    const pubRes = await cpDb.query<{
      id: string
      owner_team_id: string
      environment: RuntimeEnvironment
      allowed_tenant_ids: string[]
    }>(
      `SELECT id, owner_team_id, environment, allowed_tenant_ids
       FROM cp_shared_services
       WHERE provider_tenant_id = $1 AND id = $2
         ${envFilter ? 'AND environment = $3' : ''}`,
      envFilter ? [providerTenantId, publicationId, envFilter] : [providerTenantId, publicationId]
    )
    if (!pubRes.rows.length) {
      return cpError(404, 'publication_not_found', requestId)
    }

    // Team Admin may only view publications owned by their delegated team + environment
    const authorizedPubs = pubRes.rows.filter((p) =>
      hasDelegatedScope(actorAuthz, p.owner_team_id, p.environment)
    )
    if (authorizedPubs.length === 0) {
      return cpError(403, 'forbidden_out_of_scope', requestId)
    }

    const subsRes = await cpDb.query<{
      id: string
      consumer_tenant_id: string
      consumer_tenant_name: string
      environment: RuntimeEnvironment
      contract_version: string
      actions: string[]
      max_concurrent_runs: number
      timeout_seconds: number
      expires_at: Date | string
      status: string
      applied_commit: string
      revision: number
    }>(
      `SELECT s.id, s.consumer_tenant_id, t.name AS consumer_tenant_name,
              s.environment, s.contract_version, s.actions, s.max_concurrent_runs,
              s.timeout_seconds, s.expires_at, s.status, s.applied_commit, s.revision
       FROM cp_service_subscriptions s
       JOIN cp_tenants t ON t.id = s.consumer_tenant_id
       WHERE s.provider_tenant_id = $1 AND s.publication_id = $2
         ${envFilter ? 'AND s.environment = $3' : ''}
       ORDER BY s.environment, s.consumer_tenant_id`,
      envFilter ? [providerTenantId, publicationId, envFilter] : [providerTenantId, publicationId]
    )

    const allowedEnvs = new Set(authorizedPubs.map((p) => p.environment))
    const nowMs = Date.now()
    const mapped = subsRes.rows
      .filter((r) => allowedEnvs.has(r.environment))
      .map((r) => {
        const expStr = r.expires_at instanceof Date ? r.expires_at.toISOString() : String(r.expires_at)
        const effectiveStatus = r.status === 'active' && Date.parse(expStr) <= nowMs ? 'expired' : r.status
        return {
          bindingId: r.id,
          consumerTenantId: r.consumer_tenant_id,
          consumerTenantName: r.consumer_tenant_name,
          environment: r.environment,
          contractVersion: r.contract_version,
          actions: r.actions ?? ['invoke'],
          maxConcurrentRuns: r.max_concurrent_runs,
          timeoutSeconds: r.timeout_seconds,
          expiresAt: expStr,
          status: effectiveStatus,
          appliedCommit: r.applied_commit,
          revision: r.revision
        }
      })

    const filtered = mapped.filter((item) => {
      if (statusFilter && item.status !== statusFilter) return false
      if (q) {
        return (
          item.consumerTenantName.toLowerCase().includes(q) ||
          item.consumerTenantId.toLowerCase().includes(q) ||
          item.bindingId.toLowerCase().includes(q)
        )
      }
      return true
    })

    const totalItems = filtered.length
    const totalPages = Math.max(1, Math.ceil(totalItems / pageSize))
    const start = (page - 1) * pageSize
    const items = filtered.slice(start, start + pageSize)

    return cpJson({
      providerTenantId,
      publicationId,
      pagination: { page, pageSize, totalItems, totalPages },
      items
    })
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}
