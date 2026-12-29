import { nextTick, onMounted, onUnmounted, watch, type Ref } from 'vue'
import type { ChatMessage } from '@nihil/domain'

const MIN_VISIBLE_HEIGHT = 24
const INTERSECTION_THRESHOLDS = Array.from({ length: 21 }, (_, index) => index / 20)

export function useReadReceipts(
  scroller: Ref<HTMLElement | null>,
  getMessages: () => readonly ChatMessage[],
  markMessagesRead: (messageIds: readonly string[]) => void,
) {
  const visibleIds = new Set<string>()
  const observed = new Map<Element, string>()
  let observer: IntersectionObserver | null = null

  function pageIsActive(): boolean {
    return document.visibilityState === 'visible' && document.hasFocus()
  }

  function flush(): void {
    if (!pageIsActive()) return

    const unreadIds = new Set(
      getMessages()
        .filter((message) => isReadableLocally(message) && message.status !== 'read')
        .map((message) => message.id),
    )
    const ids = [...visibleIds].filter((id) => unreadIds.has(id))
    if (ids.length > 0) markMessagesRead(ids)
  }

  function isVisible(element: Element): boolean {
    const root = scroller.value
    if (!root) return false

    const rect = element.getBoundingClientRect()
    const rootRect = root.getBoundingClientRect()
    const visibleHeight = Math.max(
      0,
      Math.min(rect.bottom, rootRect.bottom) - Math.max(rect.top, rootRect.top),
    )
    const visibleWidth = Math.max(
      0,
      Math.min(rect.right, rootRect.right) - Math.max(rect.left, rootRect.left),
    )
    return visibleWidth > 0 && visibleHeight >= Math.min(rect.height, MIN_VISIBLE_HEIGHT)
  }

  function setVisible(element: Element, visible: boolean): void {
    const id = observed.get(element)
    if (!id) return
    if (visible) visibleIds.add(id)
    else visibleIds.delete(id)
  }

  function refreshVisible(): void {
    for (const element of observed.keys()) setVisible(element, isVisible(element))
    flush()
  }

  function collectObservedElements(): Map<string, Element> {
    const root = scroller.value
    const elements = new Map<string, Element>()
    if (!root) return elements

    const readableIds = new Set(
      getMessages()
        .filter((message) => isReadableLocally(message))
        .map((message) => message.id),
    )
    for (const element of root.querySelectorAll('li[data-message-id]')) {
      const id = element.getAttribute('data-message-id')
      if (id && readableIds.has(id)) elements.set(id, element)
    }
    return elements
  }

  function syncObserved(): void {
    const observerInstance = observer
    if (!observerInstance) return

    const targets = collectObservedElements()
    for (const [element, id] of observed) {
      if (targets.get(id) === element) continue
      observerInstance.unobserve(element)
      observed.delete(element)
      visibleIds.delete(id)
    }
    for (const [id, element] of targets) {
      if (observed.get(element) === id) continue
      const previousId = observed.get(element)
      if (previousId !== undefined) visibleIds.delete(previousId)
      observed.set(element, id)
      observerInstance.observe(element)
    }
    refreshVisible()
  }

  async function handleActiveChange(): Promise<void> {
    if (!pageIsActive()) return
    await nextTick()
    refreshVisible()
  }

  onMounted(async () => {
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const minVisible = Math.min(entry.boundingClientRect.height, MIN_VISIBLE_HEIGHT)
          setVisible(
            entry.target,
            entry.isIntersecting && entry.intersectionRect.height >= minVisible,
          )
        }
        flush()
      },
      { root: scroller.value, threshold: INTERSECTION_THRESHOLDS },
    )
    document.addEventListener('visibilitychange', handleActiveChange)
    window.addEventListener('focus', handleActiveChange)
    window.addEventListener('pageshow', handleActiveChange)
    await nextTick()
    syncObserved()
  })

  watch(
    () => getMessages(),
    async () => {
      await nextTick()
      syncObserved()
    },
    { flush: 'post' },
  )

  onUnmounted(() => {
    observer?.disconnect()
    observer = null
    observed.clear()
    visibleIds.clear()
    document.removeEventListener('visibilitychange', handleActiveChange)
    window.removeEventListener('focus', handleActiveChange)
    window.removeEventListener('pageshow', handleActiveChange)
  })
}

function isReadableLocally(message: ChatMessage): boolean {
  if (message.kind === 'system' || message.author === 'system') return true
  return message.author === 'peer'
}
