<script setup lang="ts">
import { ChatSession } from '@nihil/application'
import { createPrivateRoom } from '@nihil/domain'
import {
  FallbackChatTransport,
  loadOrCreateSessionIdentity,
  RelayChatTransport,
  resolveRoomIdFromUrl,
  TrysteroChatTransport,
  WebCryptoMessageCipher,
} from '@nihil/infrastructure'
import { ChatPage } from '@nihil/ui'

const room = createPrivateRoom(resolveRoomIdFromUrl())
const identity = loadOrCreateSessionIdentity()
const cipher = new WebCryptoMessageCipher()
const transport = new FallbackChatTransport(
  new TrysteroChatTransport(cipher, { displayName: identity.displayName }),
  new RelayChatTransport(cipher, {
    createId: () => identity.clientId,
    displayName: identity.displayName,
  }),
)
const session = new ChatSession(transport, room)
</script>

<template>
  <ChatPage :session="session" />
</template>
