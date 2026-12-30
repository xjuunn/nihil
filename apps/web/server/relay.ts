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

interface RelayRoomLock {
  readonly salt: string
  readonly verifier: string
}

interface RelayRoomSettings {
  readonly burnAfterReadMs?: number
  readonly maxMessages?: number
}

const BURN_AFTER_READ_OPTIONS_MS: readonly number[] = [5_000, 10_000, 15_000, 20_000, 100_000]
const MAX_MESSAGES_OPTIONS: readonly number[] = [3, 5, 10, 20, 100]
const MIN_ROOM_PARTICIPANTS = 2
const MAX_ROOM_PARTICIPANTS = 10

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
  getLock(room: string): Promise<RelayRoomLock | null>
  setLock(room: string, lock: RelayRoomLock): Promise<void>
  getSettings(room: string): Promise<RelayRoomSettings | null>
  setSettings(room: string, settings: RelayRoomSettings): Promise<void>
  getMaxParticipants(room: string): Promise<number | null>
  setMaxParticipants(room: string, maxParticipants: number): Promise<void>
  close(): Promise<void>
}

export interface RelayRuntime {
  readonly kind: RelayBroker['kind']
  health(): Promise<boolean>
  getLock(room: string): Promise<RelayRoomLock | null>
  setLock(room: string, lock: RelayRoomLock): Promise<void>
  getSettings(room: string): Promise<RelayRoomSettings | null>
  setSettings(room: string, settings: RelayRoomSettings): Promise<void>
  getMaxParticipants(room: string): Promise<number | null>
  setMaxParticipants(room: string, maxParticipants: number): Promise<void>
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
  private readonly locks = new Map<string, RelayRoomLock>()
  private readonly settings = new Map<string, RelayRoomSettings>()
  private readonly maxParticipants = new Map<string, number>()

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

