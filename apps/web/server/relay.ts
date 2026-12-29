import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import Redis from 'ioredis'
import { WebSocketServer, WebSocket, type RawData } from 'ws'

export const RELAY_PATH = '/api/relay'
export const MAX_WS_MESSAGE_BYTES = 96 * 1024

const ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/
const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{16,128}$/
const MAX_DISPLAY_NAME_LENGTH = 64
const MAX_PAYLOAD_LENGTH = 65_536
const MAX_CONNECTIONS_PER_ROOM = 64
const CLIENT_TIMEOUT_MS = 45_000
const ROOM_TTL_SECONDS = 86_400
const CHANNEL_PREFIX = 'nihil:relay:room:'

interface RelayParticipant {
  readonly id: string
  readonly displayName: string
}

interface RelayClientRecord {
  readonly clientId: string
  readonly displayName: string
  readonly lastSeen: number
}

type RelayEvent =
  | { readonly type: 'presence'; readonly participants: readonly RelayParticipant[] }
  | { readonly type: 'message'; readonly from: string; readonly payload: string }

type ClientFrame =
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

type ServerFrame =
  | { readonly type: 'presence'; readonly participants: readonly RelayParticipant[] }
  | { readonly type: 'message'; readonly payload: string }
  | { readonly type: 'error'; readonly code: string }

export interface RelayBroker {
  readonly kind: 'memory' | 'redis' | 'unavailable'
  health(): Promise<boolean>
  subscribe(room: string, listener: (event: RelayEvent) => void): Promise<() => Promise<void>>
  join(
    room: string,
    connectionId: string,
    clientId: string,
    displayName: string,
  ): Promise<readonly RelayParticipant[]>
  heartbeat(room: string, connectionId: string): Promise<void>
  leave(room: string, connectionId: string): Promise<void>
  send(room: string, from: string, payload: string): Promise<void>
  close(): Promise<void>
}

export interface RelayRuntime {
  readonly kind: RelayBroker['kind']
  health(): Promise<boolean>
  attachSocket(ws: WebSocket): void
  handleHttp(request: IncomingMessage, response: ServerResponse): void
  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void
  close(): void
}

export interface CreateRelayOptions {
  readonly broker?: RelayBroker
  readonly env?: Record<string, string | undefined>
}

class MemoryRelayBroker implements RelayBroker {
  readonly kind = 'memory' as const
  private readonly rooms = new Map<
    string,
    {
      clients: Map<string, RelayClientRecord>
      listeners: Set<(event: RelayEvent) => void>
    }
  >()

  async health(): Promise<boolean> {
    return true
  }

  async subscribe(
    room: string,
    listener: (event: RelayEvent) => void,
  ): Promise<() => Promise<void>> {
    const state = this.getRoom(room)
    state.listeners.add(listener)

    return async () => {
      state.listeners.delete(listener)
    }
  }

  async join(
    room: string,
    connectionId: string,
    clientId: string,
    displayName: string,
  ): Promise<readonly RelayParticipant[]> {
    const state = this.getRoom(room)
    this.prune(state)

    if (!state.clients.has(connectionId) && state.clients.size >= MAX_CONNECTIONS_PER_ROOM) {
      throw new Error('room-full')
    }

    state.clients.set(connectionId, { clientId, displayName, lastSeen: Date.now() })
    const participants = this.participants(state)
    this.publish(state, { type: 'presence', participants })
    return participants
  }

  async heartbeat(room: string, connectionId: string): Promise<void> {
    const state = this.rooms.get(room)
    if (!state) return

    const record = state.clients.get(connectionId)
    if (record) state.clients.set(connectionId, { ...record, lastSeen: Date.now() })
    if (this.prune(state)) {
      this.publish(state, { type: 'presence', participants: this.participants(state) })
    }
  }

  async leave(room: string, connectionId: string): Promise<void> {
    const state = this.rooms.get(room)
    if (!state) return

    state.clients.delete(connectionId)
    this.prune(state)
    this.publish(state, { type: 'presence', participants: this.participants(state) })
  }

  async send(room: string, from: string, payload: string): Promise<void> {
    const state = this.rooms.get(room)
    if (!state) return
    this.publish(state, { type: 'message', from, payload })
  }

