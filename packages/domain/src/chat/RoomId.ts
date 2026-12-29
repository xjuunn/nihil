export const ROOM_QUERY_PARAM = 'room'

const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/

export function createRoomId(): string {
  const bytes = new Uint8Array(12)
  crypto.getRandomValues(bytes)

  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)

  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function isRoomId(value: string | null): value is string {
  return value !== null && ROOM_ID_PATTERN.test(value)
}
