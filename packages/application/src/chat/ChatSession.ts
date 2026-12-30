import {
  createChatMessage,
  createDefaultDisplayName,
  normalizeDisplayName,
  normalizeMessageText,
  parseChatControlMessage,
  parseChatPayload,
  parseRoomSettings,
  type ChatControlMessage,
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
  type RoomConfigPort,
  type RoomLock,
  type RoomSettings,
} from '@nihil/domain'

export interface ChatState {
  readonly status: ConnectionStatus
  readonly roomId: string
  readonly roomKind: RoomKind
  readonly connection: ChatConnectionInfo
  readonly participants: readonly Participant[]
  readonly messages: readonly ChatMessage[]
  readonly settings: RoomSettings
  readonly error: ChatError | null
  readonly lock: RoomLock | null
  readonly locked: boolean
  readonly maxParticipants?: number
}

export interface ChatSessionOptions {
  readonly createId?: () => string
  readonly now?: () => number
  readonly leaveGraceMs?: number
  readonly persistDisplayName?: (displayName: string) => void
  readonly configStore?: RoomConfigPort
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
  private readonly persistDisplayName?: (displayName: string) => void
  private readonly configStore?: RoomConfigPort
  private started = false
  private joined = false
  private disposed = false
  private settingsVersion = 0
  private settingsUpdatedBy: string | undefined
  private readonly announcedParticipantNames = new Set<string>()
  private readonly knownPeerNames = new Map<string, string>()
  private readonly pendingLeaveRollbacks = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; messageId: string }
  >()
  private readonly expiryTimers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(
    private readonly transport: ChatTransport,
    private room: ChatRoom,
    options: ChatSessionOptions = {},
  ) {
    this.createId = options.createId ?? (() => crypto.randomUUID())
    this.now = options.now ?? (() => Date.now())
    this.leaveGraceMs = options.leaveGraceMs ?? DEFAULT_LEAVE_GRACE_MS
    this.persistDisplayName = options.persistDisplayName
    this.configStore = options.configStore
    this.state = {
      status: 'connecting',
      roomId: room.id,
      roomKind: room.policy.kind,
      connection: { mode: 'p2p' },
      participants: [],
      messages: [],
      settings: {},
      error: null,
      lock: null,
      locked: false,
      ...(room.policy.maxParticipants !== undefined
        ? { maxParticipants: room.policy.maxParticipants }
        : {}),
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

    const config = await this.configStore?.load(this.room.id).catch(() => null)
    if (this.disposed) return

    if (config && !settingsEqual(this.state.settings, config.settings)) {
      this.update({ settings: config.settings })
    }

    const maxParticipants = config?.maxParticipants
    if (maxParticipants !== undefined && maxParticipants !== this.room.policy.maxParticipants) {
      this.room = {
        ...this.room,
        policy: { ...this.room.policy, maxParticipants },
      }
      this.update({ maxParticipants })
    }

    const lock = config?.lock ?? null
    if (lock) this.update({ lock })
    if (lock && !this.room.password) {
      this.update({ locked: true, status: 'locked' })
      this.appendSystemMessage('该房间已加密，请输入房间密码')
      return
    }

    await this.joinTransport()
  }

  async send(rawText: string): Promise<boolean> {
    if (this.state.status === 'locked') return this.submitPassword(rawText)
    if (this.state.status !== 'connected') return false

    const text = normalizeMessageText(rawText)
    if (!text) return false

    const self = this.state.participants.find((participant) => participant.isSelf)
    const payload: ChatPayload = {
      id: this.createId(),
      kind: 'text',
      text,
      sentAt: this.now(),
      ...(self
        ? {
            sender: {
              id: self.id,
              ...(self.displayName ? { displayName: self.displayName } : {}),
            },
          }
        : {}),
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

  markMessagesRead(messageIds: readonly string[]): void {
    if (this.disposed || messageIds.length === 0) return

    const requested = new Set(messageIds)
    const latestRequestedPeerIndex = this.state.messages.reduce((latest, message, index) => {
      if (!requested.has(message.id)) return latest
      if (message.author !== 'peer' || isSystemMessage(message)) return latest
      return index
    }, -1)

    const now = this.now()
    const burnAfterReadMs = this.state.settings.burnAfterReadMs
    let changed = false
    let peerChanged = false
    const messages = this.state.messages.map((message, index) => {
      if (message.status === 'read') return message

      const isRequestedSystem = requested.has(message.id) && isSystemMessage(message)
      const isPeerToRead =
        latestRequestedPeerIndex >= 0 &&
        index <= latestRequestedPeerIndex &&
        message.author === 'peer' &&
        !isSystemMessage(message)
      if (!isRequestedSystem && !isPeerToRead) return message

      changed = true
      if (isPeerToRead) peerChanged = true
      const updated: ChatMessage = { ...message, status: 'read' }
      return burnAfterReadMs !== undefined
        ? { ...updated, expiresAt: now + burnAfterReadMs }
        : updated
    })
    if (!changed) return

    const targetId =
      latestRequestedPeerIndex >= 0 ? this.state.messages[latestRequestedPeerIndex]?.id : undefined
    this.update({ messages })
    this.syncExpiryTimers(messages, now, false)
    if (peerChanged && targetId !== undefined) void this.sendReadReceipt(targetId)
  }

  async updateSettings(settings: RoomSettings): Promise<boolean> {
    if (this.disposed) return false

    const parsed = parseRoomSettings(settings)
    if (!parsed) return false
    if (settingsEqual(parsed, this.state.settings)) return true

    const version = this.settingsVersion + 1
    const updatedBy = this.selfParticipantId() ?? this.createId()
    this.applySettings(parsed, version, updatedBy, { announce: true })
    await this.sendSettingsControl().catch(() => undefined)
    return true
  }

  async updateDisplayName(rawDisplayName: string): Promise<boolean> {
    if (this.disposed) return false

    const displayName = normalizeDisplayName(rawDisplayName)
    if (!displayName) return false

    const self = this.state.participants.find((participant) => participant.isSelf)
    if (self?.displayName === displayName) return true

    this.persistDisplayName?.(displayName)
    if (self) this.updateParticipant(self.id, { displayName })
    this.appendSystemMessage(self ? `你已将名字改为 ${displayName}` : `显示名已修改为 ${displayName}`)

    const updateTransportDisplayName = this.transport.updateDisplayName
    if (this.joined && updateTransportDisplayName) {
      await updateTransportDisplayName.call(this.transport, displayName).catch(() => undefined)
    }
    return true
  }

  async disconnect(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.joined = false
    this.clearPendingLeaveRollbacks()
    this.clearExpiryTimers()
    this.announcedParticipantNames.clear()
    this.knownPeerNames.clear()
    this.listeners.clear()
    await this.transport.leave()
  }

  private async submitPassword(rawText: string): Promise<boolean> {
    const lock = this.state.lock
    const store = this.configStore
    const password = rawText.trim()
    if (!lock || !store || !password) return false

    const valid = await store.verifyPassword(this.room.id, lock, password).catch(() => false)
    if (!valid) {
      this.appendSystemMessage('密码错误，请重试')
      return false
    }

    this.room = { ...this.room, password }
    await this.unlockAndJoin()
    return true
  }

  private async unlockAndJoin(): Promise<void> {
    this.update({ locked: false, status: 'connecting', error: null })
    await this.joinTransport()
  }

  private async joinTransport(): Promise<void> {
    try {
      await this.transport.join(this.room, this.handlers)
      if (this.disposed) return
      this.joined = true
      this.syncConnectionInfo()
      this.appendSystemMessage('已就绪')
      this.syncParticipantNotifications(this.state.participants)
      if (this.state.status === 'connecting') {
        this.update({ status: this.hasPeer() ? 'connected' : 'waiting' })
      }
    } catch {
      if (this.disposed) return
      if (this.state.status === 'error' && this.state.error) return
      this.fail({ code: 'join-failed' })
    }
  }

  private readonly handlers: ChatTransportHandlers = {
    onMessage: (payload) => {
      if (this.disposed) return

      const parsed = parseChatPayload(payload)
      if (!parsed) return
      if (this.state.messages.some((message) => message.id === parsed.id)) return

      this.append(createChatMessage(parsed, 'peer', 'delivered'))
    },
    onControl: (message) => {
      if (this.disposed) return
      this.handleControlMessage(message)
    },
    onParticipantsChange: (participants) => {
      if (this.disposed) return
      if (this.state.status === 'locked') return

      const previousPeerIds = new Set(
        this.state.participants
          .filter((participant) => !participant.isSelf)
          .map((participant) => participant.id),
      )
      const next = participants.map((participant) => ({ ...participant }))
      const nextPeerIds = new Set(
        next.filter((participant) => !participant.isSelf).map((participant) => participant.id),
      )
      const peerSessionEnded =
        previousPeerIds.size > 0 &&
        ![...previousPeerIds].some((participantId) => nextPeerIds.has(participantId))

      if (nextPeerIds.size > 0) {
        this.update({ participants: next, status: 'connected', error: null })
      } else {
        this.update({
          participants: next,
          status: this.state.status === 'error' ? 'error' : 'waiting',
        })
      }

      if (peerSessionEnded) this.removeUnreadSelfMessages()
      this.syncConnectionInfo()
      if (this.joined) {
        this.syncParticipantNotifications(next)
        if (this.settingsVersion > 0 && next.some((participant) => !participant.isSelf)) {
          void this.sendSettingsControl({ silent: true }).catch(() => undefined)
        }
      }
    },
    onError: (error) => {
      if (this.disposed) return
      if (this.state.status === 'locked') return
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

  private handleControlMessage(message: ChatControlMessage): void {
    const parsed = parseChatControlMessage(message)
    if (!parsed) return

    if (parsed.type === 'room-settings') {
      if (!this.shouldAdoptSettings(parsed.version, parsed.updatedBy)) return
      this.applySettings(parsed.settings, parsed.version, parsed.updatedBy, {
        announce: !parsed.silent,
      })
      return
    }

    if (parsed.type === 'read-receipt') {
      this.applyReadReceipt(parsed.readerId, parsed.messageId)
    }
  }

  private applyReadReceipt(readerId: string, messageId: string): void {
    const selfId = this.selfParticipantId()
    if (selfId !== undefined && readerId === selfId) return

    const now = this.now()
    const burnAfterReadMs = this.state.settings.burnAfterReadMs
    const targetIndex = this.state.messages.findIndex((message) => message.id === messageId)
    let messagesChanged = false
    const messages = this.state.messages.map((message, index) => {
      if (targetIndex < 0 || index > targetIndex) return message
      if (message.author !== 'self' || message.kind === 'system') return message
      if (message.status === 'read') return message

      messagesChanged = true
      const updated: ChatMessage = { ...message, status: 'read' }
      return burnAfterReadMs !== undefined
        ? { ...updated, expiresAt: now + burnAfterReadMs }
        : updated
    })

    let participantsChanged = false
    const participants = this.state.participants.map((participant) => {
      if (participant.id !== readerId) return participant
      if (participant.lastReadMessageId === messageId) return participant

      participantsChanged = true
      return { ...participant, lastReadMessageId: messageId }
    })

    if (!messagesChanged && !participantsChanged) return
    this.update({
      ...(messagesChanged ? { messages } : {}),
      ...(participantsChanged ? { participants } : {}),
    })
    if (messagesChanged) this.syncExpiryTimers(messages, now, false)
  }

  private shouldAdoptSettings(version: number, updatedBy?: string): boolean {
    if (version > this.settingsVersion) return true
    if (version < this.settingsVersion) return false
    const incoming = updatedBy ?? ''
    const local = this.settingsUpdatedBy ?? ''
    return incoming > local
  }

  private applySettings(
    settings: RoomSettings,
    version: number,
    updatedBy?: string,
    options: { announce?: boolean } = {},
  ): void {
    const now = this.now()
    const previousSettings = this.state.settings
    const burnChanged = previousSettings.burnAfterReadMs !== settings.burnAfterReadMs
    const messages = burnChanged
      ? this.reconcileMessages(now, settings)
      : this.filterAndLimitMessages([...this.state.messages], now, settings)

    this.settingsVersion = version
    this.settingsUpdatedBy = updatedBy
    this.update({ settings, messages })
    this.syncExpiryTimers(messages, now, burnChanged)

    if (options.announce) {
      for (const notice of describeSettingsChange(previousSettings, settings)) {
        this.appendSystemMessage(notice)
      }
    }
  }

  private async sendSettingsControl(options: { silent?: boolean } = {}): Promise<void> {
    const sendControl = this.transport.sendControl
    if (!sendControl || this.settingsVersion <= 0) return

    const message: ChatControlMessage = {
      type: 'room-settings',
      settings: this.state.settings,
      version: this.settingsVersion,
      ...(this.settingsUpdatedBy !== undefined ? { updatedBy: this.settingsUpdatedBy } : {}),
      ...(options.silent ? { silent: true } : {}),
    }
    await sendControl.call(this.transport, message)
  }

  private selfParticipantId(): string | undefined {
    return this.state.participants.find((participant) => participant.isSelf)?.id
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

  private appendSystemMessage(text: string): string {
    const payload: ChatPayload = {
      id: this.createId(),
      kind: 'system',
      text,
      sentAt: this.now(),
    }

    this.append(createChatMessage(payload, 'system', 'delivered'))
    return payload.id
  }

  private syncParticipantNotifications(participants: readonly Participant[]): void {
    const currentPeers = new Map<string, string>()
    const currentNames = new Set<string>()
    for (const participant of participants) {
      if (participant.isSelf) continue
      const name = this.participantName(participant)
      currentPeers.set(participant.id, name)
      currentNames.add(name)
    }

    for (const [id, name] of currentPeers) {
      const previousName = this.knownPeerNames.get(id)
      if (!previousName || previousName === name) continue

      if (this.announcedParticipantNames.delete(previousName)) {
        this.announcedParticipantNames.add(name)
      }
      const pending = this.pendingLeaveRollbacks.get(previousName)
      if (pending) {
        clearTimeout(pending.timer)
        this.pendingLeaveRollbacks.delete(previousName)
        this.removeMessage(pending.messageId)
      }
      this.appendSystemMessage(`${previousName} 改名为 ${name}`)
    }

    this.knownPeerNames.clear()
    for (const [id, name] of currentPeers) this.knownPeerNames.set(id, name)

    for (const [name, pending] of this.pendingLeaveRollbacks) {
      if (!currentNames.has(name)) continue
      clearTimeout(pending.timer)
      this.pendingLeaveRollbacks.delete(name)
      this.removeMessage(pending.messageId)
    }

    for (const name of currentNames) {
      if (this.announcedParticipantNames.has(name)) continue
      this.announcedParticipantNames.add(name)
      this.appendSystemMessage(`${name} 加入了房间`)
    }

    for (const name of [...this.announcedParticipantNames]) {
      if (currentNames.has(name) || this.pendingLeaveRollbacks.has(name)) continue
      this.scheduleLeaveNotification(name)
    }
  }

  private scheduleLeaveNotification(name: string): void {
    const messageId = this.appendSystemMessage(`${name} 离开了房间`)
    const timer = setTimeout(() => {
      this.pendingLeaveRollbacks.delete(name)
      if (this.disposed || !this.joined) return
      this.announcedParticipantNames.delete(name)
    }, this.leaveGraceMs)

    this.pendingLeaveRollbacks.set(name, { timer, messageId })
  }

  private clearPendingLeaveRollbacks(): void {
    for (const pending of this.pendingLeaveRollbacks.values()) clearTimeout(pending.timer)
    this.pendingLeaveRollbacks.clear()
  }

  private participantName(participant: Participant): string {
    return participant.displayName?.trim() || createDefaultDisplayName(participant.id)
  }

  private append(message: ChatMessage): void {
    const now = this.now()
    const nextMessage = this.applyMessageExpiry(message, now, true, this.state.settings)
    const messages = this.filterAndLimitMessages(
      [...this.state.messages, nextMessage],
      now,
      this.state.settings,
    )

    this.update({ messages })
    this.syncExpiryTimers(messages, now, false)
  }

  private async sendReadReceipt(messageId: string): Promise<void> {
    if (this.disposed) return
    const sendControl = this.transport.sendControl
    const readerId = this.selfParticipantId()
    if (!sendControl || !readerId) return

    const message: ChatControlMessage = { type: 'read-receipt', readerId, messageId }
    await sendControl.call(this.transport, message).catch(() => undefined)
  }

  private reconcileMessages(now: number, settings: RoomSettings): ChatMessage[] {
    const updated = this.state.messages.map((message) =>
      this.applyMessageExpiry(message, now, false, settings),
    )
    return this.filterAndLimitMessages(updated, now, settings)
  }

  private applyMessageExpiry(
    message: ChatMessage,
    now: number,
    isNew: boolean,
    settings: RoomSettings,
  ): ChatMessage {
    const burnAfterReadMs = settings.burnAfterReadMs
    if (burnAfterReadMs !== undefined) {
      if (!isMessageReadForBurn(message)) {
        return message.expiresAt === undefined ? message : { ...message, expiresAt: undefined }
      }
      return { ...message, expiresAt: now + burnAfterReadMs }
    }

    const ttlMs = this.room.policy.retention?.ttlMs
    if (ttlMs !== undefined) {
      return { ...message, expiresAt: (isNew ? now : message.sentAt) + ttlMs }
    }

    if (!isNew && message.expiresAt !== undefined) {
      return { ...message, expiresAt: undefined }
    }
    return message
  }

  private filterAndLimitMessages(
    messages: readonly ChatMessage[],
    now: number,
    settings: RoomSettings,
  ): ChatMessage[] {
    const retention = this.room.policy.retention
    const filtered = messages.filter(
      (message) => message.expiresAt === undefined || message.expiresAt > now,
    )
    const maxMessages = settings.maxMessages ?? retention?.maxMessages
    if (maxMessages === undefined) return filtered

    const limit = Math.max(0, maxMessages)
    return limit === 0 ? [] : filtered.slice(-limit)
  }

  private syncExpiryTimers(
    messages: readonly ChatMessage[],
    now: number,
    resetAll: boolean,
  ): void {
    if (resetAll) this.clearExpiryTimers()

    const activeIds = new Set(messages.map((message) => message.id))
    for (const [id, timer] of this.expiryTimers) {
      if (activeIds.has(id)) continue
      clearTimeout(timer)
      this.expiryTimers.delete(id)
    }

    for (const message of messages) {
      if (message.expiresAt === undefined) {
        const timer = this.expiryTimers.get(message.id)
        if (timer !== undefined) {
          clearTimeout(timer)
          this.expiryTimers.delete(message.id)
        }
        continue
      }
      if (this.expiryTimers.has(message.id)) continue
      this.scheduleExpiry(message, now)
    }
  }

  private scheduleExpiry(message: ChatMessage, now: number): void {
    const expiresAt = message.expiresAt
    if (expiresAt === undefined) return

    const timer = setTimeout(() => {
      this.expiryTimers.delete(message.id)
      if (this.disposed) return
      this.removeMessage(message.id)
    }, Math.max(0, expiresAt - now))

    this.expiryTimers.set(message.id, timer)
  }

  private clearExpiryTimers(): void {
    for (const timer of this.expiryTimers.values()) clearTimeout(timer)
    this.expiryTimers.clear()
  }

  private removeUnreadSelfMessages(): void {
    const messages = this.state.messages.filter(
      (message) =>
        message.author !== 'self' ||
        isSystemMessage(message) ||
        !isPendingSelfStatus(message.status),
    )
    if (messages.length === this.state.messages.length) return

    this.update({ messages })
    this.syncExpiryTimers(messages, this.now(), false)
  }

  private removeMessage(id: string): void {
    const timer = this.expiryTimers.get(id)
    if (timer !== undefined) {
      clearTimeout(timer)
      this.expiryTimers.delete(id)
    }
    const messages = this.state.messages.filter((message) => message.id !== id)
    if (messages.length === this.state.messages.length) return
    this.update({ messages })
  }

  private updateMessageStatus(id: string, status: MessageDeliveryStatus): void {
    let changed = false
    const messages = this.state.messages.map((message) => {
      if (message.id !== id) return message
      if (message.status === 'read') return message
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

function describeSettingsChange(previous: RoomSettings, next: RoomSettings): string[] {
  const notices: string[] = []

  if (previous.burnAfterReadMs !== next.burnAfterReadMs) {
    if (next.burnAfterReadMs === undefined) {
      notices.push('阅后即焚已关闭')
    } else if (previous.burnAfterReadMs === undefined) {
      notices.push(`阅后即焚已开启（阅读后 ${next.burnAfterReadMs / 1000} 秒）`)
    } else {
      notices.push(`阅后即焚已调整为阅读后 ${next.burnAfterReadMs / 1000} 秒`)
    }
  }

  if (previous.maxMessages !== next.maxMessages) {
    if (next.maxMessages === undefined) {
      notices.push('消息数量已设为不限制')
    } else if (previous.maxMessages === undefined) {
      notices.push(`消息数量已设为最后 ${next.maxMessages} 条`)
    } else {
      notices.push(`消息数量已调整为最后 ${next.maxMessages} 条`)
    }
  }

  return notices
}

function settingsEqual(a: RoomSettings, b: RoomSettings): boolean {
  return a.burnAfterReadMs === b.burnAfterReadMs && a.maxMessages === b.maxMessages
}

function isMessageReadForBurn(message: ChatMessage): boolean {
  return message.status === 'read'
}

function isPendingSelfStatus(status: MessageDeliveryStatus): boolean {
  return status === 'sending' || status === 'sent' || status === 'delivered'
}

function isSystemMessage(message: ChatMessage): boolean {
  return message.kind === 'system' || message.author === 'system'
}
