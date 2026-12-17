import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg'
import { getPostgresConfig, getVaultConfig } from './config'
import { vaultClient, type DependencyStatus, type VaultDbLease, VaultUnavailableError } from './vault'

export class DatabaseUnavailableError extends Error {
  readonly code = 'database_unavailable'
  readonly status = 503
  constructor(message = 'Control plane database is unavailable.') {
    super(message)
    this.name = 'DatabaseUnavailableError'
  }
}

type ManagedPoolState = {
  pool: Pool
  lease?: VaultDbLease
  expiresAt?: number
  renewTimer?: ReturnType<typeof setTimeout>
}

class ControlPlaneDbManager {
  private state: ManagedPoolState | null = null
  private initInFlight: Promise<ManagedPoolState> | null = null
  private lastStatus: DependencyStatus = { state: 'unknown', checkedAt: null }

  getStatus(): DependencyStatus {
    return this.lastStatus
  }

  private createPool(connectionConfig: {
    connectionString?: string
    host?: string
    port?: number
    database?: string
    user?: string
    password?: string
    ssl?: boolean | { rejectUnauthorized: boolean }
    schema?: string
  }): Pool {
    const pool = new Pool({
      connectionString: connectionConfig.connectionString,
      host: connectionConfig.host,
      port: connectionConfig.port,
      database: connectionConfig.database,
      user: connectionConfig.user,
      password: connectionConfig.password,
      ssl: connectionConfig.ssl ? { rejectUnauthorized: false } : undefined,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
      options: connectionConfig.schema ? `-c search_path=${connectionConfig.schema}` : undefined
    })
    pool.on('error', () => {
      // Idle client error (e.g., Vault revoked DB role); invalidate pool on next use.
    })
    return pool
  }

  private scheduleRenewal(current: ManagedPoolState): void {
    if (!current.lease || !current.expiresAt) return
    if (current.renewTimer) clearTimeout(current.renewTimer)
    const remainingMs = current.expiresAt - Date.now()
    const delayMs = Math.max(2000, Math.floor(remainingMs * 0.65))
    current.renewTimer = setTimeout(() => {
      void this.renewOrRotate(current)
    }, delayMs)
    if (typeof current.renewTimer.unref === 'function') {
      current.renewTimer.unref()
    }
  }

  private async renewOrRotate(current: ManagedPoolState): Promise<void> {
    if (this.state !== current || !current.lease) return
    if (current.lease.renewable) {
      const renewed = await vaultClient.renewLease(current.lease.leaseId)
      if (renewed && this.state === current) {
        current.expiresAt = Date.now() + renewed.leaseDuration * 1000
        current.lease.renewable = renewed.renewable
        this.scheduleRenewal(current)
        return
      }
    }
    // Lease is non-renewable or renewal failed: rotate to a fresh Vault lease & pool.
    await this.rotatePool(current)
  }

  private async closeState(oldState: ManagedPoolState | null): Promise<void> {
    if (!oldState) return
    if (oldState.renewTimer) clearTimeout(oldState.renewTimer)
    const leaseId = oldState.lease?.leaseId
    try {
      await oldState.pool.end()
    } catch {
      // Ignore close errors on invalidated pools.
    }
    if (leaseId) {
      void vaultClient.revokeLease(leaseId)
    }
  }

  async rotatePool(expected?: ManagedPoolState): Promise<void> {
    if (expected && this.state !== expected) return
    const previous = this.state
    this.state = null
    await this.closeState(previous)
  }

