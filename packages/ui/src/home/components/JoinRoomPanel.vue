<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { isRoomId } from '@nihil/domain'
import { useBottomSheet } from '../composables/useBottomSheet'

const props = defineProps<{
  open: boolean
  join: (roomId: string) => void
}>()

const emit = defineEmits<{ close: [] }>()

const backdrop = ref<HTMLElement | null>(null)
const panel = ref<HTMLElement | null>(null)
const handle = ref<HTMLElement | null>(null)
const closeButton = ref<HTMLButtonElement | null>(null)
const roomInput = ref('')

const {
  mounted,
  dragging,
  animateIn,
  animateOut,
  onHandlePointerDown,
  onHandlePointerMove,
  onHandlePointerUp,
} = useBottomSheet({
  backdrop,
  panel,
  handle,
  onClose: () => emit('close'),
})

const roomId = computed(() => extractRoomId(roomInput.value))

function extractRoomId(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (isRoomId(trimmed)) return trimmed

  try {
    const url = new URL(trimmed, window.location.origin)
    const match = url.pathname.match(/^\/room\/([^/]+)\/?$/)
    if (!match) return null
    const candidate = decodeURIComponent(match[1])
    return isRoomId(candidate) ? candidate : null
  } catch {
    return null
  }
}

function submit(): void {
  const target = roomId.value
  if (!target) return
  props.join(target)
  emit('close')
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !props.open) return
  emit('close')
}

watch(
  () => props.open,
  (open) => {
    if (open) {
      roomInput.value = ''
      mounted.value = true
      void nextTick(() => {
        animateIn()
        closeButton.value?.focus()
      })
      return
    }
    if (mounted.value) animateOut()
  },
  { immediate: true },
)

onMounted(() => {
  window.addEventListener('keydown', handleKeydown)
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeydown)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="mounted"
      class="fixed inset-0 z-50 flex items-end justify-center sm:items-center"
    >
      <div
        ref="backdrop"
        class="absolute inset-0 bg-black/70"
        aria-hidden="true"
        @click="emit('close')"
      ></div>

      <section
        ref="panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="join-room-panel-title"
        class="sheet-shadow relative z-10 flex max-h-[85dvh] w-full flex-col overflow-hidden rounded-t-3xl bg-panel sm:w-[min(28rem,calc(100vw-2rem))] sm:rounded-3xl"
        @click.stop
      >
        <div
          ref="handle"
          class="flex h-10 shrink-0 touch-none items-center justify-center sm:hidden"
          :class="dragging ? 'cursor-grabbing' : 'cursor-grab'"
          aria-hidden="true"
          @pointerdown="onHandlePointerDown"
          @pointermove="onHandlePointerMove"
          @pointerup="onHandlePointerUp"
          @pointercancel="onHandlePointerUp"
        >
          <span class="h-1.5 w-10 rounded-full bg-ink/30 shadow-[0_1px_2px_rgba(0,0,0,0.5)]"></span>
        </div>

        <div
          class="scrollbar-none flex-1 overflow-y-auto px-5 pb-[max(3rem,env(safe-area-inset-bottom))] pt-2 sm:p-6"
        >
        <div class="mb-5 flex items-center justify-between">
          <h2 id="join-room-panel-title" class="text-base font-medium text-ink">加入房间</h2>
          <button
            ref="closeButton"
            type="button"
            class="grid size-8 place-items-center rounded-full text-ink/60 transition hover:bg-ink/5 hover:text-ink"
            aria-label="关闭加入房间"
            @click="emit('close')"
          >
            <svg
              viewBox="0 0 24 24"
              class="size-4"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M6 6l12 12" />
              <path d="M18 6L6 18" />
            </svg>
          </button>
        </div>

        <form class="flex flex-col gap-4" @submit.prevent="submit">
          <div>
            <label for="join-room-id" class="mb-2 block text-xs text-muted">房间 ID</label>
            <input
              id="join-room-id"
              v-model="roomInput"
              type="text"
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              enterkeyhint="go"
              placeholder="输入房间 ID 或链接"
              class="field-shadow w-full rounded-2xl bg-ink/5 px-4 py-3 text-base text-ink outline-none transition placeholder:text-muted/50 focus:bg-ink/10"
            />
          </div>

          <button
            type="submit"
            :disabled="!roomId"
            class="control-shadow w-full rounded-full bg-ink px-5 py-3 text-sm font-medium text-canvas transition hover:bg-white active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
          >
            加入
          </button>
        </form>
        </div>
      </section>
    </div>
  </Teleport>
</template>
