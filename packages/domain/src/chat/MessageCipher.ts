import type { ChatPayload } from './ChatMessage'

export interface CipherContext {
  readonly roomId: string
  readonly password?: string
}

export interface MessageCipher {
  encrypt(payload: ChatPayload, context: CipherContext): Promise<string>
  decrypt(serialized: string, context: CipherContext): Promise<ChatPayload | null>
}