  async close(): Promise<void> {
    this.rooms.clear()
  }

  private getRoom(room: string) {
    const existing = this.rooms.get(room)
    if (existing) return existing

    const created = {
      clients: new Map<string, RelayClientRecord>(),
      listeners: new Set<(event: RelayEvent) => void>(),
    }
    this.rooms.set(room, created)
    return created
  }

  private prune(state: { clients: Map<string, RelayClientRecord> }): boolean {
    const cutoff = Date.now() - CLIENT_TIMEOUT_MS
    let changed = false
    for (const [id, record] of state.clients) {
      if (record.lastSeen >= cutoff) continue
      state.clients.delete(id)
      changed = true
    }
    return changed
  }

  private participants(state: {
    clients: Map<string, RelayClientRecord>
  }): RelayParticipant[] {
    const unique = new Map<string, RelayParticipant>()
    for (const record of state.clients.values()) {
      unique.set(record.clientId, { id: record.clientId, displayName: record.displayName })
    }
    return [...unique.values()]
  }

  private publish(
    state: { listeners: Set<(event: RelayEvent) => void> },
    event: RelayEvent,
  ): void {
    for (const listener of state.listeners) listener(event)
  }
}

class RedisRelayBroker implements RelayBroker {
  readonly kind = 'redis' as const
  private readonly publisher: Redis
  private readonly subscriber: Redis
  private readonly roomListeners = new Map<string, Set<(event: RelayEvent) => void>>()
  private ready: Promise<void> | null = null

  constructor(url: string) {
    const options = {
      lazyConnect: true,
      maxRetriesPerRequest: null,
      connectTimeout: 5_000,
    }
    this.publisher = new Redis(url, options)
    this.subscriber = this.publisher.duplicate()
    this.publisher.on('error', () => undefined)
    this.subscriber.on('error', () => undefined)
    this.subscriber.on('message', (channel, message) => {
      const room = channel.slice(CHANNEL_PREFIX.length)
      const listeners = this.roomListeners.get(room)
      if (!listeners) return

      const event = parseRelayEvent(message)
      if (!event) return
      for (const listener of listeners) listener(event)
    })
  }

  async health(): Promise<boolean> {
    try {
      await this.ensureConnected()
      return (await this.publisher.ping()) === 'PONG'
    } catch {
      return false
    }
  }

  async subscribe(
    room: string,
    listener: (event: RelayEvent) => void,
  ): Promise<() => Promise<void>> {
    await this.ensureConnected()
    let listeners = this.roomListeners.get(room)
    if (!listeners) {
      listeners = new Set()
      this.roomListeners.set(room, listeners)
    }
    listeners.add(listener)

    if (listeners.size === 1) await this.subscriber.subscribe(channelFor(room))

    return async () => {
      const current = this.roomListeners.get(room)
      if (!current) return
      current.delete(listener)
      if (current.size === 0) {
        this.roomListeners.delete(room)
        await this.subscriber.unsubscribe(channelFor(room)).catch(() => undefined)
      }
    }
  }

  async join(
    room: string,
    connectionId: string,
    clientId: string,
    displayName: string,
  ): Promise<readonly RelayParticipant[]> {
    await this.ensureConnected()
    const key = clientsKey(room)
    await this.pruneAndRead(room)

    const existing = await this.publisher.hexists(key, connectionId)
    const connectionCount = await this.publisher.hlen(key)
    if (!existing && connectionCount >= MAX_CONNECTIONS_PER_ROOM) {
      throw new Error('room-full')
    }

    await this.publisher.hset(
      key,
      connectionId,
      encodeClientRecord({ clientId, displayName, lastSeen: Date.now() }),
    )
    await this.publisher.expire(key, ROOM_TTL_SECONDS)
    const { participants } = await this.pruneAndRead(room)
    await this.publish(room, { type: 'presence', participants })
    return participants
  }

  async heartbeat(room: string, connectionId: string): Promise<void> {
    await this.ensureConnected()
    const key = clientsKey(room)
    const encoded = await this.publisher.hget(key, connectionId)
    const record = parseClientRecord(encoded)
    if (!record) return

    await this.publisher.hset(
      key,
      connectionId,
      encodeClientRecord({ ...record, lastSeen: Date.now() }),
    )
    const { participants, changed } = await this.pruneAndRead(room)
    if (changed) await this.publish(room, { type: 'presence', participants })
  }