  private async ensurePool(): Promise<ManagedPoolState> {
    if (this.state) {
      if (!this.state.expiresAt || Date.now() < this.state.expiresAt - 5000) {
        return this.state
      }
      await this.rotatePool(this.state)
    }

    if (this.initInFlight) return this.initInFlight

    this.initInFlight = (async () => {
      try {
        const pgCfg = getPostgresConfig()
        const vaultCfg = getVaultConfig()

        if (vaultCfg) {
          // MGD-03: When Vault is configured, NEVER fall back to static password.
          const lease = await vaultClient.leaseDatabaseCredentials()
          const pool = this.createPool({
            host: pgCfg.host,
            port: pgCfg.port,
            database: pgCfg.database,
            user: lease.username,
            password: lease.password,
            ssl: pgCfg.ssl,
            schema: pgCfg.schema
          })
          const nextState: ManagedPoolState = {
            pool,
            lease,
            expiresAt: lease.acquiredAt + lease.leaseDuration * 1000
          }
          this.state = nextState
          this.scheduleRenewal(nextState)
          return nextState
        }

        if (pgCfg.staticUrl) {
          const pool = this.createPool({
            connectionString: pgCfg.staticUrl,
            ssl: pgCfg.ssl,
            schema: pgCfg.schema
          })
          const nextState: ManagedPoolState = { pool }
          this.state = nextState
          return nextState
        }

        this.lastStatus = { state: 'unavailable', checkedAt: new Date().toISOString() }
        throw new DatabaseUnavailableError(
          'Neither Vault database engine nor CONTROL_PLANE_DATABASE_URL is configured.'
        )
      } catch (err) {
        if (err instanceof VaultUnavailableError || err instanceof DatabaseUnavailableError) {
          this.lastStatus = { state: 'unavailable', checkedAt: new Date().toISOString() }
          throw err
        }
        this.lastStatus = { state: 'unavailable', checkedAt: new Date().toISOString() }
        throw new DatabaseUnavailableError('Failed to initialize PostgreSQL connection pool.')
      } finally {
        this.initInFlight = null
      }
    })()

    return this.initInFlight
  }

  private isAuthOrConnectionError(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false
    const code = (err as { code?: string }).code
    // 28P01 invalid_password, 28000 invalid_authorization_specification, 57P01 admin_shutdown
    return (
      code === '28P01' ||
      code === '28000' ||
      code === '57P01' ||
      code === '57P02' ||
      code === '57P03' ||
      code === 'ECONNREFUSED' ||
      code === 'ECONNRESET'
    )
  }

  async query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[]
  ): Promise<QueryResult<T>> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const current = await this.ensurePool()
      try {
        const result = await current.pool.query<T>(text, params)
        this.lastStatus = { state: 'connected', checkedAt: new Date().toISOString() }
        return result
      } catch (err) {
        if (attempt === 0 && current.lease && this.isAuthOrConnectionError(err)) {
          // Lease may have been revoked or expired; rotate pool and retry once.
          await this.rotatePool(current)
          continue
        }
        if (this.isAuthOrConnectionError(err)) {
          this.lastStatus = { state: 'unavailable', checkedAt: new Date().toISOString() }
          throw new DatabaseUnavailableError('PostgreSQL connection failed.')
        }
        throw err
      }
    }
    throw new DatabaseUnavailableError('PostgreSQL query failed after lease rotation.')
  }

  async withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const current = await this.ensurePool()
      let client: PoolClient | null = null
      try {
        client = await current.pool.connect()
        await client.query('BEGIN')
        const result = await fn(client)
        await client.query('COMMIT')
        this.lastStatus = { state: 'connected', checkedAt: new Date().toISOString() }
        return result
      } catch (err) {
        if (client) {
          try {
            await client.query('ROLLBACK')
          } catch {
            // Ignore rollback error on broken socket.
          }
        }
        if (attempt === 0 && current.lease && this.isAuthOrConnectionError(err)) {
          await this.rotatePool(current)
          continue
        }
        if (this.isAuthOrConnectionError(err)) {
          this.lastStatus = { state: 'unavailable', checkedAt: new Date().toISOString() }
          throw new DatabaseUnavailableError('PostgreSQL transaction failed.')
        }
        throw err
      } finally {
        client?.release()
      }
    }
    throw new DatabaseUnavailableError('PostgreSQL transaction failed after lease rotation.')
  }

  async shutdown(): Promise<void> {
    await this.rotatePool()
  }
}

const globalForDb = globalThis as typeof globalThis & { __cpDbManager?: ControlPlaneDbManager }
export const cpDb = (globalForDb.__cpDbManager ??= new ControlPlaneDbManager())
