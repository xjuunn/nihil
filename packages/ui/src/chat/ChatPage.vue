<script setup lang="ts">
import { animate } from 'animejs'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import type { ChatSession } from '@nihil/application'
import type { ChatMessage as ChatMessageModel } from '@nihil/domain'
import ChatComposer from './components/ChatComposer.vue'
import ChatMessage from './components/ChatMessage.vue'
import { useChat } from './composables/useChat'
import { useFocusBlur } from './composables/useFocusBlur'
import { useReadReceipts } from './composables/useReadReceipts'
import { useVisualViewport } from './composables/useVisualViewport'
import { formatChatError } from './errorMessage'

const props = defineProps<{ session: ChatSession }>()

const { state, sendMessage, markMessagesRead } = useChat(props.session)
const { height: viewportHeight, style: shellStyle } = useVisualViewport()

const shell = ref<HTMLElement | null>(null)
const scroller = ref<HTMLElement | null>(null)
const renderedMessages = ref<ChatMessageModel[]>([])
const leavingMessageIds = ref<Set<string>>(new Set())

useReadReceipts(scroller, () => state.value.messages, markMessagesRead)
const hasOtherParticipants = computed(() =>
  state.value.participants.some((participant) => !participant.isSelf),
)
const { blurred } = useFocusBlur()
const content = ref<HTMLElement | null>(null)
let blurAmount = 0
let blurAnimation: ReturnType<typeof animate> | null = null

function applyBlur(): void {
  const element = content.value
  if (!element) return
  element.style.filter = blurAmount > 0 ? `blur(${blurAmount}px)` : ''
}

function updateBlur(): void {
  const target = blurred.value && hasOtherParticipants.value ? 16 : 0
  blurAnimation?.cancel()
  blurAnimation = null
  if (prefersReducedMotion()) {
    blurAmount = target
    applyBlur()
    return
  }
  const state = { value: blurAmount }
  blurAnimation = animate(state, {
    value: target,
    duration: target > blurAmount ? 260 : 200,
    ease: target > blurAmount ? 'outExpo' : 'inQuad',
    onUpdate: () => {
      blurAmount = state.value
      applyBlur()
    },
    onComplete: () => {
      blurAmount = target
      applyBlur()
      blurAnimation = null
    },
  })
}

watch([blurred, hasOtherParticipants], updateBlur)

const canSend = computed(
  () => state.value.status === 'connected' || state.value.status === 'locked',
)
const showComposer = computed(
  () => hasOtherParticipants.value || state.value.status === 'locked',
)
const showAloneState = computed(() => state.value.status === 'waiting')
const aloneConfigRows = computed(() => {
  const burnAfterReadMs = state.value.settings.burnAfterReadMs
  const maxMessages = state.value.settings.maxMessages
  const maxParticipants = state.value.maxParticipants
  return [
    {
      label: '阅后即焚',
      value: burnAfterReadMs !== undefined ? `${burnAfterReadMs / 1000} 秒` : '关闭',
    },
    {
      label: '消息数量',
      value: maxMessages !== undefined ? `${maxMessages} 条` : '不限制',
    },
    {
      label: '人数上限',
      value: maxParticipants !== undefined ? `${maxParticipants} 人` : '不限',
    },
    {
      label: '加密状态',
      value: state.value.lock ? '已加密' : '未加密',
    },
  ]
})
const errorMessage = computed(() =>
  state.value.status === 'error' && state.value.error
    ? formatChatError(state.value.error)
    : null,
)
const copiedRoomId = ref(false)
const copyButton = ref<HTMLButtonElement | null>(null)
let copyTimer: number | null = null

type PresenceAnimationParams = Parameters<typeof animate>[1]
type PaddingSnapshot = { top: string; bottom: string }

const activePresenceAnimations = new WeakMap<Element, ReturnType<typeof animate>>()
let previousMainPadding: PaddingSnapshot | null = null
let mainPaddingVersion = 0
let animatedMainPaddingVersion = -1
let mainPaddingAnimation: ReturnType<typeof animate> | null = null

function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function scrollToBottom(smooth = true) {
  const element = scroller.value
  if (!element) return

  element.scrollTo({
    top: element.scrollHeight,
    behavior: smooth ? 'smooth' : 'auto',
  })
}

