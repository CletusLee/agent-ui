import { emitAuditEvent } from '@/lib/server/controlPlane/audit'
import { cpDb } from '@/lib/server/controlPlane/db'
import {
  cpError,
  handleControlPlaneError,
  newRequestId,
  requireAuthenticated
} from '@/lib/server/controlPlane/http'
import {
  findApprovedEndpoint,
  mapAgentOSProxyRoute,
  redactAgentInstructions,
  redactTracePayloads,
  resolveRuntimeCredential,
  type RuntimeRow
} from '@/lib/server/controlPlane/runtimes'
import { requireTenantScope } from '@/lib/server/controlPlane/tenants'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

type RouteContext = { params: Promise<{ id: string; path: string[] }> }

async function handleProxy(request: Request, context: RouteContext): Promise<Response> {
  const requestId = newRequestId()
  const method = request.method.toUpperCase()
  const isWrite = method !== 'GET' && method !== 'HEAD'
  const authResult = await requireAuthenticated(request, requestId, { requireCsrf: isWrite })
  if (!authResult.ok) return authResult.response

  try {
    const { principal, authz } = authResult
    const tenantScope = await requireTenantScope(request, principal, requestId)
    if (!tenantScope.ok) return tenantScope.response
    const { id, path } = await context.params

    if (!path?.length || path.some((seg) => !seg || seg === '.' || seg === '..' || seg.includes('\\'))) {
      return cpError(400, 'invalid_path', requestId)
    }

    const row = tenantScope.tenantId
      ? (await cpDb.query<RuntimeRow>(`SELECT * FROM cp_runtimes WHERE id = $1 AND tenant_id = $2`, [id, tenantScope.tenantId])).rows[0]
      : (await cpDb.query<RuntimeRow>(`SELECT * FROM cp_runtimes WHERE id = $1`, [id])).rows[0]
    if (!row) return cpError(404, 'not_found', requestId)

    // CFG-07: Check active emergency suspension on this runtime (if table exists)
    if (tenantScope.tenantId) {
      const suspRes = await cpDb.query<{ id: string }>(
        `SELECT id FROM cp_config_suspensions
         WHERE active = TRUE AND target_kind = 'Runtime' AND target_id = $1 AND environment = $2
         LIMIT 1`,
        [row.id, row.environment]
      )
      if (suspRes.rows[0]) {
        return cpError(403, 'runtime_emergency_suspended', requestId)
      }
    }

    const perms = await authz.getRuntimePermissions(principal, {
      id: row.id,
      teamId: row.team_id,
      environment: row.environment
    })
    if (!perms.effectiveRoles.length && !perms.conflict) {
      return cpError(404, 'not_found', requestId)
    }

    if (!row.enabled) {
      return cpError(409, 'runtime_disabled', requestId)
    }

    // Optional revision guard header for run submissions (MGD-07b)
    const expectedRevHeader = request.headers.get('x-runtime-revision')
    if (expectedRevHeader !== null && Number(expectedRevHeader) !== row.revision) {
      return cpError(409, 'revision_conflict', requestId, { currentRevision: row.revision })
    }

    const gateway = row.id === process.env.GW_PROVIDER_RUNTIME_ID?.trim().toLowerCase()
      ? await import('@/lib/server/controlPlane/gateway') : null
    const routePolicy: ReturnType<typeof mapAgentOSProxyRoute> = gateway
      ? gateway.workspacePolicy(method, path)
      : mapAgentOSProxyRoute(method, path)
    if (!routePolicy) {
      await emitAuditEvent({
        actorId: principal.id,
        actorName: principal.displayName,
        teamId: row.team_id,
        action: 'proxy.unmapped_route',
        resourceType: 'runtime',
        resourceId: row.id,
        result: 'deny',
        requestId,
        metadata: { method, segment0: path[0] }
      })
      return cpError(403, 'route_not_allowed', requestId)
    }

    const resource = {
      type: 'runtime' as const,
      id: row.id,
      runtimeId: row.id,
      teamId: row.team_id,
      environment: row.environment
    }

    const baseDecision = await authz.authorize(principal, routePolicy.action, resource)
    if (!baseDecision.allow) {
      await emitAuditEvent({
        actorId: principal.id,
        actorName: principal.displayName,
        teamId: row.team_id,
        action: routePolicy.action,
        resourceType: 'runtime',
        resourceId: row.id,
        result: 'deny',
        requestId,
        metadata: { reason: baseDecision.reasonCode }
      })
      return cpError(403, baseDecision.reasonCode, requestId)
    }

    let sessionScopeMode: 'all' | 'team' | 'own' | null = null
    if (routePolicy.sensitiveAny?.length) {
      for (const sAct of ['session.read.all', 'session.read.team', 'session.read.own'] as const) {
        if (!routePolicy.sensitiveAny.includes(sAct)) continue
        const sDec = await authz.authorize(principal, sAct, resource)
        if (sDec.allow) {
          sessionScopeMode = sAct === 'session.read.all' ? 'all' : sAct === 'session.read.team' ? 'team' : 'own'
          break
        }
      }
      if (!sessionScopeMode) {
        await emitAuditEvent({
          actorId: principal.id,
          actorName: principal.displayName,
          teamId: row.team_id,
          action: 'session.read',
          resourceType: 'runtime',
          resourceId: row.id,
          result: 'deny',
          requestId
        })
        return cpError(403, 'sensitive_action_denied', requestId)
      }
    }

    if (gateway) {
      if (!tenantScope.tenantId || tenantScope.tenantId !== row.tenant_id || perms.conflict ||
          !perms.allowedActions.includes(routePolicy.action)) {
        return cpError(403, 'workspace_denied', requestId)
      }
      const payload = await gateway.workspacePayload(request, path, {
        tenantId: tenantScope.tenantId, runtimeId: row.id, subject: principal.id
      })
      if (!payload) return cpError(400, 'invalid_workspace_request', requestId)
      const {status, data} = await gateway.manageRuntime(payload)
      await emitAuditEvent({
        actorId: principal.id, actorName: principal.displayName, teamId: row.team_id,
        action: routePolicy.action, resourceType: 'runtime', resourceId: row.id,
        result: data ? 'allow' : 'error', requestId, metadata: {method, upstreamStatus: status}
      })
      if (!data) return cpError(status, 'workspace_unavailable', requestId)
      return Response.json(redactAgentInstructions(data), {status, headers: {'Cache-Control':'no-store'}})
    }

    const ep = findApprovedEndpoint(row.endpoint_id, row.environment, row.team_id)
    if (!ep) return cpError(503, 'endpoint_not_configured', requestId)

    const summary = await authz.getUserSummary(principal)
    const cred = await resolveRuntimeCredential(row, principal, summary.isPlatformAdmin)
    if (!cred.ok) {
      return cpError(503, cred.code, requestId)
    }

    const incomingUrl = new URL(request.url)
    const upstreamUrl = new URL(ep.baseUrl)
    const basePath = upstreamUrl.pathname.replace(/\/+$/, '')
    const encodedPath = path.map((seg) => encodeURIComponent(seg)).join('/')
    upstreamUrl.pathname = `${basePath}/${encodedPath}`

    // Copy query params safely; enforce user_id scoping for own-session reads (MGD-07 / MGD-07a).
    const searchParams = new URLSearchParams(incomingUrl.search)
    if (routePolicy.sessionScopeCheck && sessionScopeMode === 'own') {
      // Never trust client-supplied user_id; always bind to authenticated principal.
      searchParams.set('user_id', principal.id)
    } else if (routePolicy.sessionScopeCheck && sessionScopeMode === 'team') {
      // Upstream AgentOS does not natively isolate by enterprise team_id unless user_id is scoped.
      // Only allow team-wide session read if upstream isolation is explicitly declared or fallback to own.
      if (process.env.CONTROL_PLANE_UPSTREAM_TEAM_SCOPE !== 'true') {
        searchParams.set('user_id', principal.id)
      }
    }
    upstreamUrl.search = searchParams.toString()

    // MGD-07: Never forward browser Authorization or Cookie headers.
    const headers = new Headers()
    for (const hName of ['accept', 'content-type']) {
      const val = request.headers.get(hName)
      if (val) headers.set(hName, val)
    }
    if (cred.token) {
      headers.set('Authorization', `Bearer ${cred.token}`)
    }

    let body: BodyInit | undefined
    if (method === 'POST' || method === 'PATCH') {
      const contentType = request.headers.get('content-type') || ''
      if (routePolicy.action === 'runtime.run' && contentType.includes('multipart/form-data')) {
        // Inject authenticated user_id into multipart run payload so upstream isolates private sessions!
        const form = await request.formData()
        form.set('user_id', principal.id)
        headers.delete('content-type') // Let fetch generate multipart boundary
        body = form
      } else if (
        routePolicy.action === 'runtime.run' &&
        contentType.includes('application/x-www-form-urlencoded')
      ) {
        const text = await request.text()
        const formParams = new URLSearchParams(text)
        formParams.set('user_id', principal.id)
        body = formParams.toString()
      } else {
        body = await request.arrayBuffer()
      }
    }

    let upstream: Response
    try {
      upstream = await fetch(upstreamUrl, {
        method,
        headers,
        body,
        cache: 'no-store',
        redirect: 'manual', // MGD-07: Never follow redirects!
        signal: request.signal
      })
    } catch {
      return cpError(502, 'upstream_unreachable', requestId)
    }

    // MGD-07: Block upstream redirects from leaking or escaping allowlist.
    if (upstream.status >= 300 && upstream.status < 400) {
      await upstream.body?.cancel()
      return cpError(502, 'upstream_redirect_blocked', requestId)
    }

    // MGD-07: Distinguish upstream 401 from platform 401 so platform login is NOT cleared!
    if (upstream.status === 401) {
      await upstream.body?.cancel()
      return cpError(502, 'upstream_unauthorized', requestId, {
        source: 'upstream',
        upstreamStatus: 401
      })
    }

    if (routePolicy.action === 'runtime.run' || isWrite) {
      await emitAuditEvent({
        actorId: principal.id,
        actorName: principal.displayName,
        teamId: row.team_id,
        action: routePolicy.action,
        resourceType: 'runtime',
        resourceId: row.id,
        result: upstream.ok ? 'allow' : 'error',
        requestId,
        metadata: { method, upstreamStatus: upstream.status }
      })
    }

    const respContentType = upstream.headers.get('content-type') || ''
    const outHeaders = new Headers()
    outHeaders.set('Cache-Control', 'no-store')
    if (respContentType) outHeaders.set('Content-Type', respContentType)
    const retryAfter = upstream.headers.get('retry-after')
    if (retryAfter) outHeaders.set('Retry-After', retryAfter)

    // Revalidate each run-stream chunk before releasing it to the client. A
    // stream can outlive its login, tenant membership, role or runtime state.
    if (respContentType.includes('text/event-stream')) {
      let stream = upstream.body
      if (stream && routePolicy.action === 'runtime.run') {
        const reader = stream.getReader()
        stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
          async pull(controller) {
            try {
              const next = await reader.read()
              if (next.done) { controller.close(); return }
              const fresh = await requireAuthenticated(request, requestId)
              if (!fresh.ok || fresh.principal.id !== principal.id) {
                await reader.cancel()
                controller.close()
                return
              }
              const scope = await requireTenantScope(request, fresh.principal, requestId)
              if (!scope.ok || scope.tenantId !== tenantScope.tenantId) {
                await reader.cancel()
                controller.close()
                return
              }
              const current = tenantScope.tenantId
                ? await cpDb.query<RuntimeRow>('SELECT * FROM cp_runtimes WHERE id = $1 AND tenant_id = $2', [row.id, tenantScope.tenantId])
                : await cpDb.query<RuntimeRow>('SELECT * FROM cp_runtimes WHERE id = $1', [row.id])
              const suspensions = tenantScope.tenantId
                ? await cpDb.query(
                    `SELECT id FROM cp_config_suspensions WHERE active = TRUE AND target_kind = 'Runtime' AND target_id = $1 AND environment = $2 LIMIT 1`,
                    [row.id, row.environment]
                  )
                : { rows: [] }
              const decision = await fresh.authz.authorize(fresh.principal, routePolicy.action, resource)
              if (!current.rows[0]?.enabled || current.rows[0].revision !== row.revision || suspensions.rows.length || !decision.allow) {
                await reader.cancel()
                controller.close()
                return
              }
              controller.enqueue(next.value)
            } catch {
              await reader.cancel().catch(() => {})
              controller.close()
            }
          },
          async cancel(reason) { await reader.cancel(reason) }
        }, { highWaterMark: 0 })
      }
      return new Response(stream, {
        status: upstream.status,
        headers: outHeaders
      })
    }

    // Redact sensitive fields in JSON responses when user lacks sensitive grants.
    if (upstream.ok && respContentType.includes('application/json')) {
      const needsInstructionRedact =
        routePolicy.redactInstructions &&
        !(await authz.authorize(principal, 'agent.instructions.read', resource)).allow
      const needsTracePayloadRedact =
        routePolicy.redactTracePayloads &&
        !(await authz.authorize(principal, 'trace.payload.read', resource)).allow

      if (needsInstructionRedact || needsTracePayloadRedact) {
        const json = await upstream.json().catch(() => null)
        if (json !== null) {
          let sanitized = json
          if (needsInstructionRedact) sanitized = redactAgentInstructions(sanitized)
          if (needsTracePayloadRedact) sanitized = redactTracePayloads(sanitized)
          return new Response(JSON.stringify(sanitized), {
            status: upstream.status,
            headers: outHeaders
          })
        }
      }
    }

    // Preserve optional service 503 semantics (e.g., Queue not configured), while stripping raw 5xx internal details on unknown errors.
    return new Response(upstream.body, {
      status: upstream.status,
      headers: outHeaders
    })
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}

export const GET = handleProxy
export const POST = handleProxy
export const PATCH = handleProxy
export const DELETE = handleProxy
