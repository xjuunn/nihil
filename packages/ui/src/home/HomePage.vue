<script setup lang="ts">
import { animate, stagger } from 'animejs'
import { computed, nextTick, onMounted, ref } from 'vue'
import { MAX_DISPLAY_NAME_LENGTH, type RoomConfigInput } from '@nihil/domain'
import { useVisualViewport } from '../chat/composables/useVisualViewport'
import CreateRoomPanel from './components/CreateRoomPanel.vue'
import JoinRoomPanel from './components/JoinRoomPanel.vue'

const props = defineProps<{
  displayName: string
  updateDisplayName: (displayName: string) => Promise<boolean>
  createRoom: (input: RoomConfigInput) => Promise<boolean>
  joinRoom: (roomId: string) => void
}>()

const { style: shellStyle } = useVisualViewport()

const shell = ref<HTMLElement | null>(null)
const createOpen = ref(false)
const joinOpen = ref(false)
const editingName = ref(false)
const nameDraft = ref('')
const savingName = ref(false)
const nameInput = ref<HTMLInputElement | null>(null)

const trimmedName = computed(() => nameDraft.value.trim())
const canSaveName = computed(
  () =>
    trimmedName.value.length > 0 &&
    trimmedName.value.length <= MAX_DISPLAY_NAME_LENGTH &&
    trimmedName.value !== props.displayName &&
    !savingName.value,
)

function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function animateNameEnter(element: Element, done: () => void): void {
  if (!(element instanceof HTMLElement)) {
    done()
    return
  }
  if (prefersReducedMotion()) {
    element.style.opacity = '1'
    done()
    return
  }

  element.style.opacity = '0'
  element.style.transform = 'translateX(6px)'
  animate(element, {
    opacity: [0, 1],
    translateX: [6, 0],
    duration: 240,
    ease: 'outExpo',
    onComplete: () => {
      element.style.opacity = ''
      element.style.transform = ''
      done()
    },
  })
}

function animateNameLeave(element: Element, done: () => void): void {
  if (!(element instanceof HTMLElement)) {
    done()
    return
  }
  if (prefersReducedMotion()) {
    done()
    return
  }

  animate(element, {
    opacity: [1, 0],
    translateX: [0, -6],
    duration: 140,
    ease: 'inQuad',
    onComplete: done,
  })
}

function startEditName(): void {
  nameDraft.value = props.displayName
  editingName.value = true
  void nextTick(() => {
    nameInput.value?.focus()
    nameInput.value?.select()
  })
}

function cancelEditName(): void {
  editingName.value = false
  nameDraft.value = ''
}

async function saveName(): Promise<void> {
  if (!canSaveName.value) return

  savingName.value = true
  try {
    const saved = await props.updateDisplayName(trimmedName.value)
    if (saved) {
      editingName.value = false
      nameDraft.value = ''
    }
  } finally {
    savingName.value = false
  }
}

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

  const cards = Array.from(element.querySelectorAll<HTMLElement>('[data-home-card]'))
  if (cards.length > 0) {
    for (const card of cards) {
      card.style.opacity = '0'
      card.style.transform = 'translateY(10px)'
    }
    animate(cards, {
      opacity: [0, 1],
      translateY: [10, 0],
      duration: 420,
      delay: stagger(80, { start: 160 }),
      ease: 'outExpo',
      onComplete: () => {
        for (const card of cards) {
          card.style.opacity = ''
          card.style.transform = ''
        }
      },
    })
  }
})
</script>

