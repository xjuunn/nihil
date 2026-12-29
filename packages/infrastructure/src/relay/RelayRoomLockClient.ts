import {
  parseRoomLock,
  type RoomLock,
  type RoomLockPort,
} from '@nihil/domain'
import { fromBase64Url, toBase64Url } from '../crypto/base64url'
import { deriveRelayRoomId } from './RelayRoom'

const DEFAULT_ENDPOINT = '/api/relay'
const SALT_LENGTH = 16
const PBKDF2_ITERATIONS = 150_000
const encoder = new TextEncoder()

export interface RelayRoomLockClientOptions {
  readonly endpoint?: string
  readonly fetcher?: typeof fetch
}

export class RelayRoomLockClient implements RoomLockPort {
  private readonly endpoint: string
  private readonly fetcher: typeof fetch

  constructor(options: RelayRoomLockClientOptions = {}) {
    this.endpoint = options.endpoint ?? DEFAULT_ENDPOINT
    this.fetcher = options.fetcher ?? ((input, init) => fetch(input, init))
  }

  async get(roomId: string): Promise<RoomLock | null> {
    const room = await deriveRelayRoomId(roomId)
    const url = new URL(this.endpoint, window.location.href)
    url.searchParams.set('room', room)
    const response = await this.fetcher(url.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
    })
    if (!response.ok) throw new Error('room lock lookup failed')

    const body: unknown = await response.json()
    if (!isRecord(body) || body.locked !== true) return null
    return parseRoomLock(body.lock)
  }

  async set(roomId: string, lock: RoomLock): Promise<void> {
    const room = await deriveRelayRoomId(roomId)
    const response = await this.fetcher(this.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'set-lock',
        room,
        lock,
      }),
    })
    if (!response.ok) throw new Error('room lock update failed')
  }

  async create(roomId: string, password: string): Promise<RoomLock> {
    const salt = crypto.getRandomValues(new Uint8Array(SALT_LENGTH))
    const verifier = await deriveVerifier(roomId, password, salt)
    return {
      salt: toBase64Url(salt),
      verifier,
    }
  }

  async verify(roomId: string, lock: RoomLock, password: string): Promise<boolean> {
    const salt = fromBase64Url(lock.salt)
    if (!salt) return false
    const verifier = await deriveVerifier(roomId, password, salt)
    return constantTimeEqual(verifier, lock.verifier)
  }
}

async function deriveVerifier(
  roomId: string,
  password: string,
  salt: Uint8Array<ArrayBuffer>,
): Promise<string> {
  const material = encoder.encode(`${roomId}\0${password}`)
  const key = await crypto.subtle.importKey('raw', material, 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    key,
    256,
  )
  return toBase64Url(new Uint8Array(bits))
}

function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false
  let difference = 0
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index)
  }
  return difference === 0
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
