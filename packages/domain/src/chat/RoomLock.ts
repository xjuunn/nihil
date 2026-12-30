export const MAX_ROOM_PASSWORD_LENGTH = 128

export interface RoomLock {
  readonly salt: string
  readonly verifier: string
}

export function parseRoomLock(value: unknown): RoomLock | null {
  if (!isRecord(value)) return null

  const salt = typeof value.salt === 'string' ? value.salt : ''
  const verifier = typeof value.verifier === 'string' ? value.verifier : ''
  if (!isBase64Url(salt) || !isBase64Url(verifier)) return null
  if (salt.length > 128 || verifier.length > 128) return null

  return { salt, verifier }
}

function isBase64Url(value: string): boolean {
  return value.length > 0 && /^[A-Za-z0-9_-]+$/.test(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
