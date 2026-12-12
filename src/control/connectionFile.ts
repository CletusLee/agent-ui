import {
  environments,
  normalizeBase,
  type Connection,
  type Environment,
  type Profile
} from './connections'

const format = 'agent-ui.connections'
const lockedFormat = format + '.encrypted'
const limit = 1024 * 1024
const encoder = new TextEncoder()

type Entry = Profile & { token: string }
type Envelope = {
  salt: Uint8Array<ArrayBuffer>
  iv: Uint8Array<ArrayBuffer>
  ciphertext: Uint8Array<ArrayBuffer>
}
export type ConnectionFile = { entries: Entry[] } | { encrypted: Envelope }

export class FileError extends Error {}

function invalid(): never {
  throw new FileError(
    'Invalid connection file. Choose an Agent UI v1 JSON export.'
  )
}

function exact(
  value: unknown,
  keys: string[]
): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  )
}

function parse(data: ArrayBuffer): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data))
  } catch {
    invalid()
  }
}

function validate(value: unknown, unlocked: boolean): Entry[] {
  if (
    !exact(value, ['format', 'version', 'connections']) ||
    value.format !== format ||
    value.version !== 1 ||
    !Array.isArray(value.connections)
  )
    invalid()
  if (!value.connections.length || value.connections.length > 500)
    throw new FileError('A file must contain 1 to 500 connections.')
  const fields = ['id', 'name', 'environment', 'baseUrl']
  if (unlocked) fields.push('token')
  const ids = new Set<string>()
  return value.connections.map((row: unknown, index: number) => {
    if (!exact(row, fields)) invalid()
    const { id, name, environment, baseUrl } = row
    const token = unlocked ? row.token : ''
    if (
      typeof id !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(id) ||
      ids.has(id) ||
      typeof name !== 'string' ||
      !name.trim() ||
      typeof environment !== 'string' ||
      !environments.includes(environment as Environment) ||
      typeof baseUrl !== 'string' ||
      typeof token !== 'string' ||
      !/^[!-~]*$/.test(token)
    )
      throw new FileError(
        'Invalid or duplicate connection at row ' + (index + 1) + '.'
      )
    ids.add(id)
    const target = normalizeBase(baseUrl, environment as Environment)
    if (
      !target ||
      (token && [id, name, target].some((field) => field.includes(token)))
    )
      throw new FileError(
        'Check the name and target at row ' + (index + 1) + '.'
      )
    return {
      id,
      name: name.trim(),
      environment: environment as Environment,
      baseUrl: target,
      token
    }
  })
}

function encode(data: Uint8Array) {
  let binary = ''
  for (let i = 0; i < data.length; i += 8192) {
    binary += String.fromCharCode(...data.subarray(i, i + 8192))
  }
  return btoa(binary)
}

function decode(value: unknown) {
  if (typeof value !== 'string') invalid()
  try {
    const data = Uint8Array.from(atob(value), (s) => s.charCodeAt(0))
    if (encode(data) !== value) invalid()
    return data
  } catch {
    invalid()
  }
}

async function key(password: string, salt: Envelope['salt']) {
  if (!crypto.subtle)
    throw new FileError(
      'Encrypted backups require Web Crypto. Open Agent UI on HTTPS or localhost.'
    )
  const material = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveKey']
  )
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600000 },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

function checkSize(size: number) {
  if (size > limit) throw new FileError('Connection files cannot exceed 1 MiB.')
}

export async function readConnectionFile(file: File): Promise<ConnectionFile> {
  checkSize(file.size)
  const data = parse(await file.arrayBuffer())
  if (!exact(data, ['format', 'version', 'iv', 'salt', 'ciphertext'])) {
    return { entries: validate(data, false) }
  }
  if (data.format !== lockedFormat || data.version !== 1) invalid()
  const salt = decode(data.salt)
  const iv = decode(data.iv)
  const ciphertext = decode(data.ciphertext)
  if (salt.length !== 16 || iv.length !== 12 || ciphertext.length <= 16)
    invalid()
  return { encrypted: { salt, iv, ciphertext } }
}

export async function unlockConnections(
  { salt, iv, ciphertext }: Envelope,
  password: string
) {
  const derived = await key(password, salt)
  const plain = await crypto.subtle
    .decrypt({ name: 'AES-GCM', iv }, derived, ciphertext)
    .catch(() => {
      throw new FileError(
        'Incorrect password or damaged backup. Nothing was imported.'
      )
    })
  return validate(parse(plain), true)
}

export async function createConnectionFile(
  rows: Connection[],
  password?: string
) {
  const encrypted = password !== undefined
  const data = {
    format,
    version: 1,
    connections: rows.map(({ id, name, baseUrl, environment, token }) => ({
      id,
      name,
      environment,
      baseUrl,
      ...(encrypted ? { token } : {})
    }))
  }
  validate(data, encrypted)
  let json = JSON.stringify(data, null, 2)
  checkSize(encoder.encode(json).length)
  if (encrypted) {
    if (password.trim().length < 12)
      throw new FileError('Use at least 12 characters for the backup password.')
    const salt = crypto.getRandomValues(new Uint8Array(16))
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const derived = await key(password, salt)
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      derived,
      encoder.encode(json)
    )
    json = JSON.stringify({
      format: lockedFormat,
      version: 1,
      salt: encode(salt),
      iv: encode(iv),
      ciphertext: encode(new Uint8Array(ciphertext))
    })
  }
  const file = new Blob([json], { type: 'application/json' })
  checkSize(file.size)
  return file
}

// Preserve working credentials. Never match by URL alone, even on loopback.
export function planImport(current: Connection[], incoming: Entry[]) {
  const byId = new Map(current.map((c) => [c.id, c]))
  const changes = new Map<string, Connection>()
  const preview = incoming.map((entry) => {
    const existing = byId.get(entry.id)
    const matches =
      existing &&
      entry.baseUrl === existing.baseUrl &&
      entry.name === existing.name &&
      entry.environment === existing.environment
    const action = !existing
      ? 'Add'
      : !matches
        ? 'Skip conflict'
        : entry.token && !existing.token
          ? 'Restore token'
          : 'Skip existing'
    if (action === 'Add' || action === 'Restore token') {
      changes.set(entry.id, {
        ...entry,
        revision: (existing?.revision ?? 0) + 1,
        checks: {}
      })
    }
    return { entry, action }
  })
  const rows = current.map((c) => changes.get(c.id) ?? c)
  for (const row of changes.values()) if (!byId.has(row.id)) rows.push(row)
  return { preview, changes, rows }
}
