import type {
  ChatConnectionInfo,
  ChatControlMessage,
  ChatErrorCode,
  ChatPayload,
  ChatRoom,
  ChatTransport,
  ChatTransportHandlers,
  Participant,
} from '@nihil/domain'
import type { RelayChatTransport } from './RelayChatTransport'

export interface FallbackChatTransportOptions {
  readonly fallbackGraceMs?: number
}

type ActiveTransport = 'primary' | 'relay'

const NON_FALLBACK_ERROR_CODES: ReadonlySet<ChatErrorCode> = new Set([
  'decrypt-failed',
  'encryption-failed',
  'room-full',
  'password-required',
  'invalid-room',
  'send-failed',
])

const DEFAULT_FALLBACK_GRACE_MS = 5_000

export class FallbackChatTransport implements ChatTransport {
  private readonly fallbackGraceMs: number
  private handlers: ChatTransportHandlers | null = null
  private room: ChatRoom | null = null
  private active: ActiveTransport = 'primary'
  private primaryParticipants: Participant[] = []
  private relayParticipants: Participant[] = []
  private relayJoined = false
  private primaryFailed = false
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null
  private relayJoinPromise: Promise<void> | null = null
  private closed = false

  constructor(
    private readonly primary: ChatTransport,
    private readonly relay: RelayChatTransport,
    options: FallbackChatTransportOptions = {},
  ) {
    this.fallbackGraceMs = options.fallbackGraceMs ?? DEFAULT_FALLBACK_GRACE_MS
  }

  async join(room: ChatRoom, handlers: ChatTransportHandlers): Promise<void> {
    await this.leave()

    this.closed = false
    this.room = room
    this.handlers = handlers
    this.active = 'primary'
    this.primaryParticipants = []
    this.relayParticipants = []
    this.relayJoined = false
    this.primaryFailed = false

    try {
      await this.primary.join(room, this.primaryHandlers)
      if (this.closed) {
        void this.primary.leave().catch(() => undefined)
        return
      }
      if (this.hasPrimaryPeer()) this.clearFallbackTimer()
      else this.scheduleRelayProbe()
    } catch (error) {
      if (this.closed) throw new Error('chat transport closed')
      if (error instanceof Error && error.message === 'room-full') throw error
      this.primaryFailed = true
      const activated = await this.fallbackToRelay(false)
      if (!activated) throw new Error('all transports failed')
    }

    if (this.closed) {
      void this.primary.leave().catch(() => undefined)
      void this.relay.leave().catch(() => undefined)
    }
  }

  async send(payload: ChatPayload): Promise<void> {
    if (this.isUsingRelay()) {
      await this.relay.send(payload)
      return
    }

    try {
      await this.primary.send(payload)
    } catch (error) {
      if (!this.closed && (await this.fallbackToRelay(true))) {
        await this.relay.send(payload)
        return
      }
      throw error
    }
  }

  async sendControl(message: ChatControlMessage): Promise<void> {
    if (this.isUsingRelay()) {
      await this.relay.sendControl(message)
      return
    }

    try {
      if (!this.primary.sendControl) throw new Error('primary transport does not support control')
      await this.primary.sendControl(message)
    } catch (error) {
      if (!this.closed && (await this.fallbackToRelay(true))) {
        await this.relay.sendControl(message)
        return
      }
      throw error
    }
  }

  async updateDisplayName(displayName: string): Promise<void> {
    await Promise.allSettled([
      this.primary.updateDisplayName?.(displayName),
      this.relay.updateDisplayName(displayName),
    ])
  }

  getConnectionInfo(): ChatConnectionInfo {
    if (this.active === 'relay') {
      return { mode: 'relay', relayUrl: this.relay.getEndpoint() }
    }
    return { mode: 'p2p' }
  }

  async leave(): Promise<void> {
    this.closed = true
    this.clearFallbackTimer()
    this.handlers = null
    this.room = null
    this.active = 'primary'
    this.primaryParticipants = []
    this.relayParticipants = []
    this.relayJoined = false
    this.primaryFailed = false
    this.relayJoinPromise = null

    await Promise.allSettled([this.primary.leave(), this.relay.leave()])
  }

  private readonly primaryHandlers: ChatTransportHandlers = {
    onMessage: (payload) => {
      if (this.closed) return
      this.handlers?.onMessage(payload)
    },
    onControl: (message) => {
      if (this.closed) return
      this.handlers?.onControl?.(message)
    },
    onParticipantsChange: (participants) => {
      if (this.closed) return
      this.primaryParticipants = [...participants]
      if (this.active === 'primary') this.handlers?.onParticipantsChange(participants)
      if (this.active !== 'primary') return

      if (this.hasPrimaryPeer()) {
        this.clearFallbackTimer()
        if (this.relayJoined) this.stopRelayProbe()
        return
      }
      this.scheduleRelayProbe()
    },
    onError: (error) => {
      if (this.closed || this.active !== 'primary') return
      if (NON_FALLBACK_ERROR_CODES.has(error.code) || this.hasPrimaryPeer()) {
        if (error.code === 'room-full') {
          this.clearFallbackTimer()
          this.primaryFailed = true
        }
        this.handlers?.onError(error)
        return
      }

      void this.fallbackToRelay(false).then((activated) => {
        if (activated || this.closed || this.active !== 'primary' || this.hasPrimaryPeer()) return
        this.handlers?.onError({ code: 'relay-failed' })
      })
    },
  }

