import { randomBytes, timingSafeEqual } from 'node:crypto'
import { argon2id } from 'hash-wasm'

const DEFAULT_MEMORY_KIB = 19456 // 19 MiB (OWASP Argon2id minimum recommendation)
const DEFAULT_ITERATIONS = 2
const DEFAULT_PARALLELISM = 1
const DEFAULT_HASH_LENGTH = 32
const SALT_LENGTH = 16

export async function hashPassword(password: string): Promise<string> {
  if (typeof password !== 'string' || password.length < 8) {
    throw new Error('Password must be at least 8 characters.')
  }
  const salt = randomBytes(SALT_LENGTH)
  return argon2id({
    password,
    salt,
    parallelism: DEFAULT_PARALLELISM,
    iterations: DEFAULT_ITERATIONS,
    memorySize: DEFAULT_MEMORY_KIB,
    hashLength: DEFAULT_HASH_LENGTH,
    outputType: 'encoded'
  })
}

function decodeBase64NoPad(value: string): Buffer {
  const pad = value.length % 4 === 0 ? '' : '='.repeat(4 - (value.length % 4))
  return Buffer.from(value + pad, 'base64')
}

export async function verifyPassword(password: string, encodedHash: string | null | undefined): Promise<boolean> {
  if (!password || !encodedHash || !encodedHash.startsWith('$argon2id$')) return false
  const parts = encodedHash.split('$')
  // Format: $argon2id$v=19$m=19456,t=2,p=1$<salt_b64>$<hash_b64>
  if (parts.length !== 6) return false
  const paramsPart = parts[3]
  const saltB64 = parts[4]
  const hashB64 = parts[5]

  const params: Record<string, number> = {}
  for (const item of paramsPart.split(',')) {
    const [k, v] = item.split('=')
    if (k && v) params[k] = Number(v)
  }
  const memorySize = params.m
  const iterations = params.t
  const parallelism = params.p
  if (
    !Number.isFinite(memorySize) ||
    !Number.isFinite(iterations) ||
    !Number.isFinite(parallelism) ||
    memorySize < 1024 ||
    iterations < 1 ||
    parallelism < 1
  ) {
    return false
  }

  try {
    const salt = decodeBase64NoPad(saltB64)
    const expected = decodeBase64NoPad(hashB64)
    if (!salt.length || !expected.length) return false
    const actualHex = await argon2id({
      password,
      salt,
      parallelism,
      iterations,
      memorySize,
      hashLength: expected.length,
      outputType: 'hex'
    })
    const actual = Buffer.from(actualHex, 'hex')
    if (actual.length !== expected.length) return false
    return timingSafeEqual(actual, expected)
  } catch {
    return false
  }
}
