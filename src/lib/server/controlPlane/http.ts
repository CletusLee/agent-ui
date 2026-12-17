import { randomUUID, timingSafeEqual } from 'node:crypto'
import {
  allowInsecureLocalCookie,
  ControlPlaneConfigError,
  getControlPlaneMode,
  getSessionTtlSeconds
} from './config'
import { DatabaseUnavailableError } from './db'
import {
  EnterpriseProviderUnavailableError,
  getAuthProvider,
  getAuthzProvider,
  SESSION_COOKIE_NAME,
  sha256Hex
} from './providers'
import type { Principal } from './types'
import { VaultUnavailableError } from './vault'

export function newRequestId(): string {
  return randomUUID()
}

export function cpJson(body: unknown, status = 200, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(extraHeaders)
  headers.set('Content-Type', 'application/json; charset=utf-8')
  headers.set('Cache-Control', 'no-store')
  return new Response(JSON.stringify(body), { status, headers })
}

export function cpError(
  status: number,
  code: string,
  requestId: string,
  extra?: Record<string, unknown>,
  extraHeaders?: HeadersInit
): Response {
  return cpJson({ code, requestId, ...extra }, status, extraHeaders)
}

export function cpNoContent(extraHeaders?: HeadersInit): Response {
  const headers = new Headers(extraHeaders)
  headers.set('Cache-Control', 'no-store')
  return new Response(null, { status: 204, headers })
}

export const CSRF_COOKIE_NAME = 'cp_csrf'

export function buildSessionCookieHeader(sessionToken: string): string {
  const maxAge = getSessionTtlSeconds()
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`
  ]
  if (!allowInsecureLocalCookie()) {
    parts.push('Secure')
  }
  return parts.join('; ')
}

export function buildCsrfCookieHeader(csrfToken: string): string {
  const maxAge = getSessionTtlSeconds()
  const parts = [
    `${CSRF_COOKIE_NAME}=${encodeURIComponent(csrfToken)}`,
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${maxAge}`
  ]
  if (!allowInsecureLocalCookie()) {
    parts.push('Secure')
  }
  return parts.join('; ')
}

export function buildClearSessionCookieHeader(): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0'
  ]
  if (!allowInsecureLocalCookie()) {
    parts.push('Secure')
  }
  return parts.join('; ')
}

export function buildClearCsrfCookieHeader(): string {
  const parts = [
    `${CSRF_COOKIE_NAME}=`,
    'Path=/',
    'SameSite=Lax',
    'Max-Age=0'
  ]
  if (!allowInsecureLocalCookie()) {
    parts.push('Secure')
  }
  return parts.join('; ')
}

export function verifyOrigin(request: Request): boolean {
  const origin = request.headers.get('origin')
  if (!origin) {
    const secFetchSite = request.headers.get('sec-fetch-site')
    if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
      return false
    }
    return true
  }
  try {
    const originUrl = new URL(origin)
    const hostHeader =
      request.headers.get('x-forwarded-host')?.split(',')[0].trim() ||
      request.headers.get('host')?.trim()
    if (hostHeader) {
      return originUrl.host === hostHeader
    }
    const reqUrl = new URL(request.url)
    return originUrl.origin === reqUrl.origin
  } catch {
    return false
  }
}

export function verifyCsrf(request: Request, principal: Principal): boolean {
  if (!verifyOrigin(request)) return false
  const headerToken = request.headers.get('x-csrf-token')?.trim()
  if (!headerToken) return false
  const actualHash = sha256Hex(headerToken)
  const a = Buffer.from(actualHash, 'utf8')
  const b = Buffer.from(principal.csrfTokenHash, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

// Sliding-window in-memory login rate limiter (per IP + username)
type RateBucket = { attempts: number[]; blockedUntil: number }
const globalRateStore = globalThis as typeof globalThis & { __cpLoginRate?: Map<string, RateBucket> }
const loginRateStore = (globalRateStore.__cpLoginRate ??= new Map<string, RateBucket>())

export function checkLoginRateLimit(key: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now()
  const windowMs = Number(process.env.CONTROL_PLANE_LOGIN_WINDOW_MS ?? 60_000)
  const maxAttempts = Number(process.env.CONTROL_PLANE_LOGIN_MAX_ATTEMPTS ?? 5)
  const bucket = loginRateStore.get(key) ?? { attempts: [], blockedUntil: 0 }

  if (bucket.blockedUntil > now) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((bucket.blockedUntil - now) / 1000)) }
  }

  bucket.attempts = bucket.attempts.filter((ts) => now - ts < windowMs)
  if (bucket.attempts.length >= maxAttempts) {
    bucket.blockedUntil = now + windowMs
    loginRateStore.set(key, bucket)
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(windowMs / 1000)) }
  }

  loginRateStore.set(key, bucket)
  return { allowed: true, retryAfterSec: 0 }
}

