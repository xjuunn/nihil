import {
  joinRoom,
  type MessageAction,
  type Room,
  type RoomError,
  type Unsubscribe,
} from 'trystero'
import {
  createDefaultDisplayName,
  normalizeDisplayName,
  parseChatControlMessage,
  type ChatControlMessage,
  type ChatError,
  type ChatPayload,
  type ChatRoom,
  type ChatTransport,
  type ChatTransportHandlers,
  type MessageCipher,
  type Participant,
} from '@nihil/domain'
import type { CipherContext } from '@nihil/domain'

const APP_ID = 'nihil.app/chat'
const MESSAGE_ACTION = 'message'
const CONTROL_ACTION = 'control'
const PRESENCE_ACTION = 'presence'
const PRESENCE_FALLBACK_MS = 2_000
const RELAY_URLS = [
  'wss://bucket.coracle.social',
  'wss://fanfares.nostr1.com',
  'wss://no.str.cr',
  'wss://nostr-01.yakihonne.com',
  'wss://nostr.azzamo.net',
  'wss://nostrelay.circum.space',
]

type WirePayload = ChatPayload | string
type ControlWirePayload = ChatControlMessage | string

interface PresencePayload {
  readonly displayName: string
}

export interface TrysteroChatTransportOptions {
  readonly displayName?: string
}

export class TrysteroChatTransport implements ChatTransport {
  private configuredDisplayName?: string
  private room: Room | null = null
  private action: MessageAction<WirePayload> | null = null
  private controlAction: MessageAction<ControlWirePayload> | null = null
  private presenceAction: MessageAction<PresencePayload> | null = null
  private unsubscribers: Unsubscribe[] = []
  private handlers: ChatTransportHandlers | null = null
  private selfId: string | null = null
  private displayName: string | null = null
  private cipherContext: CipherContext | null = null
  private readonly peerDisplayNames = new Map<string, string>()
  private readonly peerNameTimers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(
    private readonly cipher?: MessageCipher,
    options: TrysteroChatTransportOptions = {},
  ) {
    this.configuredDisplayName = options.displayName?.trim() || undefined
  }

  async join(chatRoom: ChatRoom, handlers: ChatTransportHandlers): Promise<void> {
    await this.leave()

    this.handlers = handlers
    this.cipherContext = { roomId: chatRoom.id, password: chatRoom.password }

    const room = joinRoom(
      {
        appId: APP_ID,
        identity: 'none',
        password: chatRoom.password,
        ...(chatRoom.policy.maxParticipants !== undefined
          ? { maxUsers: chatRoom.policy.maxParticipants }
          : {}),
        relayConfig: { urls: RELAY_URLS },
      },
      chatRoom.id,
    )
    this.room = room

    const action = room.makeAction<WirePayload>(MESSAGE_ACTION)
    const controlAction = room.makeAction<ControlWirePayload>(CONTROL_ACTION)
    const presenceAction = room.makeAction<PresencePayload>(PRESENCE_ACTION)
    this.action = action
    this.controlAction = controlAction
    this.presenceAction = presenceAction

    this.unsubscribers = [
      action.onMessage((wire) => {
        void this.handleIncoming(wire)
      }),
      controlAction.onMessage((wire) => {
        void this.handleIncomingControl(wire)
      }),
      presenceAction.onMessage((payload, context) => {
        this.handlePresence(payload, context.userId)
      }),
      room.onPeerJoin((context) => {
        this.syncParticipants()
        this.sendPresence(context.peerId)
      }),
      room.onPeerLeave((context) => {
        this.clearPeerName(context.userId)
        this.syncParticipants()
      }),
      room.onError((error) => this.handlers?.onError(describeRoomError(error))),
    ]

    try {
      await room.ready
      const self = await room.getSelf()
      this.selfId = self.userId
      this.displayName = this.configuredDisplayName ?? createDefaultDisplayName(this.selfId)
    } catch (error) {
      this.cleanup()
      await room.leave().catch(() => undefined)
      throw error
    }

    this.syncParticipants()
    this.sendPresence()
  }

  async send(payload: ChatPayload): Promise<void> {
    if (!this.action) throw new Error('聊天室尚未连接')

    const wire: WirePayload =
      this.cipher && this.cipherContext
        ? await this.cipher.encrypt(payload, this.cipherContext)
        : payload

    await this.action.send(wire)
  }

  async sendControl(message: ChatControlMessage): Promise<void> {
    if (!this.controlAction) throw new Error('聊天室尚未连接')

    let wire: ControlWirePayload = message
    if (this.cipher && this.cipherContext) {
      if (!this.cipher.encryptControl) throw new Error('加密器不支持控制消息')
      wire = await this.cipher.encryptControl(message, this.cipherContext)
    }

    await this.controlAction.send(wire)
  }

