import { upgradeWebSocket } from '@vercel/functions'
import type { WebSocket } from 'ws'
import { createRelayRuntime, RELAY_PATH, type RelayRuntime } from './relay.js'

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

  return handleHealth(request)
}

export function POST(): Response {
  return jsonResponse({ error: 'upgrade-required' }, 426)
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
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Max-Age': '86400',
    'Cache-Control': 'no-store',
  }
}

export default {
  fetch(request: Request): Promise<Response> | Response {
    if (request.method === 'GET') return GET(request)
    if (request.method === 'OPTIONS') return OPTIONS()
    return POST()
  },
}
