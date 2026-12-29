<script setup lang="ts">
import { animate } from 'animejs'
import { nextTick, onMounted, onUnmounted, ref } from 'vue'
import type {
  ChatConnectionInfo,
  ConnectionStatus,
  Participant,
  RoomSettings,
} from '@nihil/domain'
import RoomSettingsPanel from './RoomSettingsPanel.vue'
import StatusPanel from './StatusPanel.vue'

const props = defineProps<{
  connection: ChatConnectionInfo
  status: ConnectionStatus
  participants: readonly Participant[]
  roomId: string
  settings: RoomSettings
  displayName: string
  updateSettings: (settings: RoomSettings) => Promise<boolean>
  updateDisplayName: (displayName: string) => Promise<boolean>
}>()

const menuOpen = ref(false)
const statusOpen = ref(false)
const settingsOpen = ref(false)
const copied = ref(false)
const menuButton = ref<HTMLButtonElement | null>(null)
const menuPanel = ref<HTMLElement | null>(null)
let copyTimer: number | null = null

function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function openMenu(): void {
  if (menuOpen.value) return
  menuOpen.value = true
  void nextTick(() => {
    const element = menuPanel.value
    if (!element) return
    if (prefersReducedMotion()) {
      element.style.opacity = '1'
      return
    }
    animate(element, {
      opacity: [0, 1],
      translateY: [-6, 0],
      scale: [0.98, 1],
      duration: 180,
      ease: 'outExpo',
    })
  })
}

function closeMenu(): void {
  if (!menuOpen.value) return
  const element = menuPanel.value
  if (!element || prefersReducedMotion()) {
    menuOpen.value = false
    return
  }
  animate(element, {
    opacity: [1, 0],
    translateY: [0, -4],
    duration: 120,
    ease: 'inQuad',
    onComplete: () => {
      menuOpen.value = false
    },
  })
}

function toggleMenu(): void {
  if (menuOpen.value) closeMenu()
  else openMenu()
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

  let copiedText = false
  try {
    copiedText = document.execCommand('copy')
  } catch {
    copiedText = false
  }
  textarea.remove()
  return copiedText
}

async function copyCurrentUrl(): Promise<boolean> {
  const text = window.location.href
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return fallbackCopy(text)
  }
}

async function share(): Promise<void> {
  const success = await copyCurrentUrl()
  if (!success) {
    closeMenu()
    return
  }

  copied.value = true
  if (copyTimer !== null) window.clearTimeout(copyTimer)
  copyTimer = window.setTimeout(() => {
    copied.value = false
    closeMenu()
  }, 900)
}

function openStatus(): void {
  menuOpen.value = false
  statusOpen.value = true
}

function closeStatus(): void {
  statusOpen.value = false
  void nextTick(() => menuButton.value?.focus())
}

function openSettings(): void {
  menuOpen.value = false
  settingsOpen.value = true
}

function closeSettings(): void {
  settingsOpen.value = false
  void nextTick(() => menuButton.value?.focus())
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && menuOpen.value) closeMenu()
}

onMounted(() => {
  window.addEventListener('keydown', handleKeydown)
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeydown)
  if (copyTimer !== null) window.clearTimeout(copyTimer)
})
</script>

<template>
  <div
    v-if="menuOpen"
    class="fixed inset-0 z-30"
    aria-hidden="true"
    @click="closeMenu"
  ></div>

  <div class="relative z-40">
    <button
      ref="menuButton"
      type="button"
      class="grid size-10 place-items-center text-ink/60 transition hover:text-ink focus-visible:text-ink focus-visible:outline-none"
      aria-label="菜单"
      aria-haspopup="menu"
      :aria-expanded="menuOpen"
      aria-controls="chat-menu"
      @click="toggleMenu"
    >
      <svg
        viewBox="0 0 24 24"
        class="size-5"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        aria-hidden="true"
      >
        <path d="M5 7h14" />
        <path d="M5 12h14" />
        <path d="M5 17h14" />
      </svg>
    </button>

    <div
      v-if="menuOpen"
      id="chat-menu"
      ref="menuPanel"
      role="menu"
      aria-label="菜单"
      class="absolute right-0 top-12 w-36 overflow-hidden rounded-xl bg-panel p-1.5"
    >
      <button
        type="button"
        role="menuitem"
        class="flex w-full items-center rounded-lg px-3 py-2 text-left text-sm text-ink/80 transition hover:bg-ink/5 hover:text-ink"
        @click="share"
      >
        {{ copied ? '已复制' : '分享' }}
      </button>
      <button
        type="button"
        role="menuitem"
        class="flex w-full items-center rounded-lg px-3 py-2 text-left text-sm text-ink/80 transition hover:bg-ink/5 hover:text-ink"
        @click="openStatus"
      >
        状态
      </button>
      <button
        type="button"
        role="menuitem"
        class="flex w-full items-center rounded-lg px-3 py-2 text-left text-sm text-ink/80 transition hover:bg-ink/5 hover:text-ink"
        @click="openSettings"
      >
        设置
      </button>
    </div>
  </div>

  <StatusPanel
    :open="statusOpen"
    :connection="connection"
    :status="status"
    :participants="participants"
    :room-id="roomId"
    @close="closeStatus"
  />

  <RoomSettingsPanel
    :open="settingsOpen"
    :settings="settings"
    :display-name="displayName"
    :update-settings="updateSettings"
    :update-display-name="updateDisplayName"
    @close="closeSettings"
  />
</template>
