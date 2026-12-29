export const MAX_ROOM_PASSWORD_LENGTH = 128

export interface RoomLock {
  readonly salt: string
  readonly verifier: string
}

export interface RoomLockPort {
  get(roomId: string): Promise<RoomLock | null>
  set(roomId: string, lock: RoomLock): Promise<void>
  create(roomId: string, password: string): Promise<RoomLock>
  verify(roomId: string, lock: RoomLock, password: string): Promise<boolean>
}

export type ChatControlMessage = {
  readonly type: 'room-lock'
  readonly lock: RoomLock
}

export function parseRoomLock(value: unknown): RoomLock | null {
  if (!isRecord(value)) return null

  const salt = typeof value.salt === 'string' ? value.salt : ''
  const verifier = typeof value.verifier === 'string' ? value.verifier : ''
  if (!isBase64Url(salt) || !isBase64Url(verifier)) return null
  if (salt.length > 128 || verifier.length > 128) return null

  return { salt, verifier }
}

export function parseChatControlMessage(value: unknown): ChatControlMessage | null {
  if (!isRecord(value) || value.type !== 'room-lock') return null

  const lock = parseRoomLock(value.lock)
  if (!lock) return null
  return { type: 'room-lock', lock }
}

function isBase64Url(value: string): boolean {
  return value.length > 0 && /^[A-Za-z0-9_-]+$/.test(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
