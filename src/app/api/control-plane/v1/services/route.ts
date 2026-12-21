import { emitAuditEvent } from '@/lib/server/controlPlane/audit'
import {
  getAuditStoreKind,
  getAuthProviderKind,
  getAuthzProviderKind,
  getControlPlaneMode,
  getOptionalIntegrationSummaries
} from '@/lib/server/controlPlane/config'
import { cpDb } from '@/lib/server/controlPlane/db'
import {
  cpError,
  cpJson,
  handleControlPlaneError,
  newRequestId,
  requireAuthenticated
} from '@/lib/server/controlPlane/http'
import { vaultClient } from '@/lib/server/controlPlane/vault'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(request: Request) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId)
  if (!authResult.ok) return authResult.response

  try {
    const { principal, authz } = authResult
    const decision = await authz.authorize(principal, 'services.read', { type: 'service' })
    if (!decision.allow) {
      await emitAuditEvent({
        actorId: principal.id,
        actorName: principal.displayName,
        action: 'services.read',
        resourceType: 'service',
        result: 'deny',
        requestId
      })
      return cpError(403, 'forbidden', requestId)
    }

    // MGD-03b: Read-only known status only; NEVER probe optional services or expose Vault paths.
    return cpJson({
      mode: getControlPlaneMode(),
      authSource: {
        kind: getAuthProviderKind(),
        label: getAuthProviderKind() === 'postgres' ? 'Local PostgreSQL authentication' : 'Enterprise SSO (pluggable)',
        readOnly: true
      },
      authzSource: {
        kind: getAuthzProviderKind(),
        label: getAuthzProviderKind() === 'postgres' ? 'PostgreSQL RBAC' : 'Enterprise authorization (pluggable)',
        readOnly: true
      },
      auditStore: {
        kind: getAuditStoreKind(),
        label: getAuditStoreKind() === 'postgres' ? 'stdout + PostgreSQL audit table' : 'Redacted structured logs on stdout (queries disabled)'
      },
      core: [
        {
          id: 'postgres',
          label: 'PostgreSQL',
          description: 'Password hashes, sessions, teams and connection references',
          ...cpDb.getStatus()
        },
        {
          id: 'vault',
          label: 'HashiCorp Vault',
          description: 'Short-lived DB credentials · AgentOS tokens on demand',
          ...vaultClient.getStatus()
        }
      ],
      optionalIntegrations: getOptionalIntegrationSummaries()
    })
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}
