import { parseRoomLock, type RoomLock } from './RoomLock'
import { parseRoomSettingsUpdate, type RoomSettingsUpdate } from './RoomSettings'

export type ChatControlMessage =
  | { readonly type: 'room-lock'; readonly lock: RoomLock }
  | ({ readonly type: 'room-settings' } & RoomSettingsUpdate)

export function parseChatControlMessage(value: unknown): ChatControlMessage | null {
  if (!isRecord(value) || typeof value.type !== 'string') return null

  if (value.type === 'room-lock') {
    const lock = parseRoomLock(value.lock)
    if (!lock) return null
    return { type: 'room-lock', lock }
  }

  if (value.type === 'room-settings') {
    const update = parseRoomSettingsUpdate(value)
    if (!update) return null
    return { type: 'room-settings', ...update }
  }

  return null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
