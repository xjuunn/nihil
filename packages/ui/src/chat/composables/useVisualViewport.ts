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

    height.value = Math.round(viewport.height)
    top.value = Math.round(viewport.offsetTop)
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
