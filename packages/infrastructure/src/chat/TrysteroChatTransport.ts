import {
  joinRoom,
  type MessageAction,
  type Room,
  type RoomError,
  type Unsubscribe,
} from 'trystero'
import type {
  ChatError,
  ChatPayload,
  ChatRoom,
  ChatTransport,
  ChatTransportHandlers,
  MessageCipher,
  Participant,
} from '@nihil/domain'
import { createDefaultDisplayName } from '@nihil/domain'
import type { CipherContext } from '@nihil/domain'

const APP_ID = 'nihil.app/chat'
const MESSAGE_ACTION = 'message'
const RELAY_URLS = [
  'wss://bucket.coracle.social',
  'wss://fanfares.nostr1.com',
  'wss://no.str.cr',
  'wss://nostr-01.yakihonne.com',
  'wss://nostr.azzamo.net',
  'wss://nostrelay.circum.space',
]

type WirePayload = ChatPayload | string

export class TrysteroChatTransport implements ChatTransport {
  private room: Room | null = null
  private action: MessageAction<WirePayload> | null = null
  private unsubscribers: Unsubscribe[] = []
  private handlers: ChatTransportHandlers | null = null
  private selfId: string | null = null
  private cipherContext: CipherContext | null = null

  constructor(private readonly cipher?: MessageCipher) {}

  async join(chatRoom: ChatRoom, handlers: ChatTransportHandlers): Promise<void> {
    await this.leave()

    this.handlers = handlers
    this.cipherContext = { roomId: chatRoom.id, password: chatRoom.password }

    const room = joinRoom(
      {
        appId: APP_ID,
        identity: 'none',
        password: chatRoom.password,
        relayConfig: { urls: RELAY_URLS },
      },
      chatRoom.id,
    )
    this.room = room

    const action = room.makeAction<WirePayload>(MESSAGE_ACTION)
    this.action = action

    this.unsubscribers = [
      action.onMessage((wire) => {
        void this.handleIncoming(wire)
      }),
      room.onPeerJoin(() => this.syncParticipants()),
      room.onPeerLeave(() => this.syncParticipants()),
      room.onError((error) => this.handlers?.onError(describeRoomError(error))),
    ]

    try {
      await room.ready
      const self = await room.getSelf()
      this.selfId = self.userId
    } catch (error) {
      this.cleanup()
      await room.leave().catch(() => undefined)
      throw error
    }

    this.syncParticipants()
  }

  async send(payload: ChatPayload): Promise<void> {
    if (!this.action) throw new Error('聊天室尚未连接')

    const wire: WirePayload =
      this.cipher && this.cipherContext
        ? await this.cipher.encrypt(payload, this.cipherContext)
        : payload

    await this.action.send(wire)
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

  private syncParticipants(): void {
    const room = this.room
    if (!room) return

    const peers: Participant[] = Object.keys(room.getUsers()).map((id) => ({
      id,
      displayName: createDefaultDisplayName(id),
      isSelf: false,
    }))
    const participants: Participant[] = [
      ...(this.selfId
        ? [
            {
              id: this.selfId,
              displayName: createDefaultDisplayName(this.selfId),
              isSelf: true,
            },
          ]
        : []),
      ...peers,
    ]

    this.handlers?.onParticipantsChange(participants)
  }

  private cleanup(): void {
    for (const unsubscribe of this.unsubscribers) unsubscribe()
    this.unsubscribers = []
    this.handlers = null
    this.action = null
    this.room = null
    this.selfId = null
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
