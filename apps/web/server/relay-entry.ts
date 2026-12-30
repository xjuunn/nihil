import { upgradeWebSocket } from '@vercel/functions'
import type { WebSocket } from 'ws'
import {
  createRelayRuntime,
  parseRelayMaxParticipants,
  parseRelayRoomLock,
  parseRelayRoomSettings,
  RELAY_PATH,
  type RelayRuntime,
} from './relay.js'

export { RELAY_PATH }

let runtime: RelayRuntime | null = null

function getRuntime(): RelayRuntime {
  if (!runtime) runtime = createRelayRuntime()
  return runtime
}

export function GET(request: Request): Promise<Response> | Response {
  if (request.headers.get('upgrade')?.toLowerCase() === 'websocket') {
    return upgradeWebSocket(
      (ws) => {
        getRuntime().attachSocket(ws as WebSocket)
      },
      { maxPayload: 96 * 1024 },
    )
  }

  const url = new URL(request.url)
  const room = url.searchParams.get('room')

  if (room) {
    if (!isValidRoom(room)) return jsonResponse({ error: 'invalid-room' }, 400)

    const current = getRuntime()
    return Promise.all([
      current.getLock(room),
      current.getSettings(room),
      current.getMaxParticipants(room),
    ])
      .then(([lock, settings, maxParticipants]) =>
        jsonResponse(
          {
            locked: lock !== null,
            ...(lock ? { lock } : {}),
            ...(settings ? { settings } : {}),
            ...(maxParticipants !== null ? { maxParticipants } : {}),
          },
          200,
        ),
      )
      .catch(() => jsonResponse({ error: 'store-unavailable' }, 503))
  }

  return handleHealth(request)
}

export async function POST(request: Request): Promise<Response> {
  let body: unknown = null
  try {
    body = await request.json()
  } catch {
    body = null
  }

  if (!isRecord(body) || body.action !== 'set-room-config') {
    return jsonResponse({ error: 'invalid-request' }, 400)
  }

  const room = typeof body.room === 'string' && isValidRoom(body.room) ? body.room : null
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
    return jsonResponse({ error: 'invalid-request' }, 400)
  }

  const current = getRuntime()
  try {
    await Promise.all([
      current.setSettings(room, settings),
      ...(lock ? [current.setLock(room, lock)] : []),
      ...(maxParticipants !== null ? [current.setMaxParticipants(room, maxParticipants)] : []),
    ])
    return jsonResponse({ ok: true }, 200)
  } catch {
    return jsonResponse({ error: 'store-unavailable' }, 503)
  }
}

export function OPTIONS(): Response {
  return new Response(null, { status: 204, headers: corsHeaders() })
}

async function handleHealth(_request: Request): Promise<Response> {
  const runtime = getRuntime()
  const healthy = await runtime.health()
  return jsonResponse({ ok: healthy, store: runtime.kind }, healthy ? 200 : 503)
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(), 'Content-Type': 'application/json; charset=utf-8' },
  })
}

function corsHeaders(): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Max-Age': '86400',
    'Cache-Control': 'no-store',
  }
}

const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{16,128}$/

function isValidRoom(value: string): boolean {
  return ROOM_ID_PATTERN.test(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export default {
  fetch(request: Request): Promise<Response> | Response {
    if (request.method === 'GET') return GET(request)
    if (request.method === 'OPTIONS') return OPTIONS()
    return POST(request)
  },
}
