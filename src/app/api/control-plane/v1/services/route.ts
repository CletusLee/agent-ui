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
        label: getAuthProviderKind() === 'postgres' ? 'PostgreSQL 本機認證' : '企業 SSO（可替換介面）',
        readOnly: true
      },
      authzSource: {
        kind: getAuthzProviderKind(),
        label: getAuthzProviderKind() === 'postgres' ? 'PostgreSQL RBAC' : '企業授權模組（可替換介面）',
        readOnly: true
      },
      auditStore: {
        kind: getAuditStoreKind(),
        label: getAuditStoreKind() === 'postgres' ? 'stdout + PostgreSQL 查詢表' : 'stdout 去敏結構化輸出（查詢未設定）'
      },
      core: [
        {
          id: 'postgres',
          label: 'PostgreSQL',
          description: '帳號雜湊、工作階段、團隊與連線參照',
          ...cpDb.getStatus()
        },
        {
          id: 'vault',
          label: 'HashiCorp Vault',
          description: '短效 DB 憑證 · 按需取得 AgentOS Token',
          ...vaultClient.getStatus()
        }
      ],
      optionalIntegrations: getOptionalIntegrationSummaries()
    })
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}
