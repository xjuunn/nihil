import {
  createDefaultDisplayName,
  normalizeDisplayName,
  type ChatControlMessage,
  type ChatError,
  type ChatPayload,
  type ChatRoom,
  type ChatTransport,
  type ChatTransportHandlers,
  type CipherContext,
  type MessageCipher,
  type Participant,
} from '@nihil/domain'
import { deriveRelayRoomId } from '../relay/RelayRoom'

const DEFAULT_ENDPOINT = '/api/relay'
const DEFAULT_RECONNECT_MS = 1_000
const MAX_RECONNECT_MS = 10_000
const HEARTBEAT_MS = 15_000
const JOIN_TIMEOUT_MS = 10_000
const RECONNECT_FAILURE_LIMIT = 3
const CONTROL_PREFIX = 'c.'

export interface RelayChatTransportOptions {
  readonly createId?: () => string
  readonly displayName?: string
  readonly endpoint?: string
}

interface RelayParticipantPayload {
  readonly id: string
  readonly displayName: string
}

type RelayServerFrame =
  | { readonly type: 'presence'; readonly participants: readonly RelayParticipantPayload[] }
  | { readonly type: 'message'; readonly payload: string }
  | { readonly type: 'error'; readonly code: string }

type RelayClientFrame =
  | {
      readonly type: 'join'
      readonly room: string
      readonly client: string
      readonly displayName: string
    }
  | { readonly type: 'message'; readonly payload: string }
  | { readonly type: 'rename'; readonly displayName: string }
  | { readonly type: 'heartbeat' }
  | { readonly type: 'leave' }

export class RelayChatTransport implements ChatTransport {
  private readonly createId: () => string
  private configuredDisplayName?: string
  private readonly endpoint: string

  private handlers: ChatTransportHandlers | null = null
  private cipherContext: CipherContext | null = null
  private relayRoomId: string | null = null
  private clientId: string | null = null
  private displayName: string | null = null
  private participants: Participant[] = []
  private socket: WebSocket | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private reconnectDelay = DEFAULT_RECONNECT_MS
  private reconnectFailures = 0
  private generation = 0
  private closed = false

  constructor(
    private readonly cipher: MessageCipher,
    options: RelayChatTransportOptions = {},
  ) {
    this.createId = options.createId ?? (() => crypto.randomUUID())
    this.configuredDisplayName = options.displayName?.trim() || undefined
    this.endpoint = options.endpoint ?? DEFAULT_ENDPOINT
  }

  async join(room: ChatRoom, handlers: ChatTransportHandlers): Promise<void> {
    await this.leave()

    this.closed = false
    this.handlers = handlers
    this.cipherContext = { roomId: room.id, password: room.password }
    this.participants = []
    this.reconnectDelay = DEFAULT_RECONNECT_MS
    this.reconnectFailures = 0

    const clientId = this.createId()
    this.clientId = clientId
    this.displayName = this.configuredDisplayName ?? createDefaultDisplayName(clientId)
    this.relayRoomId = await deriveRelayRoomId(room.id)
    const generation = ++this.generation

    await this.connect(generation)
  }

  async send(payload: ChatPayload): Promise<void> {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      throw new Error('relay not connected')
    }

