import { createHash } from 'node:crypto'
import { controlRequest, validGatewayMessage } from '@/lib/server/controlPlane/gateway'
import { getTenantRbacMode, isMultiTenantEnabled } from '@/lib/server/controlPlane/config'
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

type RouteContext = { params: Promise<{ tenantId: string; publicationId: string }> }
const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9_-][a-zA-Z0-9_.:-]{0,159}$/.test(value)

async function submit(dir: string, payload: Record<string, string>, requestId: string) {
  const response = await controlRequest(dir, 'invoke', payload)
  if ([400, 403, 404, 409, 429].includes(response.status)) {
    return cpError(response.status, 'invoke_rejected', requestId)
  }
  if (response.status !== 202) return cpError(503, 'invoke_unavailable', requestId)
  const { runId, correlationId, status } = JSON.parse(response.body)
  if (![runId, correlationId, status].every(id))
    return cpError(503, 'invoke_unavailable', requestId)
  return cpJson({ runId, correlationId, status }, 202)
}

export async function POST(request: Request, context: RouteContext) {
  const requestId = newRequestId()
  const auth = await requireAuthenticated(request, requestId, { requireCsrf: true })
  if (!auth.ok) return auth.response
  try {
    const { tenantId, publicationId } = await context.params
    const scope = await requireTenantScope(request, auth.principal, requestId, {
      pathTenantId: tenantId,
      required: true
    })
    if (!scope.ok) return scope.response
    const dir = process.env.GW_CERT_DIR
    const runtimeId = process.env.GW_CONSUMER_RUNTIME_ID
    if (!dir || !runtimeId || !isMultiTenantEnabled() || getTenantRbacMode() === 'legacy_only') {
      return cpError(503, 'invoke_disabled', requestId)
    }
    const key = request.headers.get('idempotency-key')
    const body = await request.json().catch(() => null)
    const { providerTenantId, contractVersion, environment, input } = body ?? {}
    if (
      !id(key) ||
      !id(tenantId) ||
      !id(publicationId) ||
      !id(providerTenantId) ||
      !id(contractVersion) ||
      !['DEV', 'UAT', 'PROD'].includes(environment) ||
      Object.keys(body).some(
        (k) => !['providerTenantId', 'contractVersion', 'environment', 'input'].includes(k)
      ) ||
      !validGatewayMessage(input?.message) ||
      Object.keys(input).length !== 1 ||
      new URL(request.url).search
    ) {
      return cpError(400, 'invalid_invoke', requestId)
    }
    // HYB rows are step-only. Never reinterpret a legacy step as a tenant grant.
    // The GW Control Plane checks the applied tenant subscription at dispatch.
    const result = await cpDb.query<{
      id: string
      team_id: string
      environment: RuntimeEnvironment
    }>(
      `SELECT r.id,r.team_id,r.environment FROM cp_runtimes r
       JOIN cp_tenants t ON t.id = r.tenant_id AND t.status = 'active'
       WHERE r.id = $1 AND r.tenant_id = $2 AND r.environment = $3 AND r.enabled
         AND NOT EXISTS (
           SELECT 1 FROM cp_service_subscriptions s WHERE s.consumer_tenant_id = $2
             AND s.environment = $3 AND s.provider_tenant_id = $4 AND s.publication_id = $5
             AND s.contract_version = $6 AND s.status = 'active' AND s.expires_at > NOW())
         AND NOT EXISTS (
           SELECT 1 FROM cp_config_suspensions x WHERE x.active AND x.environment = $3
             AND ((x.target_kind = 'Runtime' AND x.target_id = r.id::text)
               OR (x.tenant_id = $2 AND x.publication_id = $5)))`,
      [runtimeId, tenantId, environment, providerTenantId, publicationId, contractVersion]
    )
    const rt = result.rows[0]
    if (!rt) return cpError(403, 'invoke_denied', requestId)
    const perms = await auth.authz.getRuntimePermissions(auth.principal, {
      id: rt.id,
      teamId: rt.team_id,
      environment: rt.environment
    })
    if (perms.conflict || !perms.allowedActions.includes('runtime.run')) {
      return cpError(403, 'invoke_denied', requestId)
    }
    const subject = auth.principal.id
    const operationId = createHash('sha256')
      .update(JSON.stringify([tenantId, subject, key]))
      .digest('hex')
    return await submit(
      dir,
      {
        tenantId,
        subject,
        publicationId,
        operationId,
        message: input.message,
        consumerRuntimeId: rt.id,
        providerTenantId,
        contractVersion,
        environment: environment.toLowerCase()
      },
      requestId
    ).catch(() => cpError(503, 'invoke_unavailable', requestId))
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}
