export const MAX_MESSAGE_LENGTH = 2000

export type MessageAuthor = 'self' | 'peer'

export interface ChatMessage {
  readonly id: string
  readonly author: MessageAuthor
  readonly text: string
  readonly sentAt: number
}

export interface ChatPayload {
  text: string
}

export function normalizeMessageText(value: unknown): string | null {
  if (typeof value !== 'string') return null

  const text = value.trim()
  if (!text) return null

  return text.slice(0, MAX_MESSAGE_LENGTH)
}

export function parseChatPayload(value: unknown): ChatPayload | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null

  const text = normalizeMessageText((value as { text?: unknown }).text)
  return text ? { text } : null
}