    const wire = await this.cipher.encrypt(payload, this.cipherContext!)
    this.sendFrame({ type: 'message', payload: wire })
  }

  async sendControl(message: ChatControlMessage): Promise<void> {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      throw new Error('relay not connected')
    }
    if (!this.cipher.encryptControl) throw new Error('加密器不支持控制消息')

    const wire = await this.cipher.encryptControl(message, this.cipherContext!)
    this.sendFrame({ type: 'message', payload: `${CONTROL_PREFIX}${wire}` })
  }

  async updateDisplayName(rawDisplayName: string): Promise<void> {
    const displayName = normalizeDisplayName(rawDisplayName)
    if (!displayName) return

    this.configuredDisplayName = displayName
    if (!this.handlers || !this.clientId) return

    this.displayName = displayName
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return
    this.sendFrame({ type: 'rename', displayName })
  }

  async leave(): Promise<void> {
    this.closed = true
    this.generation += 1
    this.clearReconnectTimer()
    this.stopHeartbeat()

    const socket = this.socket
    this.socket = null
    if (socket && socket.readyState === WebSocket.OPEN) {
      try {
        socket.send(JSON.stringify({ type: 'leave' } satisfies RelayClientFrame))
      } catch {
        // Best-effort cleanup.
      }
    }
    socket?.close()

    this.handlers = null
    this.cipherContext = null
    this.relayRoomId = null
    this.clientId = null
    this.displayName = null
    this.participants = []
    this.reconnectDelay = DEFAULT_RECONNECT_MS
    this.reconnectFailures = 0
  }

  getParticipants(): readonly Participant[] {
    return this.participants
  }

  getEndpoint(): string {
    return this.socketUrl()
  }

  private connect(generation: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(this.socketUrl())
      this.socket = socket
      let settled = false
      let established = false

      const resolveOnce = () => {
        if (settled) return
        settled = true
        established = true
        clearTimeout(joinTimeout)
        resolve()
      }

      const rejectOnce = (error: Error) => {
        if (settled) return
        settled = true
        clearTimeout(joinTimeout)
        reject(error)
      }

      const joinTimeout = setTimeout(() => {
        if (settled) return
        rejectOnce(new Error('relay join timed out'))
        socket.close()
      }, JOIN_TIMEOUT_MS)

      socket.addEventListener('open', () => {
        if (this.closed || generation !== this.generation) {
          socket.close()
          return
        }

        this.reconnectDelay = DEFAULT_RECONNECT_MS
        this.startHeartbeat()
        this.sendFrame({
          type: 'join',
          room: this.relayRoomId!,
          client: this.clientId!,
          displayName: this.displayName!,
        })
      })

      socket.addEventListener('message', (event) => {
        if (this.closed || generation !== this.generation) return
        const frame = parseServerFrame(event.data)
        if (!frame) return

        if (frame.type === 'presence') {
          this.applyPresence(frame.participants)
          resolveOnce()
          return
        }

        if (frame.type === 'message') {
          void this.handleIncoming(frame.payload)
          return
        }

        const code = frame.code === 'room-full' ? 'room-full' : 'relay-failed'
        this.emitError({ code })
        if (!established) rejectOnce(new Error(code))
      })

      socket.addEventListener('close', () => {
        if (this.socket !== socket) return
        this.socket = null
        this.stopHeartbeat()
        if (this.closed || generation !== this.generation) return

        if (!established) {
          rejectOnce(new Error('relay connection closed'))
          return
        }
        this.scheduleReconnect(generation)
      })

      socket.addEventListener('error', () => {
        if (!established) rejectOnce(new Error('relay connection failed'))
      })
    })
  }

  private scheduleReconnect(generation: number): void {
    if (this.closed || generation !== this.generation || this.reconnectTimer) return

    const delay = this.reconnectDelay
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, MAX_RECONNECT_MS)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      void this.reconnect(generation)
    }, delay)
  }

  private async reconnect(generation: number): Promise<void> {
    if (this.closed || generation !== this.generation) return

    try {
      await this.connect(generation)
      this.reconnectFailures = 0
    } catch {
      this.reconnectFailures += 1
      if (this.reconnectFailures >= RECONNECT_FAILURE_LIMIT) {
        this.emitError({ code: 'relay-failed' })
      }
      this.scheduleReconnect(generation)
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat()
    this.heartbeatTimer = setInterval(() => {
      if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return
      this.sendFrame({ type: 'heartbeat' })
    }, HEARTBEAT_MS)
  }

  private stopHeartbeat(): void {
    if (!this.heartbeatTimer) return
    clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = null
  }

  private clearReconnectTimer(): void {
    if (!this.reconnectTimer) return
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
  }

  private sendFrame(frame: RelayClientFrame): void {
    this.socket?.send(JSON.stringify(frame))
  }

  private socketUrl(): string {
    const url = new URL(this.endpoint, window.location.href)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    return url.toString()
  }

  private applyPresence(participants: readonly RelayParticipantPayload[]): void {
    if (this.closed || !this.handlers) return

    const clientId = this.clientId
    const next: Participant[] = participants.map((participant) => ({
      id: participant.id,
      displayName: participant.displayName || createDefaultDisplayName(participant.id),
      isSelf: participant.id === clientId,
    }))

    if (clientId && !next.some((participant) => participant.isSelf)) {
      next.push({
        id: clientId,
        displayName: this.displayName ?? createDefaultDisplayName(clientId),
        isSelf: true,
      })
    }

    this.participants = next
    this.handlers.onParticipantsChange(next)
  }

  private async handleIncoming(wire: string): Promise<void> {
    if (this.closed || !this.handlers || !this.cipherContext) return

    if (wire.startsWith(CONTROL_PREFIX)) {
      if (!this.cipher.decryptControl) {
        this.emitError({ code: 'decrypt-failed' })
        return
      }

      try {
        const message = await this.cipher.decryptControl(
          wire.slice(CONTROL_PREFIX.length),
          this.cipherContext,
        )
        if (this.closed || !this.handlers) return
        if (message) this.handlers.onControl?.(message)
        else this.handlers.onError({ code: 'decrypt-failed' })
      } catch {
        this.emitError({ code: 'decrypt-failed' })
      }
      return
    }

    try {
      const payload = await this.cipher.decrypt(wire, this.cipherContext)
      if (this.closed || !this.handlers) return
      if (payload) this.handlers.onMessage(payload)
      else this.handlers.onError({ code: 'decrypt-failed' })
    } catch {
      this.emitError({ code: 'decrypt-failed' })
    }
  }

  private emitError(error: ChatError): void {
    if (this.closed) return
    this.handlers?.onError(error)
  }
}

function parseServerFrame(data: unknown): RelayServerFrame | null {
  if (typeof data !== 'string') return null

  try {
    const value: unknown = JSON.parse(data)
    if (!isRecord(value) || typeof value.type !== 'string') return null

    if (value.type === 'presence') {
      if (!Array.isArray(value.participants)) return null
      const participants: RelayParticipantPayload[] = []
      for (const participant of value.participants) {
        if (!isRecord(participant)) return null
        if (typeof participant.id !== 'string' || typeof participant.displayName !== 'string') {
          return null
        }
        participants.push({ id: participant.id, displayName: participant.displayName })
      }
      return { type: 'presence', participants }
    }

    if (value.type === 'message') {
      if (typeof value.payload !== 'string') return null
      return { type: 'message', payload: value.payload }
    }

    if (value.type === 'error') {
      if (typeof value.code !== 'string') return null
      return { type: 'error', code: value.code }
    }

    return null
  } catch {
    return null
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
