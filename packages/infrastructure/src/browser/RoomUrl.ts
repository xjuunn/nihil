import { createRoomId, isRoomId, ROOM_QUERY_PARAM } from '@nihil/domain'

export function resolveRoomIdFromUrl(): string {
  const url = new URL(window.location.href)
  const current = url.searchParams.get(ROOM_QUERY_PARAM)
  const roomId = isRoomId(current) ? current : createRoomId()

  if (current !== roomId) {
    url.searchParams.set(ROOM_QUERY_PARAM, roomId)
    window.history.replaceState(window.history.state, '', url.toString())
  }

  return roomId
}
