import { onMounted, onUnmounted, ref } from 'vue'

export function useFocusBlur() {
  const blurred = ref(false)

  function update(): void {
    blurred.value = !document.hasFocus()
  }

  onMounted(() => {
    update()
    window.addEventListener('focus', update)
    window.addEventListener('blur', update)
    document.addEventListener('visibilitychange', update)
  })

  onUnmounted(() => {
    window.removeEventListener('focus', update)
    window.removeEventListener('blur', update)
    document.removeEventListener('visibilitychange', update)
  })

  return { blurred }
}
