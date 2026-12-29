import { toBase64Url } from '../crypto/base64url'

const encoder = new TextEncoder()
const RELAY_ROOM_DOMAIN = 'nihil/relay/room/v1\0'

export async function deriveRelayRoomId(roomId: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode(`${RELAY_ROOM_DOMAIN}${roomId}`),
  )

  return toBase64Url(new Uint8Array(digest))
}
