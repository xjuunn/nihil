import type { IncomingMessage, ServerResponse } from 'node:http'

export const RELAY_PATH = '/api/relay'

type RelayMode = 'p2p' | 'relay'

interface RelayParticipant {
  readonly id: string
  readonly displayName: string
}

interface RelayPollResult {
  readonly mode: RelayMode
  readonly participants: readonly RelayParticipant[]
  readonly messages: readonly string[]
}

interface RelayClientRecord {
  readonly displayName: string
  readonly lastSeen: number
}

interface ClientInput {
  readonly room: string
  readonly client: string
}

interface PollInput extends ClientInput {
  readonly displayName: string
}

interface SendInput extends ClientInput {
  readonly payload: string
}

interface RelayStore {
  readonly kind: 'memory' | 'redis'
  poll(input: PollInput): Promise<RelayPollResult>
  send(input: SendInput): Promise<void>
  activate(input: ClientInput): Promise<void>
  leave(input: ClientInput): Promise<void>
}

interface RelayHandler {
  fetch(request: Request): Promise<Response>
}

type RedisCommand = readonly (string | number)[]

const ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/
const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{16,128}$/
const MAX_DISPLAY_NAME_LENGTH = 64
const MAX_PAYLOAD_LENGTH = 65_536
const MAX_BODY_BYTES = 96 * 1024
const MAX_CLIENTS_PER_ROOM = 64
const MAX_INBOX_MESSAGES = 100
const MAX_POLL_MESSAGES = 100
const CLIENT_TIMEOUT_MS = 10_000
const INBOX_TTL_SECONDS = 180
const ROOM_TTL_SECONDS = 86_400
const MODE_TTL_SECONDS = 600
const MODE_RELAY = 'relay'

class RelayHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

class MemoryRelayStore implements RelayStore {
  readonly kind = 'memory' as const
  private readonly rooms = new Map<
    string,
    {
      clients: Map<string, RelayClientRecord>
      mode: boolean
      modeExpiresAt: number
      inboxes: Map<string, string[]>
    }
  >()

  async poll(input: PollInput): Promise<RelayPollResult> {
    const now = Date.now()
    const room = this.rooms.get(input.room) ?? {
      clients: new Map<string, RelayClientRecord>(),
      mode: false,
      modeExpiresAt: 0,
      inboxes: new Map<string, string[]>(),
    }
    this.rooms.set(input.room, room)

    this.prune(room, now)

    if (!room.clients.has(input.client) && room.clients.size >= MAX_CLIENTS_PER_ROOM) {
      throw new RelayHttpError(409, 'room-full')
    }

    room.clients.set(input.client, {
      displayName: input.displayName,
      lastSeen: now,
    })

    if (room.mode && room.modeExpiresAt <= now) {
      room.mode = false
      room.modeExpiresAt = 0
    } else if (room.mode) {
      room.modeExpiresAt = now + MODE_TTL_SECONDS * 1000
    }

    const inbox = room.inboxes.get(input.client) ?? []
    const messages = inbox.splice(0, MAX_POLL_MESSAGES)

    return {
      mode: room.mode ? 'relay' : 'p2p',
      participants: this.participants(room),
      messages,
    }
  }

  async send(input: SendInput): Promise<void> {
    const now = Date.now()
    const room = this.rooms.get(input.room)
    if (!room) throw new RelayHttpError(409, 'relay-inactive')

    this.prune(room, now)
    const sender = room.clients.get(input.client)
    if (!sender) throw new RelayHttpError(409, 'relay-inactive')
    if (!room.mode || room.modeExpiresAt <= now) {
      throw new RelayHttpError(409, 'relay-inactive')
    }

    room.modeExpiresAt = now + MODE_TTL_SECONDS * 1000

    for (const id of room.clients.keys()) {
      if (id === input.client) continue

      const inbox = room.inboxes.get(id) ?? []
      inbox.push(input.payload)
      if (inbox.length > MAX_INBOX_MESSAGES) {
        inbox.splice(0, inbox.length - MAX_INBOX_MESSAGES)
      }
      room.inboxes.set(id, inbox)
    }
  }

  async activate(input: ClientInput): Promise<void> {
    const now = Date.now()
    const room = this.rooms.get(input.room)
    if (!room) throw new RelayHttpError(409, 'relay-inactive')

    this.prune(room, now)
    if (!room.clients.has(input.client)) throw new RelayHttpError(409, 'relay-inactive')

    room.mode = true
    room.modeExpiresAt = now + MODE_TTL_SECONDS * 1000
  }

