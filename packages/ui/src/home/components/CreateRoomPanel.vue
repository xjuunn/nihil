<script setup lang="ts">
import { animate } from 'animejs'
import { nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  BURN_AFTER_READ_OPTIONS_MS,
  MAX_MESSAGES_OPTIONS,
  MAX_ROOM_PARTICIPANTS,
  MAX_ROOM_PASSWORD_LENGTH,
  MIN_ROOM_PARTICIPANTS,
  type BurnAfterReadMs,
  type MaxMessages,
  type RoomConfigInput,
} from '@nihil/domain'
import OptionTabs from './OptionTabs.vue'
import StepSlider from './StepSlider.vue'

const props = defineProps<{
  open: boolean
  create: (input: RoomConfigInput) => Promise<boolean>
}>()

const emit = defineEmits<{ close: [] }>()

const burnOptions = BURN_AFTER_READ_OPTIONS_MS.map((value) => ({
  value,
  label: `${value / 1000}秒`,
}))
const maxMessageOptions = MAX_MESSAGES_OPTIONS.map((value) => ({
  value,
  label: `${value}条`,
}))

const mounted = ref(false)
const backdrop = ref<HTMLElement | null>(null)
const panel = ref<HTMLElement | null>(null)
const closeButton = ref<HTMLButtonElement | null>(null)
const password = ref('')
const burnAfterReadMs = ref<BurnAfterReadMs>(20_000)
const maxMessages = ref<MaxMessages>(20)
const maxParticipants = ref<number>(MIN_ROOM_PARTICIPANTS)
const busy = ref(false)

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

async function submit(): Promise<void> {
  if (busy.value) return

  const trimmedPassword = password.value.trim()
  const settings = {
    burnAfterReadMs: burnAfterReadMs.value,
    maxMessages: maxMessages.value,
  }

  busy.value = true
  try {
    const ok = await props.create({
      ...(trimmedPassword ? { password: trimmedPassword } : {}),
      settings,
      maxParticipants: maxParticipants.value,
    })
    if (ok) emit('close')
  } finally {
    busy.value = false
  }
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !props.open) return
  emit('close')
}

watch(
  () => props.open,
  (open) => {
    if (open) {
      password.value = ''
      burnAfterReadMs.value = 20_000
      maxMessages.value = 20
      maxParticipants.value = MIN_ROOM_PARTICIPANTS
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
        aria-labelledby="create-room-panel-title"
        class="scrollbar-none relative z-10 max-h-[85dvh] w-full overflow-y-auto rounded-t-3xl bg-panel px-5 pb-[max(3rem,env(safe-area-inset-bottom))] pt-5 sm:w-[min(28rem,calc(100vw-2rem))] sm:rounded-3xl sm:p-6"
        @click.stop
      >
        <div class="mb-5 flex items-center justify-between">
          <h2 id="create-room-panel-title" class="text-base font-medium text-ink">创建房间</h2>
          <button
            ref="closeButton"
            type="button"
            class="grid size-8 place-items-center rounded-full text-ink/60 transition hover:bg-ink/5 hover:text-ink"
            aria-label="关闭创建房间"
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

        <form class="flex flex-col gap-6" @submit.prevent="submit">
          <div>
            <label for="create-room-password" class="mb-2 block text-xs text-muted">
              加密密码（选填）
            </label>
            <input
              id="create-room-password"
              v-model="password"
              type="password"
              :maxlength="MAX_ROOM_PASSWORD_LENGTH"
              placeholder="不设置则无需密码"
              autocomplete="new-password"
              class="w-full rounded-2xl bg-ink/5 px-4 py-3 text-base text-ink outline-none transition placeholder:text-muted/50 focus:bg-ink/10"
            />
          </div>

          <div>
            <h3 id="create-burn-label" class="mb-2 text-xs text-muted">阅后即焚</h3>
            <OptionTabs
              v-model="burnAfterReadMs"
              :options="burnOptions"
              label="阅后即焚"
            />
          </div>

          <div>
            <h3 id="create-max-label" class="mb-2 text-xs text-muted">显示消息数量</h3>
            <OptionTabs
              v-model="maxMessages"
              :options="maxMessageOptions"
              label="显示消息数量"
            />
          </div>

          <StepSlider
            v-model="maxParticipants"
            :min="MIN_ROOM_PARTICIPANTS"
            :max="MAX_ROOM_PARTICIPANTS"
            label="限制人数"
          />

          <button
            type="submit"
            :disabled="busy"
            class="mt-1 w-full rounded-full bg-ink px-5 py-3 text-sm font-medium text-canvas transition hover:bg-white active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {{ busy ? '创建中' : '创建' }}
          </button>
        </form>
      </section>
    </div>
  </Teleport>
</template>
