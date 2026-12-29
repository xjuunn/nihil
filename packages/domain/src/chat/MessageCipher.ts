import type { ChatPayload } from './ChatMessage'
import type { ChatControlMessage } from './RoomControl'

export interface CipherContext {
  readonly roomId: string
  readonly password?: string
}

export interface MessageCipher {
  encrypt(payload: ChatPayload, context: CipherContext): Promise<string>
  decrypt(serialized: string, context: CipherContext): Promise<ChatPayload | null>
  encryptControl?(message: ChatControlMessage, context: CipherContext): Promise<string>
  decryptControl?(serialized: string, context: CipherContext): Promise<ChatControlMessage | null>
}
