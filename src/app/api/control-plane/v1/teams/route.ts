import { randomUUID } from 'node:crypto'
import { emitAuditEvent } from '@/lib/server/controlPlane/audit'
import { cpDb } from '@/lib/server/controlPlane/db'
import {
  cpError,
  cpJson,
  handleControlPlaneError,
  newRequestId,
  requireAuthenticated
} from '@/lib/server/controlPlane/http'
import { guardLegacyConfigWrite, requireTenantScope } from '@/lib/server/controlPlane/tenants'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(request: Request) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId)
  if (!authResult.ok) return authResult.response

  try {
    const { principal, authz } = authResult
    const tenantScope = await requireTenantScope(request, principal, requestId)
    if (!tenantScope.ok) return tenantScope.response
    const summary = await authz.getUserSummary(principal)
    const rows = tenantScope.tenantId
      ? (
          await cpDb.query<{
            id: string
            name: string
            slug: string
            description: string
            revision: number
          }>(
            summary.isPlatformAdmin
              ? `SELECT id, name, slug, description, revision FROM cp_teams WHERE tenant_id = $1 ORDER BY name ASC`
              : `SELECT id, name, slug, description, revision FROM cp_teams WHERE tenant_id = $1 AND id = ANY($2::uuid[]) ORDER BY name ASC`,
            summary.isPlatformAdmin
              ? [tenantScope.tenantId]
              : [tenantScope.tenantId, [...new Set([...principal.teamIds, ...summary.managedTeamIds])]]
          )
        ).rows
      : summary.isPlatformAdmin
        ? (
            await cpDb.query<{
              id: string
              name: string
              slug: string
              description: string
              revision: number
            }>(`SELECT id, name, slug, description, revision FROM cp_teams ORDER BY name ASC`)
          ).rows
        : (
            await cpDb.query<{
              id: string
              name: string
              slug: string
              description: string
              revision: number
            }>(
              `SELECT id, name, slug, description, revision
               FROM cp_teams
               WHERE id = ANY($1::uuid[])
               ORDER BY name ASC`,
              [[...new Set([...principal.teamIds, ...summary.managedTeamIds])]]
            )
          ).rows

    return cpJson({ items: rows })
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}

export async function POST(request: Request) {
  const requestId = newRequestId()
  const authResult = await requireAuthenticated(request, requestId, { requireCsrf: true })
  if (!authResult.ok) return authResult.response

  try {
    const { principal, authz } = authResult
    const decision = await authz.authorize(principal, 'teams.write', { type: 'team' })
    if (!decision.allow) {
      await emitAuditEvent({
        actorId: principal.id,
        actorName: principal.displayName,
        action: 'teams.create',
        resourceType: 'team',
        result: 'deny',
        requestId
      })
      return cpError(403, 'forbidden', requestId)
    }

    const gitOpsErr = guardLegacyConfigWrite(requestId, '/api/control-plane/v1/platform/config/plans')
    if (gitOpsErr) return gitOpsErr

    const body = (await request.json().catch(() => null)) as {
      name?: unknown
      slug?: unknown
      description?: unknown
    } | null

    const name = typeof body?.name === 'string' ? body.name.trim() : ''
    const rawSlug =
      typeof body?.slug === 'string' && body.slug.trim()
        ? body.slug.trim().toLowerCase()
        : name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '')
    const description = typeof body?.description === 'string' ? body.description.trim() : ''

    if (!name || !rawSlug || rawSlug.length > 64) {
      return cpError(400, 'invalid_team', requestId)
    }

    const id = randomUUID()
    await cpDb.query(
      `INSERT INTO cp_teams (id, name, slug, description) VALUES ($1, $2, $3, $4)`,
      [id, name, rawSlug, description]
    )

    await emitAuditEvent({
      actorId: principal.id,
      actorName: principal.displayName,
      teamId: id,
      action: 'teams.create',
      resourceType: 'team',
      resourceId: id,
      result: 'allow',
      requestId
    })

    return cpJson({ id, name, slug: rawSlug, description, revision: 1 }, 201)
  } catch (err) {
    if (err && typeof err === 'object' && (err as { code?: string }).code === '23505') {
      return cpError(409, 'team_exists', requestId)
    }
    return handleControlPlaneError(err, requestId)
  }
}