<template>
  <div
    ref="shell"
    class="fixed inset-x-0 top-0 flex justify-center overflow-hidden opacity-0"
    :style="shellStyle"
  >
    <div
      class="scrollbar-none flex h-full w-full max-w-md flex-col overflow-y-auto px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-[max(3rem,env(safe-area-inset-top))] sm:px-6"
    >
      <div class="flex min-h-0 flex-1 flex-col">
        <header>
          <p class="text-xs text-muted">当前名字</p>
          <div class="relative mt-1 h-12">
            <Transition
              :css="false"
              @enter="animateNameEnter"
              @leave="animateNameLeave"
            >
              <div v-if="!editingName" class="absolute inset-0 flex items-center gap-1">
            <span class="truncate text-2xl font-medium text-ink">{{ displayName }}</span>
            <button
              type="button"
              class="grid size-9 shrink-0 place-items-center rounded-full text-muted transition hover:bg-ink/5 hover:text-ink active:scale-95"
              aria-label="修改名字"
              @click="startEditName"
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
                <path d="M4 20h4l10.5-10.5a2.12 2.12 0 0 0-3-3L5 17v3z" />
                <path d="M13.5 6.5l4 4" />
              </svg>
            </button>
            </div>
              <form
                v-else
                class="absolute inset-0 flex items-center gap-2"
                @submit.prevent="saveName"
              >
            <label class="sr-only" for="home-display-name">名字</label>
            <input
              id="home-display-name"
              ref="nameInput"
              v-model="nameDraft"
              type="text"
              :maxlength="MAX_DISPLAY_NAME_LENGTH"
              autocomplete="off"
              class="field-shadow min-w-0 flex-1 rounded-2xl bg-ink/5 px-4 py-2.5 text-base text-ink outline-none transition focus:bg-ink/10"
              @keydown.esc.prevent="cancelEditName"
            />
            <button
              type="submit"
              :disabled="!canSaveName"
              class="control-shadow shrink-0 rounded-full bg-ink/10 px-4 py-2.5 text-sm font-medium text-ink transition hover:bg-ink/15 active:scale-95 disabled:cursor-not-allowed disabled:text-muted/40 disabled:active:scale-100"
            >
              保存
            </button>
            <button
              type="button"
              class="shrink-0 rounded-full px-2 py-2.5 text-sm text-muted transition hover:text-ink"
              @click="cancelEditName"
            >
              取消
            </button>
              </form>
            </Transition>
          </div>
        </header>

        <div class="mt-6 flex min-h-0 flex-1 flex-col gap-4">
          <button
            type="button"
            class="group relative flex min-h-44 flex-1 flex-col overflow-hidden rounded-[28px] bg-panel p-6 text-left transition duration-200 hover:bg-ink/5 active:scale-[0.99] sm:p-7"
            @click="createOpen = true"
          >
            <span
              aria-hidden="true"
              class="pointer-events-none absolute -bottom-10 -right-10 size-48 text-ink/[0.06]"
            >
              <svg
                viewBox="0 0 24 24"
                class="size-full"
                fill="none"
                stroke="currentColor"
                stroke-width="1.2"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path d="M12 5v14" />
                <path d="M5 12h14" />
              </svg>
            </span>
            <span class="relative z-10 flex w-full justify-end">
              <span
                class="text-muted transition duration-200 group-hover:translate-x-0.5 group-hover:text-ink"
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
                  <path d="M5 12h14" />
                  <path d="m13 6 6 6-6 6" />
                </svg>
              </span>
            </span>
            <span class="relative z-10 my-auto flex flex-col items-start gap-4">
              <span
                class="grid size-16 place-items-center rounded-[20px] bg-ink/10 text-ink transition group-hover:bg-ink/15"
              >
                <svg
                  viewBox="0 0 24 24"
                  class="size-7"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 5v14" />
                  <path d="M5 12h14" />
                </svg>
              </span>
              <span class="flex flex-col gap-1.5">
                <span class="text-2xl font-medium text-ink">创建房间</span>
                <span class="text-sm leading-relaxed text-muted">设置密码、阅后即焚与人数限制</span>
              </span>
            </span>
          </button>

          <button
            type="button"
            class="group relative flex min-h-44 flex-1 flex-col overflow-hidden rounded-[28px] bg-panel p-6 text-left transition duration-200 hover:bg-ink/5 active:scale-[0.99] sm:p-7"
            @click="joinOpen = true"
          >
            <span
              aria-hidden="true"
              class="pointer-events-none absolute -bottom-10 -right-10 size-48 text-ink/[0.06]"
            >
              <svg
                viewBox="0 0 24 24"
                class="size-full"
                fill="none"
                stroke="currentColor"
                stroke-width="1.2"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
                <path d="M10 17l5-5-5-5" />
                <path d="M15 12H3" />
              </svg>
            </span>
            <span class="relative z-10 flex w-full justify-end">
              <span
                class="text-muted transition duration-200 group-hover:translate-x-0.5 group-hover:text-ink"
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
                  <path d="M5 12h14" />
                  <path d="m13 6 6 6-6 6" />
                </svg>
              </span>
            </span>
            <span class="relative z-10 my-auto flex flex-col items-start gap-4">
              <span
                class="grid size-16 place-items-center rounded-[20px] bg-ink/10 text-ink transition group-hover:bg-ink/15"
              >
                <svg
                  viewBox="0 0 24 24"
                  class="size-7"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
                  <path d="M10 17l5-5-5-5" />
                  <path d="M15 12H3" />
                </svg>
              </span>
              <span class="flex flex-col gap-1.5">
                <span class="text-2xl font-medium text-ink">加入房间</span>
                <span class="text-sm leading-relaxed text-muted">输入房间 ID 或链接</span>
              </span>
            </span>
          </button>
        </div>
      </div>
    </div>

    <CreateRoomPanel :open="createOpen" :create="createRoom" @close="createOpen = false" />
    <JoinRoomPanel :open="joinOpen" :join="joinRoom" @close="joinOpen = false" />
  </div>
</template>