function syncRenderedMessages(messages: readonly ChatMessageModel[]): void {
  const currentById = new Map(messages.map((message) => [message.id, message]))
  const merged: ChatMessageModel[] = []
  const mergedIds = new Set<string>()
  const nextLeaving = new Set<string>()

  for (const rendered of renderedMessages.value) {
    const current = currentById.get(rendered.id)
    if (current) {
      merged.push(current)
      mergedIds.add(current.id)
      continue
    }
    merged.push(rendered)
    mergedIds.add(rendered.id)
    nextLeaving.add(rendered.id)
  }

  for (const message of messages) {
    if (mergedIds.has(message.id)) continue
    merged.push(message)
    mergedIds.add(message.id)
  }

  renderedMessages.value = merged
  const leavingChanged =
    nextLeaving.size !== leavingMessageIds.value.size ||
    [...nextLeaving].some((id) => !leavingMessageIds.value.has(id))
  if (leavingChanged) leavingMessageIds.value = nextLeaving
}

function handleMessageExit(messageId: string): void {
  renderedMessages.value = renderedMessages.value.filter((message) => message.id !== messageId)
  if (!leavingMessageIds.value.has(messageId)) return
  const next = new Set(leavingMessageIds.value)
  next.delete(messageId)
  leavingMessageIds.value = next
}

function cancelPresenceAnimation(element: Element): void {
  const animation = activePresenceAnimations.get(element)
  if (!animation) return
  animation.cancel()
  activePresenceAnimations.delete(element)
}

function clearPresenceStyles(element: HTMLElement): void {
  element.style.height = ''
  element.style.opacity = ''
  element.style.transform = ''
  element.style.overflow = ''
  element.style.pointerEvents = ''
}

function resetPresenceElement(element: Element): void {
  cancelPresenceAnimation(element)
  if (element instanceof HTMLElement) clearPresenceStyles(element)
}

function playPresenceAnimation(
  element: HTMLElement,
  params: PresenceAnimationParams,
  done?: () => void,
): void {
  cancelPresenceAnimation(element)
  const animation = animate(element, {
    ...params,
    onComplete: () => {
      activePresenceAnimations.delete(element)
      done?.()
    },
  })
  activePresenceAnimations.set(element, animation)
}

function playEnterAnimation(
  element: Element,
  done: () => void,
  options: { fromY: number; duration: number },
): void {
  if (!(element instanceof HTMLElement)) {
    done()
    return
  }
  cancelPresenceAnimation(element)
  if (prefersReducedMotion()) {
    clearPresenceStyles(element)
    done()
    return
  }

  const targetHeight = element.getBoundingClientRect().height
  element.style.height = '0px'
  element.style.opacity = '0'
  element.style.overflow = 'hidden'
  element.style.pointerEvents = ''
  playPresenceAnimation(
    element,
    {
      height: [0, targetHeight],
      opacity: [0, 1],
      translateY: [options.fromY, 0],
      duration: options.duration,
      ease: 'outExpo',
      onUpdate: () => scrollToBottom(false),
    },
    () => {
      clearPresenceStyles(element)
      scrollToBottom(false)
      done()
    },
  )
}

function playLeaveAnimation(
  element: Element,
  done: () => void,
  options: { toY: number; duration: number },
): void {
  if (!(element instanceof HTMLElement)) {
    done()
    return
  }
  cancelPresenceAnimation(element)
  if (prefersReducedMotion()) {
    done()
    return
  }

  const currentHeight = element.getBoundingClientRect().height
  const currentOpacity = Number(window.getComputedStyle(element).opacity)
  element.style.height = `${currentHeight}px`
  element.style.overflow = 'hidden'
  element.style.pointerEvents = 'none'
  playPresenceAnimation(
    element,
    {
      height: [currentHeight, 0],
      opacity: [Number.isFinite(currentOpacity) ? currentOpacity : 1, 0],
      translateY: [0, options.toY],
      duration: options.duration,
      ease: 'inQuad',
      onUpdate: () => scrollToBottom(false),
    },
    () => {
      scrollToBottom(false)
      done()
    },
  )
}