  async leave(input: ClientInput): Promise<void> {
    const room = this.rooms.get(input.room)
    if (!room) return

    room.clients.delete(input.client)
    room.inboxes.delete(input.client)

    if (room.clients.size === 0) {
      this.rooms.delete(input.room)
    }
  }

  private prune(
    room: {
      clients: Map<string, RelayClientRecord>
      inboxes: Map<string, string[]>
    },
    now: number,
  ): void {
    for (const [id, record] of room.clients) {
      if (now - record.lastSeen <= CLIENT_TIMEOUT_MS) continue
      room.clients.delete(id)
      room.inboxes.delete(id)
    }
  }

  private participants(room: {
    clients: Map<string, RelayClientRecord>
  }): RelayParticipant[] {
    return [...room.clients.entries()].map(([id, record]) => ({
      id,
      displayName: record.displayName,
    }))
  }
}

class UpstashRelayStore implements RelayStore {
  readonly kind = 'redis' as const
  private readonly baseUrl: string

  constructor(
    baseUrl: string,
    private readonly token: string,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/g, '')
  }

  async poll(input: PollInput): Promise<RelayPollResult> {
    const now = Date.now()
    const clientsKey = roomKey(input.room, 'clients')
    const replies = await this.pipeline([
      ['HSET', clientsKey, input.client, encodeClientRecord(input.displayName, now)],
      ['EXPIRE', clientsKey, ROOM_TTL_SECONDS],
      ['HGETALL', clientsKey],
      ['GET', roomKey(input.room, 'mode')],
      ['LPOP', inboxKey(input.room, input.client), MAX_POLL_MESSAGES],
    ])

    const clients = parseClientMap(replies[2])
    if (clients.size > MAX_CLIENTS_PER_ROOM) {
      await this.pipeline([['HDEL', clientsKey, input.client]])
      throw new RelayHttpError(409, 'room-full')
    }

    const nowAfter = Date.now()
    const stale = [...clients.entries()]
      .filter(
        ([id, record]) =>
          id !== input.client && nowAfter - record.lastSeen > CLIENT_TIMEOUT_MS,
      )
      .map(([id]) => id)

    for (const id of stale) clients.delete(id)

    const mode = replies[3] === MODE_RELAY ? 'relay' : 'p2p'
    const cleanup: RedisCommand[] = []
    if (stale.length > 0) cleanup.push(['HDEL', clientsKey, ...stale])
    if (mode === 'relay') cleanup.push(['EXPIRE', roomKey(input.room, 'mode'), MODE_TTL_SECONDS])
    if (cleanup.length > 0) await this.pipeline(cleanup)

    return {
      mode,
      participants: [...clients.entries()].map(([id, record]) => ({
        id,
        displayName: record.displayName,
      })),
      messages: parseStringArray(replies[4]),
    }
  }

  async send(input: SendInput): Promise<void> {
    const now = Date.now()
    const clientsKey = roomKey(input.room, 'clients')
    const modeKey = roomKey(input.room, 'mode')
    const replies = await this.pipeline([
      ['HGET', clientsKey, input.client],
      ['GET', modeKey],
      ['HGETALL', clientsKey],
    ])

    const sender = parseClientRecord(replies[0])
    if (!sender || now - sender.lastSeen > CLIENT_TIMEOUT_MS) {
      throw new RelayHttpError(409, 'relay-inactive')
    }
    if (replies[1] !== MODE_RELAY) throw new RelayHttpError(409, 'relay-inactive')

    const clients = parseClientMap(replies[2])
    const commands: RedisCommand[] = []
    for (const [id, record] of clients) {
      if (id === input.client) continue
      if (now - record.lastSeen > CLIENT_TIMEOUT_MS) continue

      const key = inboxKey(input.room, id)
      commands.push(
        ['RPUSH', key, input.payload],
        ['EXPIRE', key, INBOX_TTL_SECONDS],
        ['LTRIM', key, -MAX_INBOX_MESSAGES, -1],
      )
    }

    if (commands.length > 0) {
      commands.push(['EXPIRE', modeKey, MODE_TTL_SECONDS])
      await this.pipeline(commands)
    }
  }

  async activate(input: ClientInput): Promise<void> {
    const clientsKey = roomKey(input.room, 'clients')
    const sender = parseClientRecord(await this.command(['HGET', clientsKey, input.client]))
    if (!sender || Date.now() - sender.lastSeen > CLIENT_TIMEOUT_MS) {
      throw new RelayHttpError(409, 'relay-inactive')
    }

    await this.command(['SET', roomKey(input.room, 'mode'), MODE_RELAY, 'EX', MODE_TTL_SECONDS])
  }

  async leave(input: ClientInput): Promise<void> {
    const clientsKey = roomKey(input.room, 'clients')
    const replies = await this.pipeline([
      ['HDEL', clientsKey, input.client],
      ['DEL', inboxKey(input.room, input.client)],
      ['HLEN', clientsKey],
    ])

    if (parseNumber(replies[2]) === 0) {
      await this.command(['DEL', roomKey(input.room, 'mode')])
    }
  }

  private async command(args: RedisCommand): Promise<unknown> {
    const reply = await this.request<{ result?: unknown }>(this.baseUrl, args)
    return reply.result
  }

  private async pipeline(commands: readonly RedisCommand[]): Promise<unknown[]> {
    const replies = await this.request<unknown[]>(`${this.baseUrl}/pipeline`, commands)
    return replies.map((reply) => {
      if (isRecord(reply)) {
        if (typeof reply.error === 'string') throw new Error('redis pipeline failed')
        return reply.result
      }
      return undefined
    })
  }

  private async request<T>(url: string, body: unknown): Promise<T> {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })

    let payload: unknown
    try {
      payload = await response.json()
    } catch {
      throw new Error('redis response was not json')
    }

    if (!response.ok) throw new Error('redis request failed')
    if (isRecord(payload) && typeof payload.error === 'string') {
      throw new Error('redis request failed')
    }

    return payload as T
  }
}

