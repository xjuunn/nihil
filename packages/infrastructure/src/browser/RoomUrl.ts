import { isRoomId } from '@nihil/domain'

const ROOM_PATH_PREFIX = '/room/'

export function roomPath(roomId: string): string {
  return `${ROOM_PATH_PREFIX}${encodeURIComponent(roomId)}`
}

export function readRoomIdFromPath(pathname: string): string | null {
  if (!pathname.startsWith(ROOM_PATH_PREFIX)) return null

  const raw = pathname.slice(ROOM_PATH_PREFIX.length).replace(/\/+$/, '')
  if (!raw || raw.includes('/')) return null

  let roomId: string
  try {
    roomId = decodeURIComponent(raw)
  } catch {
    return null
  }

  return isRoomId(roomId) ? roomId : null
}
