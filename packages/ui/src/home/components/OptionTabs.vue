<script setup lang="ts" generic="T extends number">
import { animate } from 'animejs'
import { nextTick, onMounted, onUnmounted, ref, watch } from 'vue'

const props = defineProps<{
  options: readonly { readonly value: T; readonly label: string }[]
  modelValue: T
  label: string
}>()

const emit = defineEmits<{ 'update:modelValue': [value: T] }>()

const container = ref<HTMLElement | null>(null)
const indicator = ref<HTMLElement | null>(null)
let observer: ResizeObserver | null = null

function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function updateIndicator(animated: boolean): void {
  const containerElement = container.value
  const indicatorElement = indicator.value
  if (!containerElement || !indicatorElement) return

  const buttons = Array.from(containerElement.querySelectorAll<HTMLButtonElement>('button'))
  const index = props.options.findIndex((option) => option.value === props.modelValue)
  const target = buttons[index]
  if (!target) return

  const targetX = target.offsetLeft
  const targetWidth = target.offsetWidth

  if (!animated || prefersReducedMotion()) {
    indicatorElement.style.transform = `translateX(${targetX}px)`
    indicatorElement.style.width = `${targetWidth}px`
    return
  }

  animate(indicatorElement, {
    translateX: targetX,
    width: targetWidth,
    duration: 260,
    ease: 'outExpo',
  })
}

watch(
  () => props.modelValue,
  () => updateIndicator(true),
)

watch(
  () => props.options,
  () => {
    void nextTick(() => updateIndicator(false))
  },
)

onMounted(() => {
  void nextTick(() => updateIndicator(false))
  if (container.value && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => updateIndicator(false))
    observer.observe(container.value)
  }
})

onUnmounted(() => {
  observer?.disconnect()
  observer = null
})
</script>

<template>
  <div
    ref="container"
    role="radiogroup"
    :aria-label="label"
    class="field-shadow relative flex rounded-2xl bg-ink/5 p-1"
  >
    <div
      ref="indicator"
      class="pointer-events-none absolute inset-y-1 left-0 rounded-xl bg-ink/15 shadow-[0_2px_6px_rgba(0,0,0,0.35)]"
      aria-hidden="true"
    ></div>
    <button
      v-for="option in options"
      :key="option.value"
      type="button"
      role="radio"
      :aria-checked="option.value === modelValue"
      class="relative z-10 min-h-10 min-w-0 flex-1 truncate rounded-xl px-1 py-2 text-center text-xs font-medium transition-colors sm:text-sm"
      :class="option.value === modelValue ? 'text-ink' : 'text-muted hover:text-ink'"
      @click="emit('update:modelValue', option.value)"
    >
      {{ option.label }}
    </button>
  </div>
</template>
