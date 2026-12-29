<script setup lang="ts">
import { animate } from 'animejs'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import type { ChatSession } from '@nihil/application'
import type { ChatMessage as ChatMessageModel } from '@nihil/domain'
import ChatComposer from './components/ChatComposer.vue'
import ChatMenu from './components/ChatMenu.vue'
import ChatMessage from './components/ChatMessage.vue'
import { useChat } from './composables/useChat'
import { useContentProtection } from './composables/useContentProtection'
import { useReadReceipts } from './composables/useReadReceipts'
import { useVisualViewport } from './composables/useVisualViewport'
import { formatChatError } from './errorMessage'

const props = defineProps<{ session: ChatSession }>()

const { state, sendMessage, updateSettings, updateDisplayName, markMessagesRead } = useChat(
  props.session,
)
const { height: viewportHeight, style: shellStyle } = useVisualViewport()

const shell = ref<HTMLElement | null>(null)
const scroller = ref<HTMLElement | null>(null)
const renderedMessages = ref<ChatMessageModel[]>([])
const leavingMessageIds = ref<Set<string>>(new Set())

useReadReceipts(scroller, () => state.value.messages, markMessagesRead)
useContentProtection()

const canSend = computed(() => state.value.status === 'connected')
const hasOtherParticipants = computed(() =>
  state.value.participants.some((participant) => !participant.isSelf),
)
const selfDisplayName = computed(
  () =>
    state.value.participants.find((participant) => participant.isSelf)?.displayName?.trim() || '',
)
const errorMessage = computed(() =>
  state.value.status === 'error' && state.value.error
    ? formatChatError(state.value.error)
    : null,
)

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

function animateNavEnter(element: Element, done: () => void): void {
  animateMainPadding(240)
  playEnterAnimation(element, done, { fromY: -4, duration: 240 })
}

function animateNavLeave(element: Element, done: () => void): void {
  animateMainPadding(180)
  playLeaveAnimation(element, done, { toY: -4, duration: 180 })
}

function animateComposerEnter(element: Element, done: () => void): void {
  animateMainPadding(240)
  playEnterAnimation(element, done, { fromY: 6, duration: 240 })
}

function animateComposerLeave(element: Element, done: () => void): void {
  animateMainPadding(180)
  playLeaveAnimation(element, done, { toY: 4, duration: 180 })
}

async function handleSend(text: string): Promise<boolean> {
  const sent = await sendMessage(text)
  if (!sent) return false

  await nextTick()
  scrollToBottom()
  return true
}

watch(
  hasOtherParticipants,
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

watch(hasOtherParticipants, async () => {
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
    <div class="relative flex h-full w-full max-w-2xl flex-col">
      <Transition
        :css="false"
        @enter="animateNavEnter"
        @leave="animateNavLeave"
        @enter-cancelled="resetPresenceElement"
        @leave-cancelled="resetPresenceElement"
      >
        <nav
          v-if="hasOtherParticipants"
          class="shrink-0"
          aria-label="顶部菜单"
        >
          <div class="flex justify-end px-5 pt-[max(1rem,env(safe-area-inset-top))] sm:px-7">
            <ChatMenu
              :connection="state.connection"
              :status="state.status"
              :participants="state.participants"
              :room-id="state.roomId"
              :settings="state.settings"
              :display-name="selfDisplayName"
              :update-settings="updateSettings"
              :update-display-name="updateDisplayName"
            />
          </div>
        </nav>
      </Transition>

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
          v-if="renderedMessages.length"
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
        :class="hasOtherParticipants ? 'pb-1' : 'pb-[max(1rem,env(safe-area-inset-bottom))]'"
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
        <div v-if="hasOtherParticipants" class="shrink-0">
          <ChatComposer :ready="canSend" :send="handleSend" />
        </div>
      </Transition>
    </div>
  </div>
</template>