  async leave(room: string, connectionId: string): Promise<void> {
    await this.ensureConnected()
    await this.publisher.hdel(clientsKey(room), connectionId)
    const { participants } = await this.pruneAndRead(room)
    await this.publish(room, { type: 'presence', participants })
  }

  async send(room: string, from: string, payload: string): Promise<void> {
    await this.ensureConnected()
    await this.publish(room, { type: 'message', from, payload })
  }

  async close(): Promise<void> {
    this.roomListeners.clear()
    this.publisher.disconnect()
    this.subscriber.disconnect()
  }

  private ensureConnected(): Promise<void> {
    if (!this.ready) {
      this.ready = Promise.all([
        connectRedisClient(this.publisher),
        connectRedisClient(this.subscriber),
      ])
        .then(() => undefined)
        .catch((error: unknown) => {
          this.ready = null
          throw error
        })
    }
    return this.ready
  }

  private async publish(room: string, event: RelayEvent): Promise<void> {
    await this.publisher.publish(channelFor(room), JSON.stringify(event))
  }

  private async pruneAndRead(room: string): Promise<{
    participants: RelayParticipant[]
    changed: boolean
  }> {
    const key = clientsKey(room)
    const raw = await this.publisher.hgetall(key)
    const now = Date.now()
    const stale: string[] = []
    const records: RelayClientRecord[] = []

    for (const [connectionId, encoded] of Object.entries(raw)) {
      const record = parseClientRecord(encoded)
      if (!record || now - record.lastSeen > CLIENT_TIMEOUT_MS) {
        stale.push(connectionId)
        continue
      }
      records.push(record)
    }

    if (stale.length > 0) await this.publisher.hdel(key, ...stale)

    const unique = new Map<string, RelayParticipant>()
    for (const record of records) {
      unique.set(record.clientId, { id: record.clientId, displayName: record.displayName })
    }

    return { participants: [...unique.values()], changed: stale.length > 0 }
  }
}

class UnavailableRelayBroker implements RelayBroker {
  readonly kind = 'unavailable' as const

  async health(): Promise<boolean> {
    return false
  }

  async subscribe(): Promise<() => Promise<void>> {
    throw new Error('relay unavailable')
  }

  async join(): Promise<readonly RelayParticipant[]> {
    throw new Error('relay unavailable')
  }

  async heartbeat(): Promise<void> {
    throw new Error('relay unavailable')
  }

  async leave(): Promise<void> {
    throw new Error('relay unavailable')
  }

  async send(): Promise<void> {
    throw new Error('relay unavailable')
  }

  async close(): Promise<void> {
    return
  }
}

export function createRelayRuntime(options: CreateRelayOptions = {}): RelayRuntime {
  const broker = options.broker ?? createBroker(options.env ?? process.env)
  let wss: WebSocketServer | null = null

  const attachSocket = (ws: WebSocket): void => {
    handleSocket(ws, broker)
  }

  return {
    kind: broker.kind,
    health: () => broker.health(),
    attachSocket,
    handleHttp: (request, response) => {
      void handleHttpRequest(request, response, broker)
    },
    handleUpgrade: (request, socket, head) => {
      if (requestPathname(request) !== RELAY_PATH) return

      if (!wss) {
        wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_MESSAGE_BYTES })
        wss.on('connection', (ws) => attachSocket(ws))
      }

      wss.handleUpgrade(request, socket, head, (ws) => {
        wss?.emit('connection', ws, request)
      })
    },
    close: () => {
      wss?.close()
      void broker.close()
    },
  }
}

function createBroker(env: Record<string, string | undefined>): RelayBroker {
  const redisUrl = env.REDIS_URL?.trim()
  if (redisUrl) return new RedisRelayBroker(redisUrl)

  if (env.VERCEL_ENV === 'production' || env.VERCEL_ENV === 'preview') {
    return new UnavailableRelayBroker()
  }
  return new MemoryRelayBroker()
}

