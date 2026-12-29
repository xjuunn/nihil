import {
  createChatMessage,
  createDefaultDisplayName,
  normalizeMessageText,
  parseChatPayload,
  type ChatConnectionInfo,
  type ChatError,
  type ChatErrorCode,
  type ChatMessage,
  type ChatPayload,
  type ChatRoom,
  type ChatTransport,
  type ChatTransportHandlers,
  type ConnectionStatus,
  type MessageDeliveryStatus,
  type Participant,
  type RoomKind,
} from '@nihil/domain'

export interface ChatState {
  readonly status: ConnectionStatus
  readonly roomId: string
  readonly roomKind: RoomKind
  readonly connection: ChatConnectionInfo
  readonly participants: readonly Participant[]
  readonly messages: readonly ChatMessage[]
  readonly error: ChatError | null
}

export interface ChatSessionOptions {
  readonly createId?: () => string
  readonly now?: () => number
  readonly leaveGraceMs?: number
}

type ChatStateListener = (state: ChatState) => void

const DEFAULT_LEAVE_GRACE_MS = 8_000

const FATAL_ERROR_CODES: ReadonlySet<ChatErrorCode> = new Set([
  'decrypt-failed',
  'encryption-failed',
  'room-full',
  'password-required',
  'invalid-room',
])

export class ChatSession {
  private state: ChatState
  private readonly listeners = new Set<ChatStateListener>()
  private readonly createId: () => string
  private readonly now: () => number
  private readonly leaveGraceMs: number
  private started = false
  private joined = false
  private disposed = false
  private readonly announcedParticipantNames = new Set<string>()
  private readonly pendingLeaveTimers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(
    private readonly transport: ChatTransport,
    private readonly room: ChatRoom,
    options: ChatSessionOptions = {},
  ) {
    this.createId = options.createId ?? (() => crypto.randomUUID())
    this.now = options.now ?? (() => Date.now())
    this.leaveGraceMs = options.leaveGraceMs ?? DEFAULT_LEAVE_GRACE_MS
    this.state = {
      status: 'connecting',
      roomId: room.id,
      roomKind: room.policy.kind,
      connection: { mode: 'p2p' },
      participants: [],
      messages: [],
      error: null,
    }
  }

  readonly getState = (): ChatState => this.state

  readonly subscribe = (listener: ChatStateListener): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  async connect(): Promise<void> {
    if (this.started || this.disposed) return
    this.started = true
    this.update({ status: 'connecting', error: null })

    try {
      await this.transport.join(this.room, this.handlers)
      if (this.disposed) return
      this.joined = true
      this.syncConnectionInfo()
      this.appendSystemMessage('你加入了房间')
      this.syncParticipantNotifications(this.state.participants)
      if (this.state.status === 'connecting') {
        this.update({ status: this.hasPeer() ? 'connected' : 'waiting' })
      }
    } catch {
      if (this.disposed) return
      this.fail({ code: 'join-failed' })
    }
  }

  async send(rawText: string): Promise<boolean> {
    if (this.state.status !== 'connected') return false

    const text = normalizeMessageText(rawText)
    if (!text) return false

    const self = this.state.participants.find((participant) => participant.isSelf)
    const payload: ChatPayload = {
      id: this.createId(),
      kind: 'text',
      text,
      sentAt: this.now(),
      ...(self ? { sender: { id: self.id } } : {}),
    }

    this.append(createChatMessage(payload, 'self', 'sending'))

    try {
      await this.transport.send(payload)
      this.updateMessageStatus(payload.id, 'sent')
      return true
    } catch {
      this.updateMessageStatus(payload.id, 'failed')
      this.fail({ code: 'send-failed' })
      return false
    }
  }

  async disconnect(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.joined = false
    this.clearPendingLeaveTimers()
    this.announcedParticipantNames.clear()
    this.listeners.clear()
    await this.transport.leave()
  }

