export type RoomKind = 'private' | 'group'

export type ParticipantPresence = 'online' | 'away' | 'offline'

export interface Participant {
  readonly id: string
  readonly displayName?: string
  readonly isSelf?: boolean
  readonly presence?: ParticipantPresence
  readonly typing?: boolean
  readonly lastReadMessageId?: string
}

export interface MessageRetentionPolicy {
  readonly maxMessages?: number
  readonly ttlMs?: number
}

export interface RoomPolicy {
  readonly kind: RoomKind
  readonly maxParticipants?: number
  readonly passwordRequired?: boolean
  readonly retention?: MessageRetentionPolicy
}

export interface ChatRoom {
  readonly id: string
  readonly policy: RoomPolicy
  readonly password?: string
}

export const PRIVATE_ROOM_POLICY: RoomPolicy = {
  kind: 'private',
  maxParticipants: 2,
}

export function createPrivateRoom(id: string, password?: string): ChatRoom {
  return { id, policy: PRIVATE_ROOM_POLICY, password }
}

export function createGroupRoom(id: string, policy: Omit<RoomPolicy, 'kind'> = {}): ChatRoom {
  return { id, policy: { kind: 'group', ...policy } }
}
