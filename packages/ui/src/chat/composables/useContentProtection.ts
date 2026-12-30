import { onMounted, onUnmounted } from 'vue'

const BLOCKED_EVENTS = [
  'contextmenu',
  'selectstart',
  'dragstart',
  'dragenter',
  'dragover',
  'drop',
  'copy',
  'cut',
  'gesturestart',
  'gesturechange',
  'gestureend',
] as const

const CLIPBOARD_PROXY_EVENTS = new Set<Event['type']>(['selectstart', 'copy', 'cut'])
const ZOOM_KEYS = new Set(['+', '-', '=', '0'])

export function useContentProtection() {
  function isClipboardProxy(target: EventTarget | null): boolean {
    return target instanceof Element && target.closest('[data-allow-copy]') !== null
  }

  function handleEvent(event: Event): void {
    if (CLIPBOARD_PROXY_EVENTS.has(event.type) && isClipboardProxy(event.target)) return
    event.preventDefault()
  }

  function handleWheel(event: WheelEvent): void {
    if (event.ctrlKey) event.preventDefault()
  }

  function handleTouchMove(event: TouchEvent): void {
    if (event.touches.length > 1) event.preventDefault()
  }

  function handleKeydown(event: KeyboardEvent): void {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return
    const key = event.key.toLowerCase()
    if (key === 'a' || key === 'c' || key === 'x' || ZOOM_KEYS.has(key)) {
      event.preventDefault()
    }
  }

  function handleBeforeInput(event: InputEvent): void {
    if (event.inputType === 'insertFromDrop') event.preventDefault()
  }

  function handleSelectionChange(): void {
    const active = document.activeElement
    if (active instanceof HTMLElement && active.closest('[data-allow-copy]')) return

    const selection = window.getSelection()
    if (selection && !selection.isCollapsed) selection.removeAllRanges()

    if (
      (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) &&
      active.selectionStart !== null &&
      active.selectionEnd !== null &&
      active.selectionStart !== active.selectionEnd
    ) {
      const caret = active.selectionEnd
      active.setSelectionRange(caret, caret)
    }
  }

  onMounted(() => {
    for (const type of BLOCKED_EVENTS) {
      document.addEventListener(type, handleEvent, { capture: true })
    }
    document.addEventListener('wheel', handleWheel, { capture: true, passive: false })
    document.addEventListener('touchmove', handleTouchMove, { capture: true, passive: false })
    document.addEventListener('keydown', handleKeydown, { capture: true })
    document.addEventListener('beforeinput', handleBeforeInput, { capture: true })
    document.addEventListener('selectionchange', handleSelectionChange)
  })

  onUnmounted(() => {
    for (const type of BLOCKED_EVENTS) {
      document.removeEventListener(type, handleEvent, { capture: true })
    }
    document.removeEventListener('wheel', handleWheel, { capture: true })
    document.removeEventListener('touchmove', handleTouchMove, { capture: true })
    document.removeEventListener('keydown', handleKeydown, { capture: true })
    document.removeEventListener('beforeinput', handleBeforeInput, { capture: true })
    document.removeEventListener('selectionchange', handleSelectionChange)
  })
}
