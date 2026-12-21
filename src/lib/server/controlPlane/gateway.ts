import { readFile } from 'node:fs/promises'
import { request as httpsRequest } from 'node:https'
import { join } from 'node:path'

export async function controlRequest(
  dir: string,
  endpoint: 'invoke' | 'manage',
  payload: Record<string, string>
) {
  const [cert, key, ca] = await Promise.all(
    ['ui.pem', 'ui.key', 'ca.pem'].map((file) => readFile(join(dir, file)))
  )
  const response = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = httpsRequest(
      'https://control:8443/internal/v1/' + endpoint,
      {
        cert,
        key,
        ca,
        method: 'POST',
        rejectUnauthorized: true,
        signal: AbortSignal.timeout(10000),
        headers: { 'content-type': 'application/json' }
      },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          body += chunk
          if (body.length > (endpoint === 'invoke' ? 4096 : 1048576))
            res.destroy(new Error('invalid_response'))
        })
        res.on('error', reject)
        res.on('end', () => resolve({ status: res.statusCode ?? 503, body }))
      }
    )
    req.on('error', reject)
    req.end(JSON.stringify(payload))
  })

  return response
}

export async function manageRuntime(payload: Record<string, string>) {
  const dir = process.env.GW_CERT_DIR
  if (
    !dir ||
    !payload.tenantId ||
    !payload.subject ||
    payload.runtimeId !== process.env.GW_PROVIDER_RUNTIME_ID?.trim().toLowerCase()
  )
    return { status: 503, data: null }
  try {
    const { status, body } = await controlRequest(dir, 'manage', payload)
    if ([400, 403, 404, 409, 429].includes(status)) return { status, data: null }
    if (status === 200 || status === 202) {
      const data: unknown = JSON.parse(body)
      if (data && typeof data === 'object' && !Array.isArray(data)) return { status, data }
    }
  } catch {
    /* No legacy credential or direct fallback. */
  }
  return { status: 503, data: null }
}

// Read-only CI evidence. No business authorization may depend on this display.
export async function gatewaySummary(id: string, revision: number) {
  const pending = {
    identityConfigured: Boolean(process.env.GW_CERT_DIR),
    configRevision: null as string | null,
    checkedAt: null as string | null,
    result: 'pending'
  }
  const file = process.env.GW_EVIDENCE_FILE
  if (!file) return pending
  try {
    const data = JSON.parse(await readFile(file, 'utf8'))
    if (data.runtimeId !== id || data.runtimeRevision !== revision ||
        !/^[a-f0-9]{64}$/.test(data.configHash) || data.configHash !== process.env.GW_CONFIG_HASH ||
        !/^[a-f0-9]{64}$/.test(data.networkHash) || data.networkHash !== process.env.GW_NETWORK_HASH ||
        !/^[a-zA-Z0-9._-]{1,64}$/.test(data.configRevision) ||
        !['passed', 'failed'].includes(data.result) || !Number.isFinite(Date.parse(data.checkedAt))) {
      return pending
    }
    return { ...pending, configRevision: String(data.configRevision),
      checkedAt: new Date(data.checkedAt).toISOString(), result: String(data.result) }
  } catch {
    return pending
  }
}

export function workspacePolicy(method: string, path: string[]) {
  if (
    !['agents', 'teams', 'workflows'].includes(path[0]) ||
    path.some((seg) => !/^[a-zA-Z0-9_-]{1,128}$/.test(seg))
  )
    return null
  if (method === 'GET' && path.length === 2) return { action: 'runtime.read' as const }
  if (path[2] !== 'runs') return null
  if (method === 'GET' && path.length === 4) return { action: 'runtime.read' as const }
  if (method === 'POST' && path.length === 3) return { action: 'runtime.run' as const }
  if (method === 'POST' && path.length === 5 && path[4] === 'cancel')
    return { action: 'runtime.cancel.own' as const }
  return null
}

export async function workspacePayload(
  request: Request,
  path: string[],
  identity: { runtimeId: string; tenantId: string; subject: string }
) {
  const url = new URL(request.url)
  const method = request.method
  const policy = workspacePolicy(method, path)
  const target = '/' + path.join('/')
  if (!policy || url.search || !url.pathname.endsWith('/agentos' + target)) return null
  const payload: Record<string, string> = { ...identity, action: 'workspace', method, path: target }
  if (policy.action === 'runtime.run') {
    const form = await request.formData().catch(() => null)
    if (
      !form ||
      Array.from(form.keys()).some((key) => !['message', 'stream'].includes(key)) ||
      form.getAll('message').length !== 1 ||
      form.getAll('stream').length > 1 ||
      (form.has('stream') && form.get('stream') !== 'false')
    )
      return null
    const message = form.get('message')
    if (!validGatewayMessage(message)) return null
    payload.message = message
  } else if (request.body && (await request.text()).length) return null
  return payload
}

export function validGatewayMessage(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 32000 &&
    value.trim().length > 0 &&
    Buffer.byteLength(value, 'utf8') <= 65536
  )
}
