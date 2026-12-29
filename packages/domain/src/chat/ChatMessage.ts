import { MAX_DISPLAY_NAME_LENGTH } from './DisplayName'

export const MAX_MESSAGE_LENGTH = 2000
export const MAX_MESSAGE_ID_LENGTH = 128

export type MessageAuthor = 'self' | 'peer' | 'system'

export type MessageKind = 'text' | 'image' | 'video' | 'audio' | 'file' | 'sticker' | 'system'

export type MessageDeliveryStatus = 'sending' | 'sent' | 'delivered' | 'read' | 'failed' | 'recalled'

export interface MessageSender {
  readonly id: string
  readonly displayName?: string
}

export interface MessageAttachment {
  readonly id: string
  readonly kind: Exclude<MessageKind, 'text' | 'system'>
  readonly name?: string
  readonly mimeType?: string
  readonly size?: number
  readonly durationMs?: number
  readonly width?: number
  readonly height?: number
  readonly thumbnail?: string
}

export interface MessageReply {
  readonly messageId: string
  readonly senderName?: string
  readonly preview?: string
}

export interface ChatMessage {
  readonly id: string
  readonly author: MessageAuthor
  readonly sender?: MessageSender
  readonly kind: MessageKind
  readonly text?: string
  readonly attachment?: MessageAttachment
  readonly replyTo?: MessageReply
  readonly sentAt: number
  readonly expiresAt?: number
  readonly status: MessageDeliveryStatus
  readonly recalledAt?: number
}

export interface ChatPayload {
  id: string
  kind: MessageKind
  text?: string
  attachment?: MessageAttachment
  replyTo?: MessageReply
  sentAt: number
  expiresAt?: number
  sender?: MessageSender
}

const MESSAGE_KINDS: readonly MessageKind[] = [
  'text',
  'image',
  'video',
  'audio',
  'file',
  'sticker',
  'system',
]

const ATTACHMENT_KINDS: readonly Exclude<MessageKind, 'text' | 'system'>[] = [
  'image',
  'video',
  'audio',
  'file',
  'sticker',
]

export function normalizeMessageText(value: unknown): string | null {
  if (typeof value !== 'string') return null

  const text = value.trim()
  if (!text) return null

  return text.slice(0, MAX_MESSAGE_LENGTH)
}

export function createChatMessage(
  payload: ChatPayload,
  author: MessageAuthor,
  status: MessageDeliveryStatus = 'sent',
): ChatMessage {
  return { ...payload, author, status }
}

export function parseChatPayload(value: unknown): ChatPayload | null {
  if (!isRecord(value)) return null

  const id = parseId(value.id)
  const kind = parseMessageKind(value.kind)
  if (!id || !kind) return null

  const text = normalizeMessageText(value.text)
  const attachment = parseAttachment(value.attachment)
  const replyTo = parseReply(value.replyTo)
  const sender = parseSender(value.sender)

  if (kind === 'text' && !text) return null
  if (kind === 'system' && !text) return null
  if (kind !== 'text' && kind !== 'system' && !attachment) return null

  const sentAt =
    typeof value.sentAt === 'number' && Number.isFinite(value.sentAt) ? value.sentAt : Date.now()
  const expiresAt =
    typeof value.expiresAt === 'number' && Number.isFinite(value.expiresAt)
      ? value.expiresAt
      : undefined

  return {
    id,
    kind,
    text: text ?? undefined,
    attachment,
    replyTo,
    sentAt,
    expiresAt,
    sender,
  }
}

function parseId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  if (!value || value.length > MAX_MESSAGE_ID_LENGTH) return null
  return value
}

function parseMessageKind(value: unknown): MessageKind | null {
  if (typeof value !== 'string') return null
  return MESSAGE_KINDS.includes(value as MessageKind) ? (value as MessageKind) : null
}

function parseAttachment(value: unknown): MessageAttachment | undefined {
  if (!isRecord(value)) return undefined

  const id = parseId(value.id)
  if (!id) return undefined

  const kind =
    typeof value.kind === 'string' &&
    ATTACHMENT_KINDS.includes(value.kind as MessageAttachment['kind'])
      ? (value.kind as MessageAttachment['kind'])
      : null
  if (!kind) return undefined

  return {
    id,
    kind,
    name: parseOptionalString(value.name, 255),
    mimeType: parseOptionalString(value.mimeType, 128),
    size: parseOptionalNumber(value.size),
    durationMs: parseOptionalNumber(value.durationMs),
    width: parseOptionalNumber(value.width),
    height: parseOptionalNumber(value.height),
    thumbnail: parseOptionalString(value.thumbnail, 512),
  }
}

function parseReply(value: unknown): MessageReply | undefined {
  if (!isRecord(value)) return undefined

  const messageId = parseId(value.messageId)
  if (!messageId) return undefined

  return {
    messageId,
    senderName: parseOptionalString(value.senderName, MAX_DISPLAY_NAME_LENGTH),
    preview: parseOptionalString(value.preview, 200),
  }
}

function parseSender(value: unknown): MessageSender | undefined {
  if (!isRecord(value)) return undefined

  const id = parseId(value.id)
  if (!id) return undefined

  return {
    id,
    displayName: parseOptionalString(value.displayName, MAX_DISPLAY_NAME_LENGTH),
  }
}

function parseOptionalString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  return trimmed.slice(0, maxLength)
}

function parseOptionalNumber(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
