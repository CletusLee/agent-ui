import { emitAuditEvent } from '@/lib/server/controlPlane/audit'
import { cpDb } from '@/lib/server/controlPlane/db'
import {
  cpError,
  cpJson,
  handleControlPlaneError,
  newRequestId,
  requireAuthenticated
} from '@/lib/server/controlPlane/http'
import { guardLegacyConfigWrite } from '@/lib/server/controlPlane/tenants'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

type RouteContext = { params: Promise<{ id: string }> }

export async function PATCH(request: Request, context: RouteContext) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId, { requireCsrf: true })
  if (!authResult.ok) return authResult.response

  try {
    const { principal, authz } = authResult
    const { id } = await context.params
    const decision = await authz.authorize(principal, 'teams.write', { type: 'team', id, teamId: id })
    if (!decision.allow) {
      return cpError(403, 'forbidden', requestId)
    }

    const gitOpsErr = guardLegacyConfigWrite(requestId, '/api/control-plane/v1/platform/config/plans')
    if (gitOpsErr) return gitOpsErr

    const body = (await request.json().catch(() => null)) as {
      name?: unknown
      description?: unknown
      expectedRevision?: unknown
    } | null

    const existing = (
      await cpDb.query<{ id: string; name: string; slug: string; description: string; revision: number }>(
        `SELECT id, name, slug, description, revision FROM cp_teams WHERE id = $1`,
        [id]
      )
    ).rows[0]
    if (!existing) return cpError(404, 'team_not_found', requestId)

    if (typeof body?.expectedRevision === 'number' && body.expectedRevision !== existing.revision) {
      return cpError(409, 'revision_conflict', requestId, { currentRevision: existing.revision })
    }

    const nextName = typeof body?.name === 'string' && body.name.trim() ? body.name.trim() : existing.name
    const nextDescription =
      typeof body?.description === 'string' ? body.description.trim() : existing.description

    const upd = await cpDb.query<{ revision: number }>(
      `UPDATE cp_teams SET name = $1, description = $2, revision = revision + 1, updated_at = NOW()
       WHERE id = $3 AND revision = $4 RETURNING revision`,
      [nextName, nextDescription, id, existing.revision]
    )
    if (!upd.rows[0]) return cpError(409, 'revision_conflict', requestId)

    await emitAuditEvent({
      actorId: principal.id,
      actorName: principal.displayName,
      teamId: id,
      action: 'teams.update',
      resourceType: 'team',
      resourceId: id,
      result: 'allow',
      requestId
    })

    return cpJson({
      id,
      name: nextName,
      slug: existing.slug,
      description: nextDescription,
      revision: upd.rows[0].revision
    })
  } catch (err) {
    if (err && typeof err === 'object' && (err as { code?: string }).code === '23505') {
      return cpError(409, 'team_exists', requestId)
    }
    return handleControlPlaneError(err, requestId)
  }
}