export function recordLoginFailure(key: string): void {
  const now = Date.now()
  const windowMs = Number(process.env.CONTROL_PLANE_LOGIN_WINDOW_MS ?? 60_000)
  const bucket = loginRateStore.get(key) ?? { attempts: [], blockedUntil: 0 }
  bucket.attempts = bucket.attempts.filter((ts) => now - ts < windowMs)
  bucket.attempts.push(now)
  loginRateStore.set(key, bucket)
}

export function clearLoginFailures(key: string): void {
  loginRateStore.delete(key)
}

export function resetLoginRateLimiterForTests(): void {
  loginRateStore.clear()
}

export function getClientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for')
  if (forwarded) return forwarded.split(',')[0].trim()
  return request.headers.get('x-real-ip')?.trim() || '127.0.0.1'
}

export function handleControlPlaneError(err: unknown, requestId: string): Response {
  if (err instanceof ControlPlaneConfigError) {
    return cpError(503, err.code, requestId)
  }
  if (err instanceof VaultUnavailableError) {
    return cpError(503, err.code, requestId)
  }
  if (err instanceof DatabaseUnavailableError) {
    return cpError(503, err.code, requestId)
  }
  if (err instanceof EnterpriseProviderUnavailableError) {
    return cpError(503, err.code, requestId)
  }
  return cpError(500, 'internal_error', requestId)
}

export function guardManagedRoute(requestId: string): Response | null {
  try {
    const mode = getControlPlaneMode()
    if (mode !== 'managed') {
      return cpError(404, 'control_plane_disabled', requestId)
    }
    return null
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}

export async function requireAuthenticated(
  request: Request,
  requestId: string,
  options: { requireCsrf?: boolean } = {}
): Promise<
  | { ok: true; principal: Principal; authz: ReturnType<typeof getAuthzProvider> }
  | { ok: false; response: Response }
> {
  const modeErr = guardManagedRoute(requestId)
  if (modeErr) return { ok: false, response: modeErr }

  try {
    const auth = getAuthProvider()
    const principal = await auth.authenticate(request)
    if (!principal) {
      return {
        ok: false,
        response: cpError(401, 'unauthenticated', requestId, { source: 'platform' })
      }
    }
    if (options.requireCsrf && auth.isLocalManaged() && !verifyCsrf(request, principal)) {
      return {
        ok: false,
        response: cpError(403, 'csrf_invalid', requestId)
      }
    }
    return { ok: true, principal, authz: getAuthzProvider() }
  } catch (err) {
    return { ok: false, response: handleControlPlaneError(err, requestId) }
  }
}

/**
 * MGD-01 / MGD-05 / MGD-07: Guard existing server routes (/api/agentos, /api/providers, /api/integrations)
 * when running in Managed mode. Returns null in Direct mode without touching DB/Vault.
 */
export async function enforceManagedLegacyRoute(
  request: Request,
  policy: 'block' | 'services.read' | 'provider.read'
): Promise<Response | null> {
  const requestId = newRequestId()
  let mode: 'direct' | 'managed'
  try {
    mode = getControlPlaneMode()
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
  if (mode === 'direct') return null

  if (policy === 'block') {
    return cpError(403, 'managed_proxy_required', requestId)
  }

  const authResult = await requireAuthenticated(request, requestId)
  if (!authResult.ok) return authResult.response

  try {
    const decision = await authResult.authz.authorize(authResult.principal, policy, {
      type: policy === 'services.read' ? 'service' : 'provider'
    })
    if (!decision.allow) {
      return cpError(403, 'forbidden', requestId)
    }
    return null
  } catch (err) {
    return handleControlPlaneError(err, requestId)
  }
}
