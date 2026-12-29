<script setup lang="ts">
import { animate } from 'animejs'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import type { ChatConnectionInfo, ConnectionStatus, Participant } from '@nihil/domain'

const props = defineProps<{
  open: boolean
  connection: ChatConnectionInfo
  status: ConnectionStatus
  participants: readonly Participant[]
  roomId: string
}>()

const emit = defineEmits<{ close: [] }>()

const mounted = ref(false)
const backdrop = ref<HTMLElement | null>(null)
const panel = ref<HTMLElement | null>(null)
const closeButton = ref<HTMLButtonElement | null>(null)

const modeLabel = computed(() => (props.connection.mode === 'relay' ? '中转' : 'P2P'))
const statusLabel = computed(() => {
  switch (props.status) {
    case 'connecting':
      return '连接中'
    case 'waiting':
      return '等待对方'
    case 'connected':
      return '已连接'
    case 'error':
      return '连接错误'
  }
})
const onlineLabel = computed(() => `${props.participants.length} 人`)
const selfName = computed(
  () => props.participants.find((participant) => participant.isSelf)?.displayName?.trim() || '—',
)
const relayServer = computed(() => {
  if (props.connection.mode !== 'relay') return '未使用'
  return props.connection.relayUrl || '—'
})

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

function handleKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !props.open) return
  emit('close')
}

watch(
  () => props.open,
  (open) => {
    if (open) {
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
        aria-labelledby="status-panel-title"
        class="scrollbar-none relative z-10 max-h-[80dvh] w-full overflow-y-auto rounded-t-2xl bg-panel px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-5 sm:w-[min(28rem,calc(100vw-2rem))] sm:rounded-2xl sm:p-6"
        @click.stop
      >
        <div class="mb-5 flex items-center justify-between">
          <h2 id="status-panel-title" class="text-sm font-medium text-ink">状态</h2>
          <button
            ref="closeButton"
            type="button"
            class="grid size-8 place-items-center text-ink/60 transition hover:text-ink"
            aria-label="关闭状态"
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

        <div class="flex flex-col gap-4">
          <div class="flex items-start justify-between gap-6">
            <span class="shrink-0 text-xs text-muted">连接方式</span>
            <span class="text-right text-sm text-ink">{{ modeLabel }}</span>
          </div>
          <div class="flex items-start justify-between gap-6">
            <span class="shrink-0 text-xs text-muted">连接状态</span>
            <span class="text-right text-sm text-ink">{{ statusLabel }}</span>
          </div>
          <div class="flex items-start justify-between gap-6">
            <span class="shrink-0 text-xs text-muted">在线成员</span>
            <span class="text-right text-sm text-ink">{{ onlineLabel }}</span>
          </div>
          <div class="flex items-start justify-between gap-6">
            <span class="shrink-0 text-xs text-muted">我的名字</span>
            <span class="break-all text-right text-sm text-ink">{{ selfName }}</span>
          </div>
          <div class="flex items-start justify-between gap-6">
            <span class="shrink-0 text-xs text-muted">房间 ID</span>
            <span class="break-all text-right font-mono text-[13px] text-ink">{{ roomId }}</span>
          </div>
          <div class="flex items-start justify-between gap-6">
            <span class="shrink-0 text-xs text-muted">中继服务器</span>
            <span
              class="break-all text-right text-sm"
              :class="connection.mode === 'relay' ? 'text-ink' : 'text-muted'"
            >
              {{ relayServer }}
            </span>
          </div>
        </div>
      </section>
    </div>
  </Teleport>
</template>
