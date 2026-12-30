import type { RoomLock } from './RoomLock'
import type { RoomSettings } from './RoomSettings'

export const MIN_ROOM_PARTICIPANTS = 2
export const MAX_ROOM_PARTICIPANTS = 10

export interface RoomConfigSnapshot {
  readonly lock: RoomLock | null
  readonly settings: RoomSettings
  readonly maxParticipants?: number
}

export interface RoomConfigInput {
  readonly password?: string
  readonly settings: RoomSettings
  readonly maxParticipants?: number
}

export interface RoomConfigPort {
  load(roomId: string): Promise<RoomConfigSnapshot>
  create(roomId: string, input: RoomConfigInput): Promise<RoomConfigSnapshot>
  verifyPassword(roomId: string, lock: RoomLock, password: string): Promise<boolean>
}

export function parseRoomMaxParticipants(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null
  if (value < MIN_ROOM_PARTICIPANTS || value > MAX_ROOM_PARTICIPANTS) return null
  return value
}