function handleSocket(ws: WebSocket, broker: RelayBroker): void {
  const connectionId = randomUUID()
  let joined = false
  let cleaned = false
  let room: string | null = null
  let joinedClientId: string | null = null
  let unsubscribe: (() => Promise<void>) | null = null

  const send = (frame: ServerFrame): void => {
    if (ws.readyState !== WebSocket.OPEN) return
    ws.send(JSON.stringify(frame))
  }

  const cleanup = async (): Promise<void> => {
    if (cleaned) return
    cleaned = true

    try {
      if (joined && room) await broker.leave(room, connectionId)
    } catch {
      // Best-effort cleanup; Redis presence also expires by TTL.
    }
    try {
      await unsubscribe?.()
    } catch {
      // Best-effort cleanup.
    }
    joined = false
    joinedClientId = null
    unsubscribe = null
  }

  const handleMessage = async (data: RawData): Promise<void> => {
    const frame = parseClientFrame(data)
    if (!frame) return

    if (frame.type === 'join') {
      if (joined) return

      const roomId = validateRoom(frame.room)
      const clientId = validateId(frame.client)
      const displayName = validateDisplayName(frame.displayName)
      if (!roomId || !clientId || !displayName) {
        send({ type: 'error', code: 'invalid-request' })
        ws.close()
        return
      }

      room = roomId
      joinedClientId = clientId
      try {
        unsubscribe = await broker.subscribe(room, (event) => {
          if (event.type === 'presence') {
            send({ type: 'presence', participants: event.participants })
            return
          }
          if (event.from !== connectionId) send({ type: 'message', payload: event.payload })
        })
        joined = true
        const participants = await broker.join(room, connectionId, clientId, displayName)
        if (ws.readyState !== WebSocket.OPEN) {
          await broker.leave(room, connectionId).catch(() => undefined)
          return
        }
        send({ type: 'presence', participants })
      } catch {
        await cleanup()
        send({ type: 'error', code: 'relay-failed' })
        ws.close()
      }
      return
    }

    if (!joined || !room) return

    if (frame.type === 'message') {
      const payload = validatePayload(frame.payload)
      if (!payload) return
      try {
        await broker.send(room, connectionId, payload)
      } catch {
        send({ type: 'error', code: 'relay-failed' })
      }
      return
    }

    if (frame.type === 'rename') {
      const displayName = validateDisplayName(frame.displayName)
      if (!displayName || !joinedClientId) {
        send({ type: 'error', code: 'invalid-request' })
        return
      }
      try {
        await broker.join(room, connectionId, joinedClientId, displayName)
      } catch {
        send({ type: 'error', code: 'relay-failed' })
      }
      return
    }

    if (frame.type === 'heartbeat') {
      try {
        await broker.heartbeat(room, connectionId)
      } catch {
        // The next heartbeat or reconnect will recover.
      }
      return
    }

    if (frame.type === 'leave') {
      await cleanup()
      ws.close(1000)
    }
  }

  ws.on('message', (data) => {
    void handleMessage(data)
  })
  ws.on('close', () => {
    void cleanup()
  })
  ws.on('error', () => {
    ws.close()
  })
}

async function handleHttpRequest(
  request: IncomingMessage,
  response: ServerResponse,
  broker: RelayBroker,
): Promise<void> {
  if (requestPathname(request) !== RELAY_PATH) {
    writeJson(response, 404, { error: 'not-found' })
    return
  }

  if (request.method === 'OPTIONS') {
    response.writeHead(204, corsHeaders())
    response.end()
    return
  }

  if (request.method !== 'GET') {
    writeJson(response, 405, { error: 'method-not-allowed' })
    return
  }

  let healthy = false
  try {
    healthy = await broker.health()
  } catch {
    healthy = false
  }

  writeJson(response, healthy ? 200 : 503, { ok: healthy, store: broker.kind })
}

function writeJson(response: ServerResponse, status: number, body: unknown): void {
  const headers = corsHeaders()
  headers['Content-Type'] = 'application/json; charset=utf-8'
  response.writeHead(status, headers)
  response.end(JSON.stringify(body))
}

export function corsHeaders(): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Max-Age': '86400',
    'Cache-Control': 'no-store',
  }
}

function requestPathname(request: IncomingMessage): string {
  return new URL(request.url ?? '/', 'http://localhost').pathname
}