    const uniqueClientIds = new Set<string>()
    for (const record of state.clients.values()) uniqueClientIds.add(record.clientId)
    const maxParticipants = this.maxParticipants.get(room)
    if (
      maxParticipants !== undefined &&
      !uniqueClientIds.has(clientId) &&
      uniqueClientIds.size >= maxParticipants
    ) {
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

  async getLock(room: string): Promise<RelayRoomLock | null> {
    return this.locks.get(room) ?? null
  }

  async setLock(room: string, lock: RelayRoomLock): Promise<void> {
    this.locks.set(room, lock)
  }

  async getSettings(room: string): Promise<RelayRoomSettings | null> {
    return this.settings.get(room) ?? null
  }

  async setSettings(room: string, settings: RelayRoomSettings): Promise<void> {
    this.settings.set(room, settings)
  }

  async getMaxParticipants(room: string): Promise<number | null> {
    return this.maxParticipants.get(room) ?? null
  }

  async setMaxParticipants(room: string, maxParticipants: number): Promise<void> {
    this.maxParticipants.set(room, maxParticipants)
  }

  async close(): Promise<void> {
    this.rooms.clear()
    this.locks.clear()
    this.settings.clear()
    this.maxParticipants.clear()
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
    const { participants: currentParticipants } = await this.pruneAndRead(room)

    const existing = await this.publisher.hexists(key, connectionId)
    const connectionCount = await this.publisher.hlen(key)
    if (!existing && connectionCount >= MAX_CONNECTIONS_PER_ROOM) {
      throw new Error('room-full')
    }

    const maxParticipants = await this.readMaxParticipants(room)
    if (
      maxParticipants !== null &&
      !currentParticipants.some((participant) => participant.id === clientId) &&
      currentParticipants.length >= maxParticipants
    ) {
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

  async getLock(room: string): Promise<RelayRoomLock | null> {
    await this.ensureConnected()
    const encoded = await this.publisher.get(lockKey(room))
    if (!encoded) return null

    try {
      return parseRelayRoomLock(JSON.parse(encoded) as unknown)
    } catch {
      return null
    }
  }

  async setLock(room: string, lock: RelayRoomLock): Promise<void> {
    await this.ensureConnected()
    await this.publisher.set(lockKey(room), JSON.stringify(lock), 'EX', ROOM_TTL_SECONDS)
  }

  async getSettings(room: string): Promise<RelayRoomSettings | null> {
    await this.ensureConnected()
    const encoded = await this.publisher.get(settingsKey(room))
    if (!encoded) return null

    try {
      return parseRelayRoomSettings(JSON.parse(encoded) as unknown)
    } catch {
      return null
    }
  }

  async setSettings(room: string, settings: RelayRoomSettings): Promise<void> {
    await this.ensureConnected()
    await this.publisher.set(settingsKey(room), JSON.stringify(settings), 'EX', ROOM_TTL_SECONDS)
  }

  async getMaxParticipants(room: string): Promise<number | null> {
    await this.ensureConnected()
    return this.readMaxParticipants(room)
  }

  async setMaxParticipants(room: string, maxParticipants: number): Promise<void> {
    await this.ensureConnected()
    await this.publisher.set(maxParticipantsKey(room), String(maxParticipants), 'EX', ROOM_TTL_SECONDS)
  }

  private async readMaxParticipants(room: string): Promise<number | null> {
    const raw = await this.publisher.get(maxParticipantsKey(room))
    if (raw === null) return null
    return parseRelayMaxParticipants(Number(raw))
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

  async getLock(): Promise<null> {
    throw new Error('relay unavailable')
  }

  async setLock(): Promise<void> {
    throw new Error('relay unavailable')
  }

  async getSettings(): Promise<null> {
    throw new Error('relay unavailable')
  }

  async setSettings(): Promise<void> {
    throw new Error('relay unavailable')
  }

  async getMaxParticipants(): Promise<null> {
    throw new Error('relay unavailable')
  }

  async setMaxParticipants(): Promise<void> {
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
    getLock: (room) => broker.getLock(room),
    setLock: (room, lock) => broker.setLock(room, lock),
    getSettings: (room) => broker.getSettings(room),
    setSettings: (room, settings) => broker.setSettings(room, settings),
    getMaxParticipants: (room) => broker.getMaxParticipants(room),
    setMaxParticipants: (room, maxParticipants) => broker.setMaxParticipants(room, maxParticipants),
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
        const participants = await broker.join(room, connectionId, clientId, displayName)
        joined = true
        if (ws.readyState !== WebSocket.OPEN) {
          await broker.leave(room, connectionId).catch(() => undefined)
          return
        }
        send({ type: 'presence', participants })
      } catch (error) {
        await cleanup()
        const code = error instanceof Error && error.message === 'room-full' ? 'room-full' : 'relay-failed'
        send({ type: 'error', code })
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

  if (request.method === 'POST') {
    await handleSetRoomConfig(request, response, broker)
    return
  }

  if (request.method !== 'GET') {
    writeJson(response, 405, { error: 'method-not-allowed' })
    return
  }

  const url = new URL(request.url ?? '/', 'http://localhost')
  const roomParam = url.searchParams.get('room')

  if (roomParam) {
    const room = validateRoom(roomParam)
    if (!room) {
      writeJson(response, 400, { error: 'invalid-room' })
      return
    }

    try {
      const [lock, settings, maxParticipants] = await Promise.all([
        broker.getLock(room),
        broker.getSettings(room),
        broker.getMaxParticipants(room),
      ])
      writeJson(response, 200, {
        locked: lock !== null,
        ...(lock ? { lock } : {}),
        ...(settings ? { settings } : {}),
        ...(maxParticipants !== null ? { maxParticipants } : {}),
      })
    } catch {
      writeJson(response, 503, { error: 'store-unavailable' })
    }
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

async function handleSetRoomConfig(
  request: IncomingMessage,
  response: ServerResponse,
  broker: RelayBroker,
): Promise<void> {
  const body = await readJsonBody(request)
  if (!isRecord(body) || body.action !== 'set-room-config') {
    writeJson(response, 400, { error: 'invalid-request' })
    return
  }

  const room = typeof body.room === 'string' ? validateRoom(body.room) : null
  const settings = parseRelayRoomSettings(body.settings)
  const lock = body.lock === undefined ? null : parseRelayRoomLock(body.lock)
  const maxParticipants =
    body.maxParticipants === undefined ? null : parseRelayMaxParticipants(body.maxParticipants)
  if (
    !room ||
    !settings ||
    (body.lock !== undefined && !lock) ||
    (body.maxParticipants !== undefined && maxParticipants === null)
  ) {
    writeJson(response, 400, { error: 'invalid-request' })
    return
  }

  try {
    await Promise.all([
      broker.setSettings(room, settings),
      ...(lock ? [broker.setLock(room, lock)] : []),
      ...(maxParticipants !== null ? [broker.setMaxParticipants(room, maxParticipants)] : []),
    ])
    writeJson(response, 200, { ok: true })
  } catch {
    writeJson(response, 503, { error: 'store-unavailable' })
  }
}

function readJsonBody(request: IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk) => {
      chunks.push(Buffer.from(chunk))
    })
    request.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown)
      } catch {
        resolve(null)
      }
    })
    request.on('error', () => resolve(null))
  })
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
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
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

function lockKey(room: string): string {
  return `nihil:relay:room:${room}:lock`
}

function settingsKey(room: string): string {
  return `nihil:relay:room:${room}:settings`
}

function maxParticipantsKey(room: string): string {
  return `nihil:relay:room:${room}:max-participants`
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

export function parseRelayRoomLock(value: unknown): RelayRoomLock | null {
  if (!isRecord(value)) return null
  if (typeof value.salt !== 'string' || typeof value.verifier !== 'string') return null
  if (!validateLockField(value.salt) || !validateLockField(value.verifier)) return null
  return { salt: value.salt, verifier: value.verifier }
}

export function parseRelayMaxParticipants(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null
  if (value < MIN_ROOM_PARTICIPANTS || value > MAX_ROOM_PARTICIPANTS) return null
  return value
}

export function parseRelayRoomSettings(value: unknown): RelayRoomSettings | null {
  if (!isRecord(value)) return null

  const burn = value.burnAfterReadMs
  const max = value.maxMessages
  let burnAfterReadMs: number | undefined
  let maxMessages: number | undefined

  if (burn !== undefined && burn !== null) {
    if (typeof burn !== 'number' || !BURN_AFTER_READ_OPTIONS_MS.includes(burn)) return null
    burnAfterReadMs = burn
  }
  if (max !== undefined && max !== null) {
    if (typeof max !== 'number' || !MAX_MESSAGES_OPTIONS.includes(max)) return null
    maxMessages = max
  }

  return {
    ...(burnAfterReadMs !== undefined ? { burnAfterReadMs } : {}),
    ...(maxMessages !== undefined ? { maxMessages } : {}),
  }
}

function validateLockField(value: string): boolean {
  return value.length > 0 && value.length <= 128 && /^[A-Za-z0-9_-]+$/.test(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
