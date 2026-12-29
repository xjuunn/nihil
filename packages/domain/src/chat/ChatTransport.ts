import type { ChatPayload } from './ChatMessage'

export type ConnectionStatus = 'connecting' | 'waiting' | 'connected' | 'error'

export interface ChatTransportHandlers {
  onMessage(payload: ChatPayload): void
  onPeerCountChange(count: number): void
  onError(message: string): void
}

export interface ChatTransport {
  join(roomId: string, handlers: ChatTransportHandlers): Promise<void>
  send(payload: ChatPayload): Promise<void>
  leave(): Promise<void>
}
