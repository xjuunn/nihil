import {
  parseRoomLock,
  parseRoomMaxParticipants,
  parseRoomSettings,
  type RoomConfigInput,
  type RoomConfigPort,
  type RoomConfigSnapshot,
  type RoomLock,
} from '@nihil/domain'
import { fromBase64Url, toBase64Url } from '../crypto/base64url'
import { deriveRelayRoomId } from './RelayRoom'

const DEFAULT_ENDPOINT = '/api/relay'
const SALT_LENGTH = 16
const PBKDF2_ITERATIONS = 150_000
const encoder = new TextEncoder()

export interface RelayRoomConfigClientOptions {
  readonly endpoint?: string
  readonly fetcher?: typeof fetch
}

export class RelayRoomConfigClient implements RoomConfigPort {
  private readonly endpoint: string
  private readonly fetcher: typeof fetch

  constructor(options: RelayRoomConfigClientOptions = {}) {
    this.endpoint = options.endpoint ?? DEFAULT_ENDPOINT
    this.fetcher = options.fetcher ?? ((input, init) => fetch(input, init))
  }

  async load(roomId: string): Promise<RoomConfigSnapshot> {
    const room = await deriveRelayRoomId(roomId)
    const url = new URL(this.endpoint, window.location.href)
    url.searchParams.set('room', room)
    const response = await this.fetcher(url.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
    })
    if (!response.ok) throw new Error('room config lookup failed')

    const body: unknown = await response.json()
    if (!isRecord(body)) return { lock: null, settings: {} }

    const lock = body.locked === true ? parseRoomLock(body.lock) : null
    const settings = parseRoomSettings(body.settings) ?? {}
    const maxParticipants = parseRoomMaxParticipants(body.maxParticipants) ?? undefined
    return {
      lock,
      settings,
      ...(maxParticipants !== undefined ? { maxParticipants } : {}),
    }
  }

  async create(roomId: string, input: RoomConfigInput): Promise<RoomConfigSnapshot> {
    const room = await deriveRelayRoomId(roomId)
    const settings = parseRoomSettings(input.settings)
    if (!settings) throw new Error('invalid room settings')

    const password = input.password?.trim()
    const lock = password ? await createLock(roomId, password) : null
    const maxParticipants = parseRoomMaxParticipants(input.maxParticipants) ?? undefined

    const response = await this.fetcher(this.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'set-room-config',
        room,
        settings,
        ...(lock ? { lock } : {}),
        ...(maxParticipants !== undefined ? { maxParticipants } : {}),
      }),
    })
    if (!response.ok) throw new Error('room config create failed')

    return {
      lock,
      settings,
      ...(maxParticipants !== undefined ? { maxParticipants } : {}),
    }
  }

  async verifyPassword(roomId: string, lock: RoomLock, password: string): Promise<boolean> {
    const salt = fromBase64Url(lock.salt)
    if (!salt) return false
    const verifier = await deriveVerifier(roomId, password, salt)
    return constantTimeEqual(verifier, lock.verifier)
  }
}

async function createLock(roomId: string, password: string): Promise<RoomLock> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_LENGTH))
  const verifier = await deriveVerifier(roomId, password, salt)
  return {
    salt: toBase64Url(salt),
    verifier,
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