  async updateDisplayName(rawDisplayName: string): Promise<void> {
    const displayName = normalizeDisplayName(rawDisplayName)
    if (!displayName) return

    this.configuredDisplayName = displayName
    if (!this.handlers || !this.selfId) return

    this.displayName = displayName
    this.syncParticipants()
    this.sendPresence()
  }

  async leave(): Promise<void> {
    const room = this.room
    this.cleanup()
    if (room) await room.leave().catch(() => undefined)
  }

  private async handleIncoming(wire: WirePayload): Promise<void> {
    const handlers = this.handlers
    if (!handlers) return

    if (this.cipher && this.cipherContext) {
      if (typeof wire !== 'string') return

      try {
        const payload = await this.cipher.decrypt(wire, this.cipherContext)
        if (payload) handlers.onMessage(payload)
        else handlers.onError({ code: 'decrypt-failed' })
      } catch {
        handlers.onError({ code: 'decrypt-failed' })
      }
      return
    }

    if (typeof wire === 'string') return
    handlers.onMessage(wire)
  }

  private async handleIncomingControl(wire: ControlWirePayload): Promise<void> {
    const handlers = this.handlers
    if (!handlers) return

    if (this.cipher && this.cipherContext) {
      if (typeof wire !== 'string' || !this.cipher.decryptControl) {
        handlers.onError({ code: 'decrypt-failed' })
        return
      }

      try {
        const message = await this.cipher.decryptControl(wire, this.cipherContext)
        if (this.handlers !== handlers) return
        if (message) handlers.onControl?.(message)
        else handlers.onError({ code: 'decrypt-failed' })
      } catch {
        handlers.onError({ code: 'decrypt-failed' })
      }
      return
    }

    if (typeof wire === 'string') return
    const message = parseChatControlMessage(wire)
    if (message) handlers.onControl?.(message)
  }

  private handlePresence(payload: PresencePayload, userId: string): void {
    if (!isRecord(payload)) return

    const displayName = normalizeDisplayName(payload.displayName)
    if (!displayName) return

    this.peerDisplayNames.set(userId, displayName)
    this.clearPeerNameTimer(userId)
    this.syncParticipants()
  }

  private sendPresence(target?: string): void {
    const action = this.presenceAction
    const displayName = this.displayName
    if (!action || !displayName) return

    void action
      .send({ displayName }, target ? { target } : undefined)
      .catch(() => undefined)
  }

  private syncParticipants(): void {
    const room = this.room
    if (!room) return

    const peers: Participant[] = []
    for (const id of Object.keys(room.getUsers())) {
      const displayName = this.peerDisplayNames.get(id)
      if (!displayName) {
        this.schedulePeerNameFallback(id)
        continue
      }

      peers.push({ id, displayName, isSelf: false })
    }

    const participants: Participant[] = [
      ...(this.selfId
        ? [
            {
              id: this.selfId,
              displayName: this.displayName ?? createDefaultDisplayName(this.selfId),
              isSelf: true,
            },
          ]
        : []),
      ...peers,
    ]

    this.handlers?.onParticipantsChange(participants)
  }

  private schedulePeerNameFallback(userId: string): void {
    if (this.peerNameTimers.has(userId)) return

    const timer = setTimeout(() => {
      this.peerNameTimers.delete(userId)
      if (!this.room || this.peerDisplayNames.has(userId)) return

      this.peerDisplayNames.set(userId, createDefaultDisplayName(userId))
      this.syncParticipants()
    }, PRESENCE_FALLBACK_MS)

    this.peerNameTimers.set(userId, timer)
  }

  private clearPeerName(userId: string): void {
    this.peerDisplayNames.delete(userId)
    this.clearPeerNameTimer(userId)
  }

  private clearPeerNameTimer(userId: string): void {
    const timer = this.peerNameTimers.get(userId)
    if (timer === undefined) return

    clearTimeout(timer)
    this.peerNameTimers.delete(userId)
  }

  private cleanup(): void {
    for (const unsubscribe of this.unsubscribers) unsubscribe()
    for (const timer of this.peerNameTimers.values()) clearTimeout(timer)
    this.unsubscribers = []
    this.peerNameTimers.clear()
    this.peerDisplayNames.clear()
    this.handlers = null
    this.action = null
    this.controlAction = null
    this.presenceAction = null
    this.room = null
    this.selfId = null
    this.displayName = null
    this.cipherContext = null
  }
}

function describeRoomError(error: RoomError): ChatError {
  switch (error.code) {
    case 'relay-failed':
      return { code: 'relay-failed' }
    case 'peer-connect-failed':
      return { code: 'peer-connect-failed' }
    case 'identity-failed':
      return { code: 'identity-failed' }
    case 'room-full':
      return { code: 'room-full' }
    case 'decrypt-failed':
      return { code: 'decrypt-failed' }
    default:
      return { code: 'unknown' }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
