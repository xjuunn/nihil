import type { RoomLock } from './RoomLock'
import type { RoomSettings } from './RoomSettings'

export interface RoomConfigSnapshot {
  readonly lock: RoomLock | null
  readonly settings: RoomSettings
}

export interface RoomConfigInput {
  readonly password?: string
  readonly settings: RoomSettings
}

export interface RoomConfigPort {
  load(roomId: string): Promise<RoomConfigSnapshot>
  create(roomId: string, input: RoomConfigInput): Promise<RoomConfigSnapshot>
  verifyPassword(roomId: string, lock: RoomLock, password: string): Promise<boolean>
}
