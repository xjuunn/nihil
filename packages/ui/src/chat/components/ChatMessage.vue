<script setup lang="ts">
import { animate } from 'animejs'
import { onMounted, ref } from 'vue'
import type { ChatMessage as ChatMessageModel } from '@nihil/domain'

const props = defineProps<{ message: ChatMessageModel }>()

const root = ref<HTMLElement | null>(null)
const isSelf = props.message.author === 'self'
const isSystem = props.message.kind === 'system' || props.message.author === 'system'

onMounted(() => {
  const element = root.value
  if (!element) return

  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    element.style.opacity = '1'
    return
  }

  animate(element, {
    opacity: [0, 1],
    translateY: [8, 0],
    duration: 380,
    ease: 'outExpo',
  })
})
</script>

<template>
  <li
    ref="root"
    class="flex will-change-transform"
    :class="isSystem ? 'justify-center' : isSelf ? 'justify-end' : 'justify-start'"
    style="opacity: 0"
  >
    <p
      v-if="isSystem"
      class="max-w-[90%] text-center text-xs leading-relaxed text-muted"
    >
      {{ message.text }}
    </p>
    <p
      v-else
      class="max-w-[85%] whitespace-pre-wrap break-words text-[15px] leading-relaxed sm:max-w-[78%]"
      :class="isSelf ? 'text-ink' : 'text-ink/60'"
    >
      {{ message.text }}
    </p>
  </li>
</template>