  private readonly handlers: ChatTransportHandlers = {
    onMessage: (payload) => {
      if (this.disposed) return

      const parsed = parseChatPayload(payload)
      if (!parsed) return
      if (this.state.messages.some((message) => message.id === parsed.id)) return

      this.append(createChatMessage(parsed, 'peer', 'delivered'))
    },
    onParticipantsChange: (participants) => {
      if (this.disposed) return

      const next = participants.map((participant) => ({ ...participant }))

      if (next.some((participant) => !participant.isSelf)) {
        this.update({ participants: next, status: 'connected', error: null })
      } else {
        this.update({
          participants: next,
          status: this.state.status === 'error' ? 'error' : 'waiting',
        })
      }

      this.syncConnectionInfo()
      if (this.joined) this.syncParticipantNotifications(next)
    },
    onError: (error) => {
      if (this.disposed) return
      if (this.hasPeer() && !FATAL_ERROR_CODES.has(error.code)) return
      this.fail(error)
    },
    onTyping: (participantId, typing) => {
      if (this.disposed) return
      this.updateParticipant(participantId, { typing })
    },
    onReadReceipt: (participantId, messageId) => {
      if (this.disposed) return
      this.updateParticipant(participantId, { lastReadMessageId: messageId })
    },
  }

  private syncConnectionInfo(): void {
    const info = this.transport.getConnectionInfo?.()
    if (!info) return
    if (info.mode === this.state.connection.mode && info.relayUrl === this.state.connection.relayUrl) {
      return
    }
    this.update({ connection: info })
  }

  private hasPeer(): boolean {
    return this.state.participants.some((participant) => !participant.isSelf)
  }

  private appendSystemMessage(text: string): void {
    const payload: ChatPayload = {
      id: this.createId(),
      kind: 'system',
      text,
      sentAt: this.now(),
    }

    this.append(createChatMessage(payload, 'system', 'delivered'))
  }

  private syncParticipantNotifications(participants: readonly Participant[]): void {
    const currentNames = new Set<string>()
    for (const participant of participants) {
      if (participant.isSelf) continue
      currentNames.add(this.participantName(participant))
    }

    for (const [name, timer] of this.pendingLeaveTimers) {
      if (!currentNames.has(name)) continue
      clearTimeout(timer)
      this.pendingLeaveTimers.delete(name)
    }

    for (const name of currentNames) {
      if (this.announcedParticipantNames.has(name)) continue
      this.announcedParticipantNames.add(name)
      this.appendSystemMessage(`${name} 加入了房间`)
    }

    for (const name of [...this.announcedParticipantNames]) {
      if (currentNames.has(name) || this.pendingLeaveTimers.has(name)) continue
      this.scheduleLeaveNotification(name)
    }
  }

  private scheduleLeaveNotification(name: string): void {
    const timer = setTimeout(() => {
      this.pendingLeaveTimers.delete(name)
      if (this.disposed || !this.joined) return
      if (!this.announcedParticipantNames.delete(name)) return

      this.appendSystemMessage(`${name} 离开了房间`)
    }, this.leaveGraceMs)

    this.pendingLeaveTimers.set(name, timer)
  }

  private clearPendingLeaveTimers(): void {
    for (const timer of this.pendingLeaveTimers.values()) clearTimeout(timer)
    this.pendingLeaveTimers.clear()
  }

  private participantName(participant: Participant): string {
    return participant.displayName?.trim() || createDefaultDisplayName(participant.id)
  }

  private append(message: ChatMessage): void {
    const retention = this.room.policy.retention
    const now = this.now()
    const expiresAt =
      retention?.ttlMs !== undefined ? now + retention.ttlMs : message.expiresAt
    const nextMessage = expiresAt !== undefined ? { ...message, expiresAt } : message

    let messages = [...this.state.messages, nextMessage]

    if (retention?.ttlMs !== undefined) {
      messages = messages.filter(
        (item) => item.expiresAt === undefined || item.expiresAt > now,
      )
    }

    if (retention?.maxMessages !== undefined) {
      const maxMessages = Math.max(0, retention.maxMessages)
      messages = maxMessages === 0 ? [] : messages.slice(-maxMessages)
    }

    this.update({ messages })
  }

  private updateMessageStatus(id: string, status: MessageDeliveryStatus): void {
    let changed = false
    const messages = this.state.messages.map((message) => {
      if (message.id !== id) return message
      changed = true
      return { ...message, status }
    })

    if (changed) this.update({ messages })
  }

  private updateParticipant(participantId: string, patch: Partial<Participant>): void {
    let changed = false
    const participants = this.state.participants.map((participant) => {
      if (participant.id !== participantId) return participant
      changed = true
      return { ...participant, ...patch }
    })

    if (changed) this.update({ participants })
  }

  private fail(error: ChatError): void {
    this.update({ status: 'error', error })
  }

  private update(partial: Partial<ChatState>): void {
    this.state = { ...this.state, ...partial }
    for (const listener of this.listeners) listener(this.state)
  }
}
