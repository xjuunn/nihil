import type { ChatPayload } from './ChatMessage'
import type { ChatRoom, Participant } from './Room'

export type ConnectionStatus = 'connecting' | 'waiting' | 'connected' | 'error'

export type ChatErrorCode =
  | 'relay-failed'
  | 'peer-connect-failed'
  | 'identity-failed'
  | 'room-full'
  | 'decrypt-failed'
  | 'encryption-failed'
  | 'password-required'
  | 'invalid-room'
  | 'join-failed'
  | 'send-failed'
  | 'unknown'

export interface ChatError {
  readonly code: ChatErrorCode
  readonly message?: string
}

export interface ChatTransportHandlers {
  onMessage(payload: ChatPayload): void
  onParticipantsChange(participants: readonly Participant[]): void
  onError(error: ChatError): void
  onTyping?(participantId: string, typing: boolean): void
  onReadReceipt?(participantId: string, messageId: string): void
}

export interface ChatTransport {
  join(room: ChatRoom, handlers: ChatTransportHandlers): Promise<void>
  send(payload: ChatPayload): Promise<void>
  leave(): Promise<void>
}
