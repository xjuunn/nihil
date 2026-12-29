<script setup lang="ts">
import { animate } from 'animejs'
import { computed, onMounted, ref } from 'vue'
import type { ChatMessage as ChatMessageModel } from '@nihil/domain'

const props = defineProps<{ message: ChatMessageModel }>()

const root = ref<HTMLElement | null>(null)
const isSelf = props.message.author === 'self'
const isSystem = props.message.kind === 'system' || props.message.author === 'system'
const receipt = computed<'sent' | 'read' | null>(() => {
  if (!isSelf || isSystem) return null
  if (props.message.status === 'read') return 'read'
  if (props.message.status === 'sent' || props.message.status === 'delivered') return 'sent'
  return null
})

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
    :data-message-id="message.id"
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
    <div
      v-else
      class="flex max-w-[85%] items-end gap-1 text-[15px] leading-relaxed sm:max-w-[78%]"
      :class="isSelf ? 'text-ink' : 'text-ink/60'"
    >
      <p class="min-w-0 whitespace-pre-wrap break-words">
        {{ message.text }}
      </p>
      <svg
        v-if="receipt"
        class="mb-[5px] h-3.5 w-[18px] shrink-0 text-muted"
        viewBox="0 0 18 14"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-linejoin="round"
        role="img"
        :aria-label="receipt === 'read' ? '已读' : '已发送'"
      >
        <path v-if="receipt === 'read'" d="M1 7.5 4.5 11 11 3.5" />
        <path v-if="receipt === 'read'" d="M6.5 7.5 10 11 16.5 3.5" />
        <path v-else d="M4 7.5 7.5 11 14 3.5" />
      </svg>
    </div>
  </li>
</template>