function animateMainPadding(duration: number): void {
  if (animatedMainPaddingVersion === mainPaddingVersion) return
  const element = scroller.value
  const from = previousMainPadding
  if (!element || !from) return
  animatedMainPaddingVersion = mainPaddingVersion

  mainPaddingAnimation?.cancel()
  mainPaddingAnimation = null
  element.style.paddingTop = ''
  element.style.paddingBottom = ''
  if (prefersReducedMotion()) return

  const targetStyle = window.getComputedStyle(element)
  const target: PaddingSnapshot = {
    top: targetStyle.paddingTop,
    bottom: targetStyle.paddingBottom,
  }
  element.style.paddingTop = from.top
  element.style.paddingBottom = from.bottom
  mainPaddingAnimation = animate(element, {
    paddingTop: [from.top, target.top],
    paddingBottom: [from.bottom, target.bottom],
    duration,
    ease: duration >= 240 ? 'outExpo' : 'inQuad',
    onComplete: () => {
      element.style.paddingTop = ''
      element.style.paddingBottom = ''
      mainPaddingAnimation = null
    },
  })
}

function animateComposerEnter(element: Element, done: () => void): void {
  animateMainPadding(240)
  playEnterAnimation(element, done, { fromY: 6, duration: 240 })
}

function animateComposerLeave(element: Element, done: () => void): void {
  animateMainPadding(180)
  playLeaveAnimation(element, done, { toY: 4, duration: 180 })
}

function fallbackCopy(text: string): boolean {
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.setAttribute('data-allow-copy', '')
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)
  textarea.select()

  let copied = false
  try {
    copied = document.execCommand('copy')
  } catch {
    copied = false
  }
  textarea.remove()
  return copied
}

async function copyRoomId(): Promise<void> {
  const text = state.value.roomId
  let copied = false
  try {
    await navigator.clipboard.writeText(text)
    copied = true
  } catch {
    copied = fallbackCopy(text)
  }
  if (!copied) return

  copiedRoomId.value = true
  pulseCopyButton()
  if (copyTimer !== null) window.clearTimeout(copyTimer)
  copyTimer = window.setTimeout(() => {
    copiedRoomId.value = false
  }, 1200)
}

function pulseCopyButton(): void {
  const button = copyButton.value
  if (!button || prefersReducedMotion()) return
  animate(button, {
    scale: [1, 0.94, 1],
    duration: 260,
    ease: 'outBack',
    onComplete: () => {
      button.style.transform = ''
    },
  })
}

function animateAloneEnter(element: Element, done: () => void): void {
  if (!(element instanceof HTMLElement)) {
    done()
    return
  }
  cancelPresenceAnimation(element)
  if (prefersReducedMotion()) {
    clearPresenceStyles(element)
    done()
    return
  }

  element.style.opacity = '0'
  element.style.transform = 'translateY(8px)'
  playPresenceAnimation(
    element,
    {
      opacity: [0, 1],
      translateY: [8, 0],
      duration: 340,
      ease: 'outExpo',
    },
    () => {
      clearPresenceStyles(element)
      done()
    },
  )
}

function animateAloneLeave(element: Element, done: () => void): void {
  if (!(element instanceof HTMLElement)) {
    done()
    return
  }
  cancelPresenceAnimation(element)
  if (prefersReducedMotion()) {
    done()
    return
  }

  playPresenceAnimation(
    element,
    {
      opacity: [1, 0],
      translateY: [0, -4],
      duration: 180,
      ease: 'inQuad',
    },
    done,
  )
}

async function handleSend(text: string): Promise<boolean> {
  const sent = await sendMessage(text)
  if (!sent) return false

  await nextTick()
  scrollToBottom()
  return true
}

watch(
  showComposer,
  () => {
    const element = scroller.value
    if (!element) return
    const style = window.getComputedStyle(element)
    previousMainPadding = { top: style.paddingTop, bottom: style.paddingBottom }
    mainPaddingVersion += 1
  },
  { flush: 'sync' },
)

watch(
  () => state.value.messages,
  (messages) => syncRenderedMessages(messages),
  { immediate: true },
)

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

watch(showComposer, async () => {
  await nextTick()
  scrollToBottom(false)
})