export function createMemoryRelayStore(): RelayStore {
  return new MemoryRelayStore()
}

export function resolveRelayStore(
  env: Record<string, string | undefined> = process.env,
): RelayStore | null {
  if (env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN) {
    return new UpstashRelayStore(env.UPSTASH_REDIS_REST_URL, env.UPSTASH_REDIS_REST_TOKEN)
  }
  if (env.KV_REST_API_URL && env.KV_REST_API_TOKEN) {
    return new UpstashRelayStore(env.KV_REST_API_URL, env.KV_REST_API_TOKEN)
  }

  if (env.VERCEL_ENV === 'production' || env.VERCEL_ENV === 'preview') return null
  return new MemoryRelayStore()
}

export function createRelayHandler(store?: RelayStore | null): RelayHandler {
  const resolved = store === undefined ? resolveRelayStore() : store
  return {
    fetch: (request) => handleRelayRequest(request, resolved),
  }
}

export function createRelayMiddleware(handler: RelayHandler) {
  return (request: IncomingMessage, response: ServerResponse, next: (error?: unknown) => void) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (url.pathname !== RELAY_PATH) {
      next()
      return
    }

    void forwardToHandler(request, response, handler, url)
  }
}

async function forwardToHandler(
  request: IncomingMessage,
  response: ServerResponse,
  handler: RelayHandler,
  url: URL,
): Promise<void> {
  try {
    const method = request.method ?? 'GET'
    const headers = new Headers()
    for (const [key, value] of Object.entries(request.headers)) {
      if (value === undefined) continue
      headers.set(key, Array.isArray(value) ? value.join(', ') : value)
    }

    const body =
      method === 'GET' || method === 'HEAD' ? undefined : await readRequestBody(request)
    const fetchRequest = new Request(url, {
      method,
      headers,
      body,
    })
    const fetchResponse = await handler.fetch(fetchRequest)

    response.statusCode = fetchResponse.status
    fetchResponse.headers.forEach((value, key) => {
      response.setHeader(key, value)
    })
    response.end(Buffer.from(await fetchResponse.arrayBuffer()))
  } catch {
    if (!response.headersSent) {
      response.statusCode = 500
      response.setHeader('Content-Type', 'application/json; charset=utf-8')
    }
    response.end(JSON.stringify({ error: 'relay-failed' }))
  }
}

async function readRequestBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array))
  }
  return Buffer.concat(chunks)
}

