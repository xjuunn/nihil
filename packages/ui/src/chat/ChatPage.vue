<script setup lang="ts">
import { animate } from 'animejs'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import type { ChatSession } from '@nihil/application'
import ChatComposer from './components/ChatComposer.vue'
import ChatMenu from './components/ChatMenu.vue'
import ChatMessage from './components/ChatMessage.vue'
import { useChat } from './composables/useChat'
import { useContentProtection } from './composables/useContentProtection'
import { useReadReceipts } from './composables/useReadReceipts'
import { useVisualViewport } from './composables/useVisualViewport'
import { formatChatError } from './errorMessage'

const props = defineProps<{ session: ChatSession }>()

const { state, sendMessage, updateSettings, markMessagesRead } = useChat(props.session)
const { height: viewportHeight, style: shellStyle } = useVisualViewport()

const shell = ref<HTMLElement | null>(null)
const scroller = ref<HTMLElement | null>(null)

useReadReceipts(scroller, () => state.value.messages, markMessagesRead)
useContentProtection()

const canSend = computed(() => state.value.status === 'connected')
const hasOtherParticipants = computed(() =>
  state.value.participants.some((participant) => !participant.isSelf),
)
const errorMessage = computed(() =>
  state.value.status === 'error' && state.value.error
    ? formatChatError(state.value.error)
    : null,
)

function scrollToBottom(smooth = true) {
  const element = scroller.value
  if (!element) return

  element.scrollTo({
    top: element.scrollHeight,
    behavior: smooth ? 'smooth' : 'auto',
  })
}

async function handleSend(text: string): Promise<boolean> {
  const sent = await sendMessage(text)
  if (!sent) return false

  await nextTick()
  scrollToBottom()
  return true
}

watch(
  () => state.value.messages.length,
  async () => {
    await nextTick()
    scrollToBottom()
  },
)

watch(viewportHeight, async () => {
  await nextTick()
  scrollToBottom(false)
})

watch(hasOtherParticipants, async () => {
  await nextTick()
  scrollToBottom(false)
})

onMounted(() => {
  const element = shell.value
  if (!element) return

  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    element.style.opacity = '1'
    return
  }

  animate(element, {
    opacity: [0, 1],
    translateY: [8, 0],
    duration: 600,
    ease: 'outExpo',
  })
})
</script>

<template>
  <div
    ref="shell"
    class="fixed inset-x-0 top-0 flex h-dvh w-full justify-center overflow-hidden opacity-0"
    :style="shellStyle"
  >
    <div class="relative flex h-full w-full max-w-2xl flex-col">
      <nav
        v-if="hasOtherParticipants"
        class="flex shrink-0 justify-end px-5 pt-[max(1rem,env(safe-area-inset-top))] sm:px-7"
        aria-label="顶部菜单"
      >
        <ChatMenu
          :connection="state.connection"
          :status="state.status"
          :participants="state.participants"
          :room-id="state.roomId"
          :settings="state.settings"
          :update-settings="updateSettings"
        />
      </nav>

      <main
        ref="scroller"
        class="scrollbar-none flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-5 sm:px-7"
        :class="
          hasOtherParticipants
            ? 'pt-2'
            : 'pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))]'
        "
        aria-label="聊天记录"
      >
        <ol
          v-if="state.messages.length"
          class="mt-auto flex flex-col gap-2.5 pb-2"
          aria-live="polite"
          aria-relevant="additions"
          aria-label="消息列表"
        >
          <ChatMessage v-for="message in state.messages" :key="message.id" :message="message" />
        </ol>
      </main>

      <p
        v-if="errorMessage"
        class="px-5 text-center text-xs text-red-300/70 sm:px-7"
        :class="hasOtherParticipants ? 'pb-1' : 'pb-[max(1rem,env(safe-area-inset-bottom))]'"
        role="alert"
      >
        {{ errorMessage }}
      </p>

      <ChatComposer v-if="hasOtherParticipants" :ready="canSend" :send="handleSend" />
    </div>
  </div>
</template>
