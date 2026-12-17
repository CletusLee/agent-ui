import { emitAuditEvent } from '@/lib/server/controlPlane/audit'
import { loadRuntimeOptions } from '@/lib/server/controlPlane/config'
import {
  cpError,
  cpJson,
  handleControlPlaneError,
  newRequestId,
  requireAuthenticated
} from '@/lib/server/controlPlane/http'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(request: Request) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId)
  if (!authResult.ok) return authResult.response

  try {
    const { principal, authz } = authResult
    const decision = await authz.authorize(principal, 'runtimes.manage', { type: 'runtime' })
    if (!decision.allow) {
      await emitAuditEvent({
        actorId: principal.id,
        actorName: principal.displayName,
        action: 'runtime_options.read',
        resourceType: 'runtime',
        result: 'deny',
        requestId
      })
      return cpError(403, 'forbidden', requestId)
    }

    const opts = loadRuntimeOptions()
    // MGD-06a: Expose only approved IDs, labels, and allowed scopes. Never expose raw URLs or Vault paths.
    return cpJson({
      endpoints: opts.endpoints.map((e) => ({
        id: e.id,
        label: e.label,
        allowedEnvironments: e.allowedEnvironments ?? ['DEV', 'UAT', 'PROD'],
        allowedTeams: e.allowedTeams ?? null
      })),
      credentials: opts.credentials.map((c) => ({
        id: c.id,
        label: c.label,
        allowedEnvironments: c.allowedEnvironments ?? ['DEV', 'UAT', 'PROD'],
        allowedTeams: c.allowedTeams ?? null
      }))
    })
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}
