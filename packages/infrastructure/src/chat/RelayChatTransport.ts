import {
  createDefaultDisplayName,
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
const DEFAULT_STANDBY_POLL_MS = 4_000
const DEFAULT_ACTIVE_POLL_MS = 1_000
const POLL_FAILURE_LIMIT = 3

export type RelayMode = 'p2p' | 'relay'

export interface RelayChatTransportOptions {
  readonly createId?: () => string
  readonly displayName?: string
  readonly endpoint?: string
  readonly standbyPollMs?: number
  readonly activePollMs?: number
  readonly fetch?: typeof fetch
}

interface RelayParticipantPayload {
  readonly id: string
  readonly displayName: string
}

interface RelayPollResponse {
  readonly mode: RelayMode
  readonly participants: readonly RelayParticipantPayload[]
  readonly messages: readonly string[]
}

export class RelayChatTransport implements ChatTransport {
  private readonly createId: () => string
  private readonly configuredDisplayName?: string
  private readonly endpoint: string
  private readonly standbyPollMs: number
  private readonly activePollMs: number
  private readonly fetcher: typeof fetch
  private readonly modeListeners = new Set<(mode: RelayMode) => void>()

  private handlers: ChatTransportHandlers | null = null
  private cipherContext: CipherContext | null = null
  private relayRoomId: string | null = null
  private clientId: string | null = null
  private displayName: string | null = null
  private mode: RelayMode = 'p2p'
  private participants: Participant[] = []
  private pollTimer: ReturnType<typeof setTimeout> | null = null
  private pollAbort: AbortController | null = null
  private pollGeneration = 0
  private pollFailures = 0
  private polling = false
  private closed = false

  constructor(
    private readonly cipher: MessageCipher,
    options: RelayChatTransportOptions = {},
  ) {
    this.createId = options.createId ?? (() => crypto.randomUUID())
    this.configuredDisplayName = options.displayName?.trim() || undefined
    this.endpoint = options.endpoint ?? DEFAULT_ENDPOINT
    this.standbyPollMs = options.standbyPollMs ?? DEFAULT_STANDBY_POLL_MS
    this.activePollMs = options.activePollMs ?? DEFAULT_ACTIVE_POLL_MS
    this.fetcher = options.fetch ?? ((input, init) => fetch(input, init))
  }

  async join(room: ChatRoom, handlers: ChatTransportHandlers): Promise<void> {
    await this.leave()

    this.closed = false
    this.handlers = handlers
    this.cipherContext = { roomId: room.id, password: room.password }
    this.mode = 'p2p'
    this.pollFailures = 0
    this.participants = []

    const clientId = this.createId()
    this.clientId = clientId
    this.displayName = this.configuredDisplayName ?? createDefaultDisplayName(clientId)
    this.relayRoomId = await deriveRelayRoomId(room.id)
    const generation = ++this.pollGeneration

    try {
      const response = await this.fetchPoll(generation)
      if (this.closed || generation !== this.pollGeneration) return
      this.applyPoll(response)
      this.pollFailures = 0
    } catch {
      if (this.closed || generation !== this.pollGeneration) return
      this.pollFailures = 1
    }
    this.schedulePoll()
  }

  async send(payload: ChatPayload): Promise<void> {
    if (!this.relayRoomId || !this.clientId || !this.cipherContext) {
      throw new Error('relay not joined')
    }

    const wire = await this.cipher.encrypt(payload, this.cipherContext)
    const response = await this.post({
      action: 'send',
      room: this.relayRoomId,
      client: this.clientId,
      payload: wire,
    })

    if (!response.ok) throw new Error('relay send failed')
  }

  async activate(): Promise<void> {
    if (!this.relayRoomId || !this.clientId) throw new Error('relay not joined')

    const response = await this.post({
      action: 'activate',
      room: this.relayRoomId,
      client: this.clientId,
    })
    if (!response.ok) throw new Error('relay activate failed')

    this.setMode('relay')
    this.reschedulePoll()
  }

  async leave(): Promise<void> {
    const relayRoomId = this.relayRoomId
    const clientId = this.clientId

    this.closed = true
    this.pollGeneration += 1
    if (this.pollTimer) {
      clearTimeout(this.pollTimer)
      this.pollTimer = null
    }
    this.pollAbort?.abort()
    this.pollAbort = null

    this.handlers = null
    this.cipherContext = null
    this.relayRoomId = null
    this.clientId = null
    this.displayName = null
    this.mode = 'p2p'
    this.participants = []
    this.pollFailures = 0

    if (!relayRoomId || !clientId) return

    try {
      await this.post(
        { action: 'leave', room: relayRoomId, client: clientId },
        undefined,
        true,
      )
    } catch {
      // Best-effort cleanup; presence also expires on the server.
    }
  }

  getMode(): RelayMode {
    return this.mode
  }

  getParticipants(): readonly Participant[] {
    return this.participants
  }

  onModeChange(listener: (mode: RelayMode) => void): () => void {
    this.modeListeners.add(listener)
    return () => {
      this.modeListeners.delete(listener)
    }
  }

  private schedulePoll(delay?: number): void {
    if (this.closed || this.pollTimer) return
    if (this.polling) return

    const wait = delay ?? (this.mode === 'relay' ? this.activePollMs : this.standbyPollMs)
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null
      void this.poll()
    }, wait)
  }

  private reschedulePoll(): void {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer)
      this.pollTimer = null
    }
    if (!this.polling) this.schedulePoll(0)
  }

  private async poll(): Promise<void> {
    if (this.closed || this.polling) return

    this.polling = true
    const generation = this.pollGeneration
    try {
      const response = await this.fetchPoll(generation)
      if (this.closed || generation !== this.pollGeneration) return

      this.pollFailures = 0
      this.applyPoll(response)
    } catch {
      if (this.closed || generation !== this.pollGeneration) return

      this.pollFailures += 1
      if (this.pollFailures >= POLL_FAILURE_LIMIT) {
        this.emitError({ code: 'relay-failed' })
      }
    } finally {
      this.polling = false
      if (!this.closed && generation === this.pollGeneration) this.schedulePoll()
    }
  }

  private async fetchPoll(generation: number): Promise<RelayPollResponse> {
    if (!this.relayRoomId || !this.clientId || !this.displayName) {
      throw new Error('relay not joined')
    }

    const abort = new AbortController()
    this.pollAbort = abort
    try {
      const response = await this.post(
        {
          action: 'poll',
          room: this.relayRoomId,
          client: this.clientId,
          displayName: this.displayName,
        },
        abort.signal,
      )
      if (!response.ok) throw new Error('relay poll failed')
      if (generation !== this.pollGeneration) throw new Error('stale relay poll')

      return parsePollResponse(await response.json())
    } finally {
      if (this.pollAbort === abort) this.pollAbort = null
    }
  }

  private applyPoll(response: RelayPollResponse): void {
    if (this.closed || !this.handlers) return

    const clientId = this.clientId
    const participants: Participant[] = response.participants.map((participant) => ({
      id: participant.id,
      displayName: participant.displayName || createDefaultDisplayName(participant.id),
      isSelf: participant.id === clientId,
    }))

    if (clientId && !participants.some((participant) => participant.isSelf)) {
      participants.push({
        id: clientId,
        displayName: this.displayName ?? createDefaultDisplayName(clientId),
        isSelf: true,
      })
    }

    this.participants = participants
    const previousMode = this.mode
    this.mode = response.mode
    if (previousMode !== this.mode) {
      for (const listener of this.modeListeners) listener(this.mode)
    }

    this.handlers.onParticipantsChange(participants)
    for (const wire of response.messages) {
      void this.handleIncoming(wire)
    }
  }

  private async handleIncoming(wire: string): Promise<void> {
    if (this.closed || !this.handlers || !this.cipherContext) return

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

  private setMode(mode: RelayMode): void {
    if (this.mode === mode) return
    this.mode = mode
    for (const listener of this.modeListeners) listener(mode)
  }

  private post(
    body: Record<string, unknown>,
    signal?: AbortSignal,
    keepalive = false,
  ): Promise<Response> {
    return this.fetcher(this.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
      keepalive,
    })
  }
}

function parsePollResponse(value: unknown): RelayPollResponse {
  if (!isRecord(value)) throw new Error('invalid relay response')
  if (value.mode !== 'p2p' && value.mode !== 'relay') {
    throw new Error('invalid relay mode')
  }
  if (!Array.isArray(value.participants) || !Array.isArray(value.messages)) {
    throw new Error('invalid relay payload')
  }

  const participants: RelayParticipantPayload[] = []
  for (const participant of value.participants) {
    if (!isRecord(participant)) throw new Error('invalid relay participant')
    if (typeof participant.id !== 'string' || typeof participant.displayName !== 'string') {
      throw new Error('invalid relay participant')
    }
    participants.push({ id: participant.id, displayName: participant.displayName })
  }

  const messages: string[] = []
  for (const message of value.messages) {
    if (typeof message !== 'string') throw new Error('invalid relay message')
    messages.push(message)
  }

  return { mode: value.mode, participants, messages }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
