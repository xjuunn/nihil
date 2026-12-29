import { computed, onMounted, onUnmounted, ref } from 'vue'

export function useVisualViewport() {
  const height = ref<number | null>(null)
  const top = ref(0)

  function update() {
    const viewport = window.visualViewport
    if (!viewport) {
      height.value = window.innerHeight
      top.value = 0
      return
    }

    const layoutHeight = window.innerHeight
    const visualHeight = Math.max(1, Math.min(Math.round(viewport.height), layoutHeight))
    const maxTop = Math.max(0, layoutHeight - visualHeight)

    height.value = visualHeight
    // iOS can keep a stale offsetTop after the keyboard closes; keep the shell inside the layout viewport.
    top.value = Math.min(Math.max(0, Math.round(viewport.offsetTop)), maxTop)
  }

  const style = computed(() =>
    height.value === null
      ? {}
      : { height: `${height.value}px`, top: `${top.value}px` },
  )

  let viewport: VisualViewport | null = null

  onMounted(() => {
    update()
    viewport = window.visualViewport
    viewport?.addEventListener('resize', update)
    viewport?.addEventListener('scroll', update)
    window.addEventListener('resize', update)
    window.addEventListener('orientationchange', update)
  })

  onUnmounted(() => {
    viewport?.removeEventListener('resize', update)
    viewport?.removeEventListener('scroll', update)
    window.removeEventListener('resize', update)
    window.removeEventListener('orientationchange', update)
  })

  return { height, top, style }
}