function connectRedisClient(client: Redis): Promise<void> {
  if (client.status === 'ready') return Promise.resolve()
  if (client.status === 'connecting' || client.status === 'connect') {
    return new Promise<void>((resolve, reject) => {
      const onReady = () => {
        cleanup()
        resolve()
      }
      const onError = (error: Error) => {
        cleanup()
        reject(error)
      }
      const cleanup = () => {
        client.off('ready', onReady)
        client.off('error', onError)
      }
      client.once('ready', onReady)
      client.once('error', onError)
    })
  }
  return client.connect().then(() => undefined)
}

function channelFor(room: string): string {
  return `${CHANNEL_PREFIX}${room}`
}

function clientsKey(room: string): string {
  return `nihil:relay:room:${room}:clients`
}

function encodeClientRecord(record: RelayClientRecord): string {
  return JSON.stringify(record)
}

function parseClientRecord(value: unknown): RelayClientRecord | null {
  if (typeof value !== 'string') return null

  try {
    const parsed: unknown = JSON.parse(value)
    if (!isRecord(parsed)) return null
    if (typeof parsed.clientId !== 'string' || !ID_PATTERN.test(parsed.clientId)) return null
    if (typeof parsed.displayName !== 'string' || !parsed.displayName.trim()) return null
    if (parsed.displayName.length > MAX_DISPLAY_NAME_LENGTH) return null
    if (typeof parsed.lastSeen !== 'number' || !Number.isFinite(parsed.lastSeen)) return null

    return {
      clientId: parsed.clientId,
      displayName: parsed.displayName,
      lastSeen: parsed.lastSeen,
    }
  } catch {
    return null
  }
}

function parseRelayEvent(value: string): RelayEvent | null {
  try {
    const parsed: unknown = JSON.parse(value)
    if (!isRecord(parsed) || typeof parsed.type !== 'string') return null

    if (parsed.type === 'presence') {
      if (!Array.isArray(parsed.participants)) return null
      const participants: RelayParticipant[] = []
      for (const participant of parsed.participants) {
        if (!isRecord(participant)) return null
        if (typeof participant.id !== 'string' || typeof participant.displayName !== 'string') {
          return null
        }
        participants.push({ id: participant.id, displayName: participant.displayName })
      }
      return { type: 'presence', participants }
    }

    if (parsed.type === 'message') {
      if (typeof parsed.from !== 'string' || typeof parsed.payload !== 'string') return null
      return { type: 'message', from: parsed.from, payload: parsed.payload }
    }

    return null
  } catch {
    return null
  }
}

function parseClientFrame(data: RawData): ClientFrame | null {
  try {
    const parsed: unknown = JSON.parse(rawDataToText(data))
    if (!isRecord(parsed) || typeof parsed.type !== 'string') return null

    if (parsed.type === 'join') {
      if (
        typeof parsed.room !== 'string' ||
        typeof parsed.client !== 'string' ||
        typeof parsed.displayName !== 'string'
      ) {
        return null
      }
      return {
        type: 'join',
        room: parsed.room,
        client: parsed.client,
        displayName: parsed.displayName,
      }
    }

    if (parsed.type === 'message') {
      if (typeof parsed.payload !== 'string') return null
      return { type: 'message', payload: parsed.payload }
    }

    if (parsed.type === 'rename') {
      if (typeof parsed.displayName !== 'string') return null
      return { type: 'rename', displayName: parsed.displayName }
    }

    if (parsed.type === 'heartbeat') return { type: 'heartbeat' }
    if (parsed.type === 'leave') return { type: 'leave' }
    return null
  } catch {
    return null
  }
}

function rawDataToText(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8')
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8')
  return data.toString('utf8')
}

function validateRoom(value: string): string | null {
  return ROOM_ID_PATTERN.test(value) ? value : null
}

function validateId(value: string): string | null {
  return ID_PATTERN.test(value) ? value : null
}

function validateDisplayName(value: string): string | null {
  const displayName = value.trim()
  if (!displayName || displayName.length > MAX_DISPLAY_NAME_LENGTH) return null
  return displayName
}

function validatePayload(value: string): string | null {
  if (!value || value.length > MAX_PAYLOAD_LENGTH) return null
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
