<script setup lang="ts">
import { animate } from 'animejs'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { isRoomId } from '@nihil/domain'

const props = defineProps<{
  open: boolean
  join: (roomId: string) => void
}>()

const emit = defineEmits<{ close: [] }>()

const mounted = ref(false)
const backdrop = ref<HTMLElement | null>(null)
const panel = ref<HTMLElement | null>(null)
const closeButton = ref<HTMLButtonElement | null>(null)
const roomInput = ref('')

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

function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function animateIn(): void {
  const backdropElement = backdrop.value
  const panelElement = panel.value
  if (!backdropElement || !panelElement) return

  if (prefersReducedMotion()) {
    backdropElement.style.opacity = '1'
    panelElement.style.opacity = '1'
    panelElement.style.transform = 'none'
    return
  }

  animate(backdropElement, { opacity: [0, 1], duration: 200, ease: 'outQuad' })

  if (window.matchMedia('(min-width: 640px)').matches) {
    panelElement.style.opacity = '0'
    animate(panelElement, {
      opacity: [0, 1],
      scale: [0.96, 1],
      translateY: [8, 0],
      duration: 260,
      ease: 'outExpo',
    })
    return
  }

  panelElement.style.opacity = '1'
  animate(panelElement, {
    translateY: ['100%', '0%'],
    duration: 320,
    ease: 'outExpo',
  })
}

function animateOut(): void {
  const backdropElement = backdrop.value
  const panelElement = panel.value
  if (!backdropElement || !panelElement) {
    mounted.value = false
    return
  }

  if (prefersReducedMotion()) {
    mounted.value = false
    return
  }

  animate(backdropElement, { opacity: [1, 0], duration: 180, ease: 'inQuad' })

  if (window.matchMedia('(min-width: 640px)').matches) {
    animate(panelElement, {
      opacity: [1, 0],
      scale: [1, 0.96],
      translateY: [0, 8],
      duration: 180,
      ease: 'inQuad',
      onComplete: () => {
        mounted.value = false
      },
    })
    return
  }

  animate(panelElement, {
    translateY: ['0%', '100%'],
    duration: 240,
    ease: 'inQuad',
    onComplete: () => {
      mounted.value = false
    },
  })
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
        class="absolute inset-0 bg-black/60"
        aria-hidden="true"
        @click="emit('close')"
      ></div>

      <section
        ref="panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="join-room-panel-title"
        class="relative z-10 w-full rounded-t-3xl bg-panel px-5 pb-[max(3rem,env(safe-area-inset-bottom))] pt-5 sm:w-[min(28rem,calc(100vw-2rem))] sm:rounded-3xl sm:p-6"
        @click.stop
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
              class="w-full rounded-2xl bg-ink/5 px-4 py-3 text-base text-ink outline-none transition placeholder:text-muted/50 focus:bg-ink/10"
            />
          </div>

          <button
            type="submit"
            :disabled="!roomId"
            class="w-full rounded-full bg-ink px-5 py-3 text-sm font-medium text-canvas transition hover:bg-white active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
          >
            加入
          </button>
        </form>
      </section>
    </div>
  </Teleport>
</template>
