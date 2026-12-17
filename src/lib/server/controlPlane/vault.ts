import { readFileSync } from 'node:fs'
import { getVaultConfig, type VaultConfig } from './config'

export class VaultUnavailableError extends Error {
  readonly code = 'vault_unavailable'
  readonly status = 503
  constructor(message = 'Vault service is unavailable.') {
    super(message)
    this.name = 'VaultUnavailableError'
  }
}

export type VaultDbLease = {
  username: string
  password: string
  leaseId: string
  leaseDuration: number
  renewable: boolean
  acquiredAt: number
}

export type DependencyStatus = {
  state: 'connected' | 'unavailable' | 'not_configured' | 'unknown'
  checkedAt: string | null
}

type TokenState = {
  token: string
  expiresAt: number
  renewable: boolean
}

class VaultClient {
  private tokenState: TokenState | null = null
  private lastStatus: DependencyStatus = { state: 'unknown', checkedAt: null }
  private authInFlight: Promise<string> | null = null

  getStatus(): DependencyStatus {
    const cfg = getVaultConfig()
    if (!cfg) return { state: 'not_configured', checkedAt: null }
    return this.lastStatus
  }

  resetForTests(): void {
    this.tokenState = null
    this.lastStatus = { state: 'unknown', checkedAt: null }
    this.authInFlight = null
  }

  private headers(cfg: VaultConfig, token?: string): HeadersInit {
    const h: Record<string, string> = { 'Content-Type': 'application/json' }
    if (cfg.namespace) h['X-Vault-Namespace'] = cfg.namespace
    if (token) h['X-Vault-Token'] = token
    return h
  }

  private async request(
    cfg: VaultConfig,
    path: string,
    init: RequestInit = {},
    token?: string
  ): Promise<Response> {
    const url = `${cfg.addr}/v1/${path.replace(/^\/+/, '')}`
    try {
      const response = await fetch(url, {
        ...init,
        headers: { ...this.headers(cfg, token), ...(init.headers as Record<string, string> | undefined) },
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(8000)
      })
      return response
    } catch {
      this.lastStatus = { state: 'unavailable', checkedAt: new Date().toISOString() }
      throw new VaultUnavailableError('Unable to reach Vault.')
    }
  }

  private async verifyNotRoot(cfg: VaultConfig, token: string): Promise<void> {
    const resp = await this.request(cfg, 'auth/token/lookup-self', { method: 'GET' }, token)
    if (!resp.ok) {
      this.lastStatus = { state: 'unavailable', checkedAt: new Date().toISOString() }
      throw new VaultUnavailableError('Vault token verification failed.')
    }
    const body = (await resp.json().catch(() => ({}))) as {
      data?: { policies?: string[]; ttl?: number; renewable?: boolean }
    }
    const policies = body.data?.policies ?? []
    if (policies.includes('root')) {
      this.tokenState = null
      this.lastStatus = { state: 'unavailable', checkedAt: new Date().toISOString() }
      throw new VaultUnavailableError('Platform must not run with a Vault root token.')
    }
  }

  private async authenticate(cfg: VaultConfig): Promise<string> {
    if (this.tokenState && Date.now() < this.tokenState.expiresAt - 15000) {
      return this.tokenState.token
    }
    if (this.authInFlight) return this.authInFlight

    this.authInFlight = (async () => {
      try {
        if (cfg.roleId && cfg.secretId) {
          const resp = await this.request(cfg, 'auth/approle/login', {
            method: 'POST',
            body: JSON.stringify({ role_id: cfg.roleId, secret_id: cfg.secretId })
          })
          if (!resp.ok) {
            this.lastStatus = { state: 'unavailable', checkedAt: new Date().toISOString() }
            throw new VaultUnavailableError('Vault AppRole authentication failed.')
          }
          const payload = (await resp.json()) as {
            auth?: { client_token?: string; lease_duration?: number; renewable?: boolean; policies?: string[] }
          }
          const token = payload.auth?.client_token
          if (!token) throw new VaultUnavailableError('Vault returned empty client token.')
          if (payload.auth?.policies?.includes('root')) {
            throw new VaultUnavailableError('Platform must not run with a Vault root token.')
          }
          const ttlSec = Math.max(30, Number(payload.auth?.lease_duration ?? 300))
          this.tokenState = {
            token,
            expiresAt: Date.now() + ttlSec * 1000,
            renewable: Boolean(payload.auth?.renewable)
          }
          this.lastStatus = { state: 'connected', checkedAt: new Date().toISOString() }
          return token
        }

        if (cfg.tokenFile) {
          let token: string
          try {
            token = readFileSync(cfg.tokenFile, 'utf8').trim()
          } catch {
            this.lastStatus = { state: 'unavailable', checkedAt: new Date().toISOString() }
            throw new VaultUnavailableError('Vault workload token file is unreadable.')
          }
          if (!token) throw new VaultUnavailableError('Vault workload token file is empty.')
          await this.verifyNotRoot(cfg, token)
          this.tokenState = {
            token,
            expiresAt: Date.now() + 60_000,
            renewable: false
          }
          this.lastStatus = { state: 'connected', checkedAt: new Date().toISOString() }
          return token
        }

        this.lastStatus = { state: 'unavailable', checkedAt: new Date().toISOString() }
        throw new VaultUnavailableError('Vault bootstrap credentials are not configured.')
      } finally {
        this.authInFlight = null
      }
    })()

    return this.authInFlight
  }

