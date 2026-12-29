import type {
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
  private active: ActiveTransport = 'primary'
  private primaryParticipants: Participant[] = []
  private relayParticipants: Participant[] = []
  private relayJoined = false
  private primaryFailed = false
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null
  private activating: Promise<void> | null = null
  private unsubscribeMode: (() => void) | null = null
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
    this.handlers = handlers
    this.active = 'primary'
    this.primaryParticipants = []
    this.relayParticipants = []
    this.relayJoined = false
    this.primaryFailed = false
    this.activating = null

    this.unsubscribeMode = this.relay.onModeChange((mode) => {
      if (mode === 'relay') this.adoptRelay()
    })

    await new Promise<void>((resolve, reject) => {
      let failures = 0
      let settled = false

      const succeed = () => {
        if (settled) return
        settled = true
        resolve()
      }

      const fail = () => {
        failures += 1
        if (!settled && failures === 2) {
          settled = true
          reject(new Error('all transports failed'))
        }
      }

      this.primary
        .join(room, this.primaryHandlers)
        .then(() => {
          if (this.closed) {
            void this.primary.leave().catch(() => undefined)
            return
          }
          succeed()
          this.onTransportStateChange()
        })
        .catch(() => {
          this.primaryFailed = true
          fail()
          if (!this.closed && this.relayJoined) void this.activateRelay()
        })

      this.relay
        .join(room, this.relayHandlers)
        .then(() => {
          this.relayJoined = true
          if (this.closed) {
            void this.relay.leave().catch(() => undefined)
            return
          }
          succeed()
          this.onTransportStateChange()
        })
        .catch(() => {
          fail()
        })
    })
  }

  async send(payload: ChatPayload): Promise<void> {
    if (this.isUsingRelay()) {
      await this.relay.send(payload)
      return
    }

    try {
      await this.primary.send(payload)
    } catch (error) {
      if (!this.closed && this.relayJoined) {
        await this.activateRelay()
        if (this.isUsingRelay()) {
          await this.relay.send(payload)
          return
        }
      }
      throw error
    }
  }

  async leave(): Promise<void> {
    this.closed = true
    this.clearFallbackTimer()
    this.unsubscribeMode?.()
    this.unsubscribeMode = null
    this.handlers = null
    this.active = 'primary'
    this.primaryParticipants = []
    this.relayParticipants = []
    this.relayJoined = false
    this.primaryFailed = false
    this.activating = null

    await Promise.allSettled([this.primary.leave(), this.relay.leave()])
  }

  private readonly primaryHandlers: ChatTransportHandlers = {
    onMessage: (payload) => {
      if (this.closed) return
      this.handlers?.onMessage(payload)
    },
    onParticipantsChange: (participants) => {
      if (this.closed) return
      this.primaryParticipants = [...participants]
      if (this.active === 'primary') this.handlers?.onParticipantsChange(participants)
      this.updateFallbackTimer()
    },
    onError: (error) => {
      if (this.closed || this.active !== 'primary') return

      if (this.relayJoined && !NON_FALLBACK_ERROR_CODES.has(error.code)) {
        void this.activateRelay()
        return
      }

      this.handlers?.onError(error)
    },
  }

  private readonly relayHandlers: ChatTransportHandlers = {
    onMessage: (payload) => {
      if (this.closed || this.active !== 'relay') return
      this.handlers?.onMessage(payload)
    },
    onParticipantsChange: (participants) => {
      if (this.closed) return
      this.relayParticipants = [...participants]
      if (this.active === 'relay') this.handlers?.onParticipantsChange(participants)
      else this.updateFallbackTimer()
    },
    onError: (error) => {
      if (this.closed || this.active !== 'relay') return
      this.handlers?.onError(error)
    },
  }

  private onTransportStateChange(): void {
    if (this.closed) return

    if (this.active === 'primary' && this.primaryFailed && this.relayJoined) {
      void this.activateRelay()
      return
    }

    this.updateFallbackTimer()
  }

  private activateRelay(): Promise<void> {
    if (this.closed || this.active === 'relay' || !this.relayJoined) {
      return Promise.resolve()
    }
    if (this.activating) return this.activating

    this.activating = this.relay
      .activate()
      .then(() => {
        this.adoptRelay()
      })
      .catch(() => {
        if (!this.closed && this.active === 'primary' && !this.hasPrimaryPeer()) {
          this.handlers?.onError({ code: 'relay-failed' })
        }
      })
      .finally(() => {
        this.activating = null
      })

    return this.activating
  }

  private adoptRelay(): void {
    if (this.closed || this.active === 'relay') return

    this.active = 'relay'
    this.clearFallbackTimer()
    this.primaryParticipants = []
    void this.primary.leave().catch(() => undefined)
    this.handlers?.onParticipantsChange(this.relayParticipants)
  }

  private updateFallbackTimer(): void {
    const shouldFallback =
      !this.closed &&
      this.active === 'primary' &&
      this.relayJoined &&
      !this.primaryFailed &&
      !this.hasPrimaryPeer() &&
      this.hasRelayPeer()

    if (!shouldFallback) {
      this.clearFallbackTimer()
      return
    }
    if (this.fallbackTimer) return

    this.fallbackTimer = setTimeout(() => {
      this.fallbackTimer = null
      if (
        !this.closed &&
        this.active === 'primary' &&
        this.relayJoined &&
        !this.hasPrimaryPeer() &&
        this.hasRelayPeer()
      ) {
        void this.activateRelay()
      }
    }, this.fallbackGraceMs)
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
