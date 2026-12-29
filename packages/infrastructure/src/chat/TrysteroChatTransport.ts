import {
  joinRoom,
  type MessageAction,
  type Room,
  type RoomError,
  type Unsubscribe,
} from 'trystero'
import type { ChatPayload, ChatTransport, ChatTransportHandlers } from '@nihil/domain'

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

export class TrysteroChatTransport implements ChatTransport {
  private room: Room | null = null
  private action: MessageAction<ChatPayload> | null = null
  private unsubscribers: Unsubscribe[] = []
  private handlers: ChatTransportHandlers | null = null
  private peerCount = 0

  async join(roomId: string, handlers: ChatTransportHandlers): Promise<void> {
    this.handlers = handlers
    this.peerCount = 0

    const room = joinRoom(
      {
        appId: APP_ID,
        identity: 'none',
        relayConfig: { urls: RELAY_URLS },
      },
      roomId,
    )
    this.room = room

    const action = room.makeAction<ChatPayload>(MESSAGE_ACTION)
    this.action = action

    this.unsubscribers = [
      action.onMessage((payload) => this.handlers?.onMessage(payload)),
      room.onPeerJoin(() => this.syncPeerCount()),
      room.onPeerLeave(() => this.syncPeerCount()),
      room.onError((error) => this.handlers?.onError(describeRoomError(error))),
    ]

    try {
      await room.ready
    } catch (error) {
      this.cleanup()
      throw error
    }

    this.syncPeerCount()
  }

  async send(payload: ChatPayload): Promise<void> {
    if (!this.action) throw new Error('聊天室尚未连接')
    await this.action.send(payload)
  }

  async leave(): Promise<void> {
    const room = this.room
    this.cleanup()
    if (room) await room.leave().catch(() => undefined)
  }

  private syncPeerCount(): void {
    const count = this.room ? Object.keys(this.room.getPeers()).length : 0
    if (count === this.peerCount) return

    this.peerCount = count
    this.handlers?.onPeerCountChange(count)
  }

  private cleanup(): void {
    for (const unsubscribe of this.unsubscribers) unsubscribe()
    this.unsubscribers = []
    this.handlers = null
    this.action = null
    this.room = null
    this.peerCount = 0
  }
}

function describeRoomError(error: RoomError): string {
  switch (error.code) {
    case 'relay-failed':
      return '无法连接信令中继，请检查网络后刷新重试'
    case 'peer-connect-failed':
      return '与对方的点对点连接失败，可能受网络限制'
    case 'identity-failed':
      return '当前浏览器无法建立安全身份，请更换浏览器后重试'
    case 'room-full':
      return '房间人数已满'
    case 'decrypt-failed':
      return '房间握手校验失败，请确认链接完整'
    default:
      return '连接出现异常，请刷新重试'
  }
}
