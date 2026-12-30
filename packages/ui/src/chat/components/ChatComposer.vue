<script setup lang="ts">
import { animate } from 'animejs'
import { computed, nextTick, onMounted, ref } from 'vue'
import { MAX_MESSAGE_LENGTH } from '@nihil/domain'

const props = defineProps<{
  ready: boolean
  locked?: boolean
  send: (text: string) => Promise<boolean>
}>()

const draft = ref('')
const submitting = ref(false)
const textarea = ref<HTMLTextAreaElement | null>(null)
const sendButton = ref<HTMLButtonElement | null>(null)

const MAX_TEXTAREA_HEIGHT = 132

const canSubmit = computed(() => draft.value.trim().length > 0)

function resize() {
  const element = textarea.value
  if (!element) return

  element.style.height = 'auto'
  element.style.height = `${Math.min(element.scrollHeight, MAX_TEXTAREA_HEIGHT)}px`
}

function pulseSendButton() {
  const button = sendButton.value
  if (!button) return
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

  animate(button, {
    scale: [1, 0.86, 1],
    duration: 340,
    ease: 'outBack',
  })
}

async function submit() {
  const text = draft.value.trim()
  if (!text || !props.ready || submitting.value) return

  submitting.value = true
  try {
    const accepted = await props.send(text)
    if (!accepted) return

    draft.value = ''
    await nextTick()
    resize()
    pulseSendButton()
  } finally {
    submitting.value = false
  }
}

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return
  event.preventDefault()
  void submit()
}

onMounted(resize)
</script>

<template>
  <footer class="shrink-0 px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2 sm:px-7">
    <form class="flex items-end gap-2" @submit.prevent="submit">
      <label class="sr-only" for="chat-message">消息内容</label>
      <textarea
        id="chat-message"
        ref="textarea"
        v-model="draft"
        rows="1"
        :maxlength="MAX_MESSAGE_LENGTH"
        :placeholder="locked ? '输入房间密码' : '输入消息'"
        enterkeyhint="send"
        autocomplete="off"
        class="max-h-[132px] min-h-11 flex-1 resize-none bg-transparent py-2.5 text-base leading-6 text-ink outline-none placeholder:text-muted/50"
        @input="resize"
        @keydown="onKeydown"
      ></textarea>

      <button
        ref="sendButton"
        type="submit"
        :disabled="!ready || !canSubmit || submitting"
        class="grid size-11 shrink-0 place-items-center rounded-full text-ink transition duration-200 hover:text-white active:scale-90 disabled:cursor-not-allowed disabled:text-muted/30 disabled:active:scale-100"
        aria-label="发送消息"
        @pointerdown.prevent
        @mousedown.prevent
      >
        <svg
          viewBox="0 0 24 24"
          class="size-5"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M12 19V5" />
          <path d="m5 12 7-7 7 7" />
        </svg>
      </button>
    </form>
  </footer>
</template>
