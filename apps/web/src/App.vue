<script setup lang="ts">
import { ChatSession } from '@nihil/application'
import { createPrivateRoom } from '@nihil/domain'
import { resolveRoomIdFromUrl, TrysteroChatTransport } from '@nihil/infrastructure'
import { ChatPage } from '@nihil/ui'

const room = createPrivateRoom(resolveRoomIdFromUrl())
const session = new ChatSession(new TrysteroChatTransport(), room)
</script>

<template>
  <ChatPage :session="session" />
</template>