  private async authedRequest(
    cfg: VaultConfig,
    path: string,
    init: RequestInit = {}
  ): Promise<Response> {
    const token = await this.authenticate(cfg)
    const resp = await this.request(cfg, path, init, token)
    if (resp.status === 403) {
      // Token may have expired or been revoked; clear and retry once via AppRole/token file.
      this.tokenState = null
      const freshToken = await this.authenticate(cfg)
      return this.request(cfg, path, init, freshToken)
    }
    return resp
  }

  async leaseDatabaseCredentials(roleOverride?: string): Promise<VaultDbLease> {
    const cfg = getVaultConfig()
    if (!cfg) throw new VaultUnavailableError('Vault is not configured.')
    const role = roleOverride || cfg.dbRole
    const resp = await this.authedRequest(cfg, `${cfg.dbMount}/creds/${encodeURIComponent(role)}`, {
      method: 'GET'
    })
    if (!resp.ok) {
      this.lastStatus = { state: 'unavailable', checkedAt: new Date().toISOString() }
      throw new VaultUnavailableError('Failed to lease PostgreSQL credentials from Vault.')
    }
    const payload = (await resp.json()) as {
      lease_id?: string
      lease_duration?: number
      renewable?: boolean
      data?: { username?: string; password?: string }
    }
    if (!payload.data?.username || !payload.data?.password || !payload.lease_id) {
      this.lastStatus = { state: 'unavailable', checkedAt: new Date().toISOString() }
      throw new VaultUnavailableError('Vault returned incomplete database credentials.')
    }
    this.lastStatus = { state: 'connected', checkedAt: new Date().toISOString() }
    return {
      username: payload.data.username,
      password: payload.data.password,
      leaseId: payload.lease_id,
      leaseDuration: Math.max(10, Number(payload.lease_duration ?? 300)),
      renewable: Boolean(payload.renewable),
      acquiredAt: Date.now()
    }
  }

  async renewLease(leaseId: string): Promise<{ leaseDuration: number; renewable: boolean } | null> {
    const cfg = getVaultConfig()
    if (!cfg || !leaseId) return null
    try {
      const resp = await this.authedRequest(cfg, 'sys/leases/renew', {
        method: 'PUT',
        body: JSON.stringify({ lease_id: leaseId })
      })
      if (!resp.ok) return null
      const payload = (await resp.json()) as { lease_duration?: number; renewable?: boolean }
      this.lastStatus = { state: 'connected', checkedAt: new Date().toISOString() }
      return {
        leaseDuration: Math.max(10, Number(payload.lease_duration ?? 60)),
        renewable: Boolean(payload.renewable)
      }
    } catch {
      return null
    }
  }

  async revokeLease(leaseId: string): Promise<void> {
    const cfg = getVaultConfig()
    if (!cfg || !leaseId) return
    try {
      await this.authedRequest(cfg, 'sys/leases/revoke', {
        method: 'PUT',
        body: JSON.stringify({ lease_id: leaseId })
      })
    } catch {
      // Best-effort revocation during rotation/shutdown.
    }
  }

  /**
   * MGD-03a / MGD-07a: On-demand secret read for an authorized runtime or integration.
   * Never exposes Vault path in error messages.
   */
  async readKvSecret(kvPath: string): Promise<Record<string, string> | null> {
    const cfg = getVaultConfig()
    if (!cfg) throw new VaultUnavailableError('Vault is not configured.')
    const cleanPath = kvPath.replace(/^\/+|\/+$/g, '')
    if (!cleanPath || cleanPath.includes('..')) return null
    const resp = await this.authedRequest(cfg, `${cfg.kvMount}/data/${cleanPath}`, {
      method: 'GET'
    })
    if (resp.status === 404) {
      this.lastStatus = { state: 'connected', checkedAt: new Date().toISOString() }
      return null
    }
    if (!resp.ok) {
      this.lastStatus = { state: 'unavailable', checkedAt: new Date().toISOString() }
      throw new VaultUnavailableError('Failed to read secret from Vault.')
    }
    const payload = (await resp.json()) as { data?: { data?: Record<string, unknown> } }
    const raw = payload.data?.data
    this.lastStatus = { state: 'connected', checkedAt: new Date().toISOString() }
    if (!raw || typeof raw !== 'object') return null
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === 'string') out[k] = v
    }
    return out
  }
}

const globalForVault = globalThis as typeof globalThis & { __cpVaultClient?: VaultClient }
export const vaultClient = (globalForVault.__cpVaultClient ??= new VaultClient())
