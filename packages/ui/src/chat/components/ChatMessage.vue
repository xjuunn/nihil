<script setup lang="ts">
import { animate } from 'animejs'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { ChatMessage as ChatMessageModel } from '@nihil/domain'

const props = withDefaults(
  defineProps<{
    message: ChatMessageModel
    leaving?: boolean
    showReceipt?: boolean
  }>(),
  { leaving: false, showReceipt: true },
)

const emit = defineEmits<{ exitComplete: [] }>()

const root = ref<HTMLElement | null>(null)
const isSelf = props.message.author === 'self'
const isSystem = props.message.kind === 'system' || props.message.author === 'system'
const receipt = computed<'sent' | 'read' | null>(() => {
  if (!props.showReceipt || !isSelf || isSystem) return null
  if (props.message.status === 'read') return 'read'
  if (props.message.status === 'sent' || props.message.status === 'delivered') return 'sent'
  return null
})

let enterAnimation: ReturnType<typeof animate> | null = null
let exitAnimation: ReturnType<typeof animate> | null = null
let exitCompleteEmitted = false

function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function completeExit(): void {
  if (exitCompleteEmitted) return
  exitCompleteEmitted = true
  emit('exitComplete')
}

function playExit(element: HTMLElement): void {
  if (exitAnimation) return
  if (prefersReducedMotion()) {
    completeExit()
    return
  }

  enterAnimation?.cancel()
  enterAnimation = null

  const currentHeight = element.getBoundingClientRect().height
  const currentOpacity = Number(window.getComputedStyle(element).opacity)
  const parent = element.parentElement
  const gap = parent ? Number.parseFloat(window.getComputedStyle(parent).rowGap) || 0 : 0
  const collapseGap = gap > 0 && element.nextElementSibling !== null

  element.style.height = `${currentHeight}px`
  element.style.overflow = 'hidden'
  element.style.pointerEvents = 'none'

  exitAnimation = animate(element, {
    opacity: [Number.isFinite(currentOpacity) ? currentOpacity : 1, 0],
    height: [currentHeight, 0],
    translateY: [0, -4],
    ...(collapseGap ? { marginBottom: [0, -gap] } : {}),
    duration: 220,
    ease: 'outQuad',
    onComplete: () => {
      exitAnimation = null
      completeExit()
    },
  })
}

watch(
  () => props.leaving,
  (leaving) => {
    if (!leaving) return
    const element = root.value
    if (!element) return
    playExit(element)
  },
)

onMounted(() => {
  const element = root.value
  if (!element) return

  if (prefersReducedMotion()) {
    element.style.opacity = '1'
    if (props.leaving) completeExit()
    return
  }

  if (props.leaving) {
    element.style.opacity = '1'
    playExit(element)
    return
  }

  enterAnimation = animate(element, {
    opacity: [0, 1],
    translateY: [8, 0],
    duration: 380,
    ease: 'outExpo',
    onComplete: () => {
      enterAnimation = null
    },
  })
})

onBeforeUnmount(() => {
  enterAnimation?.cancel()
  enterAnimation = null
  exitAnimation?.cancel()
  exitAnimation = null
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
        class="mb-[5px] h-2.5 w-[13px] shrink-0 text-muted opacity-60"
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
