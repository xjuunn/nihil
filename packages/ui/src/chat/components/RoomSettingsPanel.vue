<script setup lang="ts">
import { animate } from 'animejs'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  BURN_AFTER_READ_OPTIONS_MS,
  MAX_DISPLAY_NAME_LENGTH,
  MAX_MESSAGES_OPTIONS,
  type BurnAfterReadMs,
  type MaxMessages,
  type RoomSettings,
} from '@nihil/domain'

const props = defineProps<{
  open: boolean
  settings: RoomSettings
  displayName: string
  updateSettings: (settings: RoomSettings) => Promise<boolean>
  updateDisplayName: (displayName: string) => Promise<boolean>
}>()

const emit = defineEmits<{ close: [] }>()

const burnOptions: readonly { readonly value?: BurnAfterReadMs; readonly label: string }[] = [
  { label: '关闭' },
  ...BURN_AFTER_READ_OPTIONS_MS.map((value) => ({
    value,
    label: `阅读后 ${value / 1000} 秒`,
  })),
]

const maxMessageOptions: readonly { readonly value?: MaxMessages; readonly label: string }[] = [
  { label: '不限制' },
  ...MAX_MESSAGES_OPTIONS.map((value) => ({
    value,
    label: `最后 ${value} 条`,
  })),
]

const mounted = ref(false)
const backdrop = ref<HTMLElement | null>(null)
const panel = ref<HTMLElement | null>(null)
const closeButton = ref<HTMLButtonElement | null>(null)
const nameDraft = ref('')
const nameSaving = ref(false)

const selectedBurnAfterReadMs = computed(() => props.settings.burnAfterReadMs)
const selectedMaxMessages = computed(() => props.settings.maxMessages)
const trimmedName = computed(() => nameDraft.value.trim())
const canSaveName = computed(
  () =>
    trimmedName.value.length > 0 &&
    trimmedName.value.length <= MAX_DISPLAY_NAME_LENGTH &&
    trimmedName.value !== props.displayName &&
    !nameSaving.value,
)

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

async function submitName(): Promise<void> {
  if (nameSaving.value) return

  const next = trimmedName.value
  if (!next || next === props.displayName) return

  nameSaving.value = true
  try {
    const saved = await props.updateDisplayName(next)
    if (saved) nameDraft.value = next
  } finally {
    nameSaving.value = false
  }
}

function handleNameEnter(event: KeyboardEvent): void {
  if (event.isComposing) return
  event.preventDefault()
  void submitName()
}

function selectBurnAfterReadMs(value?: BurnAfterReadMs): void {
  const next: RoomSettings = {
    ...(value !== undefined ? { burnAfterReadMs: value } : {}),
    ...(props.settings.maxMessages !== undefined ? { maxMessages: props.settings.maxMessages } : {}),
  }
  void props.updateSettings(next)
}

function selectMaxMessages(value?: MaxMessages): void {
  const next: RoomSettings = {
    ...(props.settings.burnAfterReadMs !== undefined
      ? { burnAfterReadMs: props.settings.burnAfterReadMs }
      : {}),
    ...(value !== undefined ? { maxMessages: value } : {}),
  }
  void props.updateSettings(next)
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !props.open) return
  emit('close')
}

watch(
  () => props.open,
  (open) => {
    if (open) {
      nameDraft.value = props.displayName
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
        aria-labelledby="room-settings-panel-title"
        class="scrollbar-none relative z-10 max-h-[80dvh] w-full overflow-y-auto rounded-t-2xl bg-panel px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-5 sm:w-[min(28rem,calc(100vw-2rem))] sm:rounded-2xl sm:p-6"
        @click.stop
      >
        <div class="mb-5 flex items-center justify-between">
          <h2 id="room-settings-panel-title" class="text-sm font-medium text-ink">设置</h2>
          <button
            ref="closeButton"
            type="button"
            class="grid size-8 place-items-center text-ink/60 transition hover:text-ink"
            aria-label="关闭设置"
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

        <div class="flex flex-col gap-6">
          <form @submit.prevent="submitName">
            <label
              for="display-name-setting"
              class="mb-2 block text-xs text-muted"
            >
              我的名字
            </label>
            <div class="flex items-center gap-2">
              <input
                id="display-name-setting"
                v-model="nameDraft"
                type="text"
                :maxlength="MAX_DISPLAY_NAME_LENGTH"
                autocomplete="off"
                enterkeyhint="done"
                class="min-w-0 flex-1 rounded-lg bg-ink/5 px-3 py-2 text-base text-ink outline-none transition focus:bg-ink/10"
                @keydown.enter="handleNameEnter"
              />
              <button
                type="submit"
                :disabled="!canSaveName"
                class="shrink-0 rounded-lg px-3 py-2 text-sm text-ink transition hover:bg-ink/5 disabled:cursor-not-allowed disabled:text-muted/30 disabled:hover:bg-transparent"
              >
                {{ nameSaving ? '保存中' : '保存' }}
              </button>
            </div>
          </form>

          <div>
            <h3 id="burn-setting-label" class="mb-2 text-xs text-muted">阅后即焚</h3>
            <div
              role="radiogroup"
              aria-labelledby="burn-setting-label"
              class="flex flex-col gap-1"
            >
              <button
                v-for="option in burnOptions"
                :key="option.label"
                type="button"
                role="radio"
                :aria-checked="selectedBurnAfterReadMs === option.value"
                class="flex w-full items-center rounded-lg px-3 py-2 text-left text-sm transition"
                :class="
                  selectedBurnAfterReadMs === option.value
                    ? 'bg-ink/10 text-ink'
                    : 'text-ink/60 hover:bg-ink/5 hover:text-ink'
                "
                @click="selectBurnAfterReadMs(option.value)"
              >
                {{ option.label }}
              </button>
            </div>
          </div>

          <div>
            <h3 id="max-messages-setting-label" class="mb-2 text-xs text-muted">消息数量</h3>
            <div
              role="radiogroup"
              aria-labelledby="max-messages-setting-label"
              class="flex flex-col gap-1"
            >
              <button
                v-for="option in maxMessageOptions"
                :key="option.label"
                type="button"
                role="radio"
                :aria-checked="selectedMaxMessages === option.value"
                class="flex w-full items-center rounded-lg px-3 py-2 text-left text-sm transition"
                :class="
                  selectedMaxMessages === option.value
                    ? 'bg-ink/10 text-ink'
                    : 'text-ink/60 hover:bg-ink/5 hover:text-ink'
                "
                @click="selectMaxMessages(option.value)"
              >
                {{ option.label }}
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  </Teleport>
</template>