async function handleRelayRequest(
  request: Request,
  store: RelayStore | null,
): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders() })
  }

  if (request.method === 'GET') {
    return jsonResponse(
      { ok: store !== null, store: store?.kind ?? 'unavailable' },
      store ? 200 : 503,
    )
  }

  if (request.method !== 'POST') {
    return jsonResponse({ error: 'method-not-allowed' }, 405)
  }

  if (!store) return jsonResponse({ error: 'relay-unavailable' }, 503)

  let body: unknown
  try {
    const raw = await request.text()
    if (raw.length > MAX_BODY_BYTES) return jsonResponse({ error: 'payload-too-large' }, 413)
    body = JSON.parse(raw)
  } catch {
    return jsonResponse({ error: 'invalid-json' }, 400)
  }

  if (!isRecord(body)) return jsonResponse({ error: 'invalid-request' }, 400)

  try {
    const action = parseString(body.action, 32)
    if (!action) return jsonResponse({ error: 'invalid-action' }, 400)

    if (action === 'poll') {
      const result = await store.poll({
        room: parseRoom(body.room),
        client: parseId(body.client, 'client'),
        displayName: parseDisplayName(body.displayName),
      })
      return jsonResponse(result)
    }

    if (action === 'send') {
      const payload = parsePayload(body.payload)
      await store.send({
        room: parseRoom(body.room),
        client: parseId(body.client, 'client'),
        payload,
      })
      return new Response(null, { status: 204, headers: corsHeaders() })
    }

    if (action === 'activate') {
      await store.activate({
        room: parseRoom(body.room),
        client: parseId(body.client, 'client'),
      })
      return new Response(null, { status: 204, headers: corsHeaders() })
    }

    if (action === 'leave') {
      await store.leave({
        room: parseRoom(body.room),
        client: parseId(body.client, 'client'),
      })
      return new Response(null, { status: 204, headers: corsHeaders() })
    }

    return jsonResponse({ error: 'invalid-action' }, 400)
  } catch (error) {
    if (error instanceof RelayHttpError) {
      return jsonResponse({ error: error.message }, error.status)
    }
    return jsonResponse({ error: 'relay-failed' }, 500)
  }
}

function roomKey(room: string, suffix: string): string {
  return `nihil:relay:room:${room}:${suffix}`
}

function inboxKey(room: string, client: string): string {
  return roomKey(room, `inbox:${client}`)
}

function encodeClientRecord(displayName: string, lastSeen: number): string {
  return JSON.stringify({ displayName, lastSeen })
}

function parseClientMap(value: unknown): Map<string, RelayClientRecord> {
  const clients = new Map<string, RelayClientRecord>()
  if (Array.isArray(value)) {
    for (let index = 0; index + 1 < value.length; index += 2) {
      const id = typeof value[index] === 'string' ? value[index] : ''
      const record = parseClientRecord(value[index + 1])
      if (id && record) clients.set(id, record)
    }
  } else if (isRecord(value)) {
    for (const [id, raw] of Object.entries(value)) {
      const record = parseClientRecord(raw)
      if (record) clients.set(id, record)
    }
  }
  return clients
}

function parseClientRecord(value: unknown): RelayClientRecord | null {
  if (typeof value === 'string') {
    try {
      return parseClientRecord(JSON.parse(value) as unknown)
    } catch {
      return null
    }
  }

  if (!isRecord(value)) return null
  if (typeof value.displayName !== 'string' || typeof value.lastSeen !== 'number') return null
  if (!Number.isFinite(value.lastSeen)) return null
  return { displayName: value.displayName, lastSeen: value.lastSeen }
}

function parseStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

function parseNumber(value: unknown): number {
  if (typeof value === 'number') return value
  if (typeof value === 'string') return Number(value)
  return 0
}

function parseString(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxLength) return null
  return trimmed
}

function parseRoom(value: unknown): string {
  if (typeof value !== 'string' || !ROOM_ID_PATTERN.test(value)) {
    throw new RelayHttpError(400, 'invalid-room')
  }
  return value
}

function parseId(value: unknown, field: string): string {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) {
    throw new RelayHttpError(400, `invalid-${field}`)
  }
  return value
}

function parseDisplayName(value: unknown): string {
  const name = parseString(value, MAX_DISPLAY_NAME_LENGTH)
  if (!name) throw new RelayHttpError(400, 'invalid-display-name')
  return name
}

function parsePayload(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PAYLOAD_LENGTH) {
    throw new RelayHttpError(400, 'invalid-payload')
  }
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function corsHeaders(): Headers {
  return new Headers({
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Max-Age': '86400',
    'Cache-Control': 'no-store',
  })
}

function jsonResponse(body: unknown, status = 200): Response {
  const headers = corsHeaders()
  headers.set('Content-Type', 'application/json; charset=utf-8')
  return new Response(JSON.stringify(body), { status, headers })
}
