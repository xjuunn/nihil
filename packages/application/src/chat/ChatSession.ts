import {
  normalizeMessageText,
  parseChatPayload,
  type ChatMessage,
  type ChatPayload,
  type ChatTransport,
  type ChatTransportHandlers,
  type ConnectionStatus,
} from '@nihil/domain'

export interface ChatState {
  readonly status: ConnectionStatus
  readonly peerCount: number
  readonly messages: readonly ChatMessage[]
  readonly error: string | null
}

type ChatStateListener = (state: ChatState) => void
type IdFactory = () => string

const initialState: ChatState = {
  status: 'connecting',
  peerCount: 0,
  messages: [],
  error: null,
}

export class ChatSession {
  private state: ChatState = initialState
  private readonly listeners = new Set<ChatStateListener>()
  private started = false
  private disposed = false

  constructor(
    private readonly transport: ChatTransport,
    private readonly roomId: string,
    private readonly createId: IdFactory = () => crypto.randomUUID(),
  ) {}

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
      await this.transport.join(this.roomId, this.handlers)
      if (this.disposed) return
      if (this.state.status === 'connecting') {
        this.update({ status: this.state.peerCount > 0 ? 'connected' : 'waiting' })
      }
    } catch (error) {
      if (this.disposed) return
      this.fail(error instanceof Error ? error.message : '无法加入房间')
    }
  }

  async send(rawText: string): Promise<boolean> {
    if (this.state.status !== 'connected') return false

    const text = normalizeMessageText(rawText)
    if (!text) return false

    const payload: ChatPayload = { text }
    this.append({ id: this.createId(), author: 'self', text, sentAt: Date.now() })

    try {
      await this.transport.send(payload)
    } catch (error) {
      this.fail(error instanceof Error ? error.message : '消息发送失败')
    }

    return true
  }

  async disconnect(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.listeners.clear()
    await this.transport.leave()
  }

  private readonly handlers: ChatTransportHandlers = {
    onMessage: (payload) => {
      if (this.disposed) return

      const parsed = parseChatPayload(payload)
      if (!parsed) return

      this.append({
        id: this.createId(),
        author: 'peer',
        text: parsed.text,
        sentAt: Date.now(),
      })
    },
    onPeerCountChange: (count) => {
      if (this.disposed) return

      const peerCount = Math.max(0, count)
      if (peerCount > 0) {
        this.update({ peerCount, status: 'connected', error: null })
        return
      }

      this.update({
        peerCount,
        status: this.state.status === 'error' ? 'error' : 'waiting',
      })
    },
    onError: (message) => {
      if (this.disposed || this.state.peerCount > 0) return
      this.fail(message)
    },
  }

  private append(message: ChatMessage): void {
    this.update({ messages: [...this.state.messages, message] })
  }

  private fail(message: string): void {
    this.update({ status: 'error', error: message })
  }

  private update(partial: Partial<ChatState>): void {
    this.state = { ...this.state, ...partial }
    for (const listener of this.listeners) listener(this.state)
  }
}