onMounted(() => {
  const element = shell.value
  if (!element) return

  if (prefersReducedMotion()) {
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

onUnmounted(() => {
  mainPaddingAnimation?.cancel()
  mainPaddingAnimation = null
  blurAnimation?.cancel()
  blurAnimation = null
  if (copyTimer !== null) window.clearTimeout(copyTimer)
  const element = scroller.value
  if (!element) return
  element.style.paddingTop = ''
  element.style.paddingBottom = ''
})
</script>

<template>
  <div
    ref="shell"
    class="fixed inset-x-0 top-0 flex h-dvh w-full justify-center overflow-hidden opacity-0"
    :style="shellStyle"
  >
    <div ref="content" class="relative flex h-full w-full max-w-2xl flex-col">
      <main
        ref="scroller"
        class="scrollbar-none relative flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-5 pt-[max(1rem,env(safe-area-inset-top))] sm:px-7"
        :class="showComposer ? '' : 'pb-[max(1rem,env(safe-area-inset-bottom))]'"
        aria-label="聊天记录"
      >
        <Transition
          :css="false"
          @enter="animateAloneEnter"
          @leave="animateAloneLeave"
          @enter-cancelled="resetPresenceElement"
          @leave-cancelled="resetPresenceElement"
        >
          <section
            v-if="showAloneState"
            class="absolute inset-0 z-10 flex items-center justify-center px-6 pb-[12vh]"
            aria-label="房间信息"
          >
            <div class="flex w-full max-w-xs flex-col items-center text-center">
              <svg
                viewBox="0 0 24 24"
                class="size-7 text-ink/80"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M10 13a5 5 0 0 0 7.07 0l2-2a5 5 0 0 0-7.07-7.07l-1.1 1.1" />
                <path d="M14 11a5 5 0 0 0-7.07 0l-2 2a5 5 0 0 0 7.07 7.07l1.1-1.1" />
              </svg>

              <h2 class="mt-3 text-lg font-medium text-ink">房间信息</h2>

              <dl class="mt-6 flex w-full max-w-[15rem] flex-col gap-2.5">
                <div
                  v-for="row in aloneConfigRows"
                  :key="row.label"
                  class="flex items-center justify-between gap-6"
                >
                  <dt class="text-xs text-muted">{{ row.label }}</dt>
                  <dd class="text-sm text-ink">{{ row.value }}</dd>
                </div>
              </dl>

              <div class="mt-6 flex w-full max-w-[15rem] flex-col items-start gap-1 text-left">
                <span class="text-xs text-muted">房间 ID</span>
                <span class="break-all font-mono text-sm text-ink">{{ state.roomId }}</span>
              </div>

              <button
                ref="copyButton"
                type="button"
                class="mt-6 inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium text-ink transition hover:opacity-70 active:scale-95"
                @click="copyRoomId"
              >
                <svg
                  v-if="copiedRoomId"
                  viewBox="0 0 24 24"
                  class="size-4"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2.2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="M5 12.5l4.5 4.5L19 7.5" />
                </svg>
                <svg
                  v-else
                  viewBox="0 0 24 24"
                  class="size-4"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <rect x="9" y="9" width="11" height="11" rx="2" />
                  <path d="M5 15V6a2 2 0 0 1 2-2h9" />
                </svg>
                {{ copiedRoomId ? '已复制' : '复制房间 ID' }}
              </button>
            </div>
          </section>
        </Transition>

        <ol
          v-if="!showAloneState && renderedMessages.length"
          class="mt-auto flex flex-col gap-2.5 pb-2"
          aria-live="polite"
          aria-relevant="additions"
          aria-label="消息列表"
        >
          <ChatMessage
            v-for="(message, index) in renderedMessages"
            :key="message.id"
            :message="message"
            :leaving="leavingMessageIds.has(message.id)"
            :show-receipt="index === renderedMessages.length - 1"
            @exit-complete="handleMessageExit(message.id)"
          />
        </ol>
      </main>

      <p
        v-if="errorMessage"
        class="px-5 text-center text-xs text-red-300/70 sm:px-7"
        :class="showComposer ? 'pb-1' : 'pb-[max(1rem,env(safe-area-inset-bottom))]'"
        role="alert"
      >
        {{ errorMessage }}
      </p>

      <Transition
        :css="false"
        @enter="animateComposerEnter"
        @leave="animateComposerLeave"
        @enter-cancelled="resetPresenceElement"
        @leave-cancelled="resetPresenceElement"
      >
        <div v-if="showComposer" class="shrink-0">
          <ChatComposer :ready="canSend" :locked="state.locked" :send="handleSend" />
        </div>
      </Transition>
    </div>
  </div>
</template>
