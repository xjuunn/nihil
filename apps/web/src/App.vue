<script setup lang="ts">
import { ChatSession } from '@nihil/application'
import { resolveRoomIdFromUrl, TrysteroChatTransport } from '@nihil/infrastructure'
import { ChatPage } from '@nihil/ui'

const roomId = resolveRoomIdFromUrl()
const session = new ChatSession(new TrysteroChatTransport(), roomId)
</script>

<template>
  <ChatPage :session="session" />
</template>