  private readonly relayHandlers: ChatTransportHandlers = {
    onMessage: (payload) => {
      if (this.closed || this.active !== 'relay') return
      this.handlers?.onMessage(payload)
    },
    onControl: (message) => {
      if (this.closed || this.active !== 'relay') return
      this.handlers?.onControl?.(message)
    },
    onParticipantsChange: (participants) => {
      if (this.closed) return
      this.relayParticipants = [...participants]
      if (this.active === 'relay') {
        this.handlers?.onParticipantsChange(participants)
        return
      }
      if (this.active !== 'primary') return

      if (this.hasPrimaryPeer()) {
        if (this.relayJoined) this.stopRelayProbe()
        return
      }
      if (this.hasRelayPeer()) this.adoptRelay()
    },
    onError: (error) => {
      if (this.closed) return
      if (this.active === 'relay') {
        this.handlers?.onError(error)
        return
      }
      if (NON_FALLBACK_ERROR_CODES.has(error.code)) {
        this.clearFallbackTimer()
        this.primaryFailed = true
        this.handlers?.onError(error)
        return
      }
      if (this.active === 'primary' && error.code === 'relay-failed') {
        this.stopRelayProbe()
        this.scheduleRelayProbe()
      }
    },
  }

  private scheduleRelayProbe(): void {
    if (this.closed || this.active !== 'primary' || this.primaryFailed || this.hasPrimaryPeer()) return
    if (this.fallbackTimer || this.relayJoined || this.relayJoinPromise) return

    this.fallbackTimer = setTimeout(() => {
      this.fallbackTimer = null
      void this.probeRelay()
    }, this.fallbackGraceMs)
  }

  private async probeRelay(): Promise<void> {
    if (this.closed || this.active !== 'primary' || this.hasPrimaryPeer()) return

    try {
      await this.ensureRelayJoined()
      if (this.closed || this.active !== 'primary') return
      if (this.hasPrimaryPeer()) {
        if (this.relayJoined) this.stopRelayProbe()
        return
      }
      if (this.hasRelayPeer()) this.adoptRelay()
    } catch {
      this.scheduleRelayProbe()
    }
  }

  private ensureRelayJoined(): Promise<void> {
    if (this.relayJoined) return Promise.resolve()
    if (this.relayJoinPromise) return this.relayJoinPromise
    if (!this.room) return Promise.reject(new Error('room not joined'))

    this.relayJoinPromise = this.relay
      .join(this.room, this.relayHandlers)
      .then(() => {
        if (this.closed) {
          void this.relay.leave().catch(() => undefined)
          return
        }
        this.relayJoined = true
        if (this.active === 'primary' && this.hasPrimaryPeer()) {
          this.stopRelayProbe()
          return
        }
        if (this.active === 'primary' && this.hasRelayPeer()) {
          this.adoptRelay()
        }
      })
      .finally(() => {
        this.relayJoinPromise = null
      })

    return this.relayJoinPromise
  }

  private async fallbackToRelay(requireRelayPeer: boolean): Promise<boolean> {
    if (this.closed) return false
    if (this.isUsingRelay()) return true

    try {
      await this.ensureRelayJoined()
      if (this.closed) return false
      if (this.isUsingRelay()) return true
      if (requireRelayPeer && !this.hasRelayPeer()) return false

      this.adoptRelay()
      return true
    } catch {
      return false
    }
  }

  private adoptRelay(): void {
    if (this.closed || this.active === 'relay') return

    this.active = 'relay'
    this.clearFallbackTimer()
    this.primaryParticipants = []
    void this.primary.leave().catch(() => undefined)
    this.handlers?.onParticipantsChange(this.relayParticipants)
  }

  private stopRelayProbe(): void {
    if (this.active === 'relay') return
    this.relayJoined = false
    this.relayParticipants = []
    void this.relay.leave().catch(() => undefined)
  }

  private clearFallbackTimer(): void {
    if (!this.fallbackTimer) return
    clearTimeout(this.fallbackTimer)
    this.fallbackTimer = null
  }

  private isUsingRelay(): boolean {
    return this.active === 'relay'
  }

  private hasPrimaryPeer(): boolean {
    return this.primaryParticipants.some((participant) => !participant.isSelf)
  }

  private hasRelayPeer(): boolean {
    return this.relayParticipants.some((participant) => !participant.isSelf)
  }
}
