<script setup lang="ts">
import { onMounted, onUnmounted, shallowRef } from 'vue'
import { ChatSession } from '@nihil/application'
import { createPrivateRoom, createRoomId, type RoomConfigInput } from '@nihil/domain'
import {
  FallbackChatTransport,
  loadOrCreateSessionIdentity,
  readRoomIdFromPath,
  RelayChatTransport,
  RelayRoomConfigClient,
  roomPath,
  TrysteroChatTransport,
  updateSessionIdentityDisplayName,
  WebCryptoMessageCipher,
} from '@nihil/infrastructure'
import { ChatPage, HomePage, useContentProtection } from '@nihil/ui'
import { isTauriRuntime, resolveRelayEndpoint } from './platform'

type Route = { readonly name: 'home' } | { readonly name: 'room'; readonly roomId: string }

let identity = loadOrCreateSessionIdentity()
const tauriRuntime = isTauriRuntime()
const relayEndpoint = resolveRelayEndpoint()
const configClient = new RelayRoomConfigClient({ endpoint: relayEndpoint })

const route = shallowRef<Route>(readRoute())
const session = shallowRef<ChatSession | null>(null)
const displayName = shallowRef(identity.displayName)
const pendingPasswords = new Map<string, string>()
let activeRoomId: string | null = null

useContentProtection()

function readRoute(): Route {
  if (tauriRuntime) {
    const hash = window.location.hash.replace(/^#/, '')
    const roomId = readRoomIdFromPath(hash)
    return roomId ? { name: 'room', roomId } : { name: 'home' }
  }
  const roomId = readRoomIdFromPath(window.location.pathname)
  return roomId ? { name: 'room', roomId } : { name: 'home' }
}

function roomLocation(roomId: string): string {
  return tauriRuntime ? `#/room/${encodeURIComponent(roomId)}` : roomPath(roomId)
}

function createSession(roomId: string): ChatSession {
  const password = pendingPasswords.get(roomId)
  pendingPasswords.delete(roomId)

  const room = createPrivateRoom(roomId, password)
  const cipher = new WebCryptoMessageCipher()
  const transport = new FallbackChatTransport(
    new TrysteroChatTransport(cipher, { displayName: identity.displayName }),
    new RelayChatTransport(cipher, {
      createId: () => identity.clientId,
      displayName: identity.displayName,
      endpoint: relayEndpoint,
    }),
  )
  return new ChatSession(transport, room, { configStore: configClient })
}

function openRoom(roomId: string): void {
  window.history.pushState(null, '', roomLocation(roomId))
  route.value = { name: 'room', roomId }
  startSession(roomId)
}

function startSession(roomId: string): void {
  if (activeRoomId === roomId && session.value) return
  void session.value?.disconnect()
  activeRoomId = roomId
  session.value = createSession(roomId)
}

function leaveRoom(): void {
  void session.value?.disconnect()
  session.value = null
  activeRoomId = null
}

function syncRoute(): void {
  const next = readRoute()
  route.value = next
  if (next.name === 'room') {
    startSession(next.roomId)
    return
  }
  leaveRoom()
  if (!tauriRuntime && window.location.pathname !== '/') {
    window.history.replaceState(null, '', '/')
  }
}

async function handleUpdateDisplayName(name: string): Promise<boolean> {
  const next = updateSessionIdentityDisplayName(identity, name)
  if (!next) return false
  identity = next
  displayName.value = next.displayName
  return true
}

async function handleCreateRoom(input: RoomConfigInput): Promise<boolean> {
  try {
    const roomId = createRoomId()
    await configClient.create(roomId, input)
    if (input.password) pendingPasswords.set(roomId, input.password)
    openRoom(roomId)
    return true
  } catch {
    return false
  }
}

function handleJoinRoom(roomId: string): void {
  openRoom(roomId)
}

if (route.value.name === 'room') {
  startSession(route.value.roomId)
} else if (!tauriRuntime && window.location.pathname !== '/') {
  window.history.replaceState(null, '', '/')
}

onMounted(() => {
  window.addEventListener('popstate', syncRoute)
  if (tauriRuntime) window.addEventListener('hashchange', syncRoute)
})

onUnmounted(() => {
  window.removeEventListener('popstate', syncRoute)
  if (tauriRuntime) window.removeEventListener('hashchange', syncRoute)
  leaveRoom()
})
</script>

<template>
  <HomePage
    v-if="route.name === 'home'"
    :display-name="displayName"
    :update-display-name="handleUpdateDisplayName"
    :create-room="handleCreateRoom"
    :join-room="handleJoinRoom"
  />
  <ChatPage v-else-if="session" :session="session" />
</template>
