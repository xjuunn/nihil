<script setup lang="ts">
import { computed, ref } from 'vue'

const props = defineProps<{
  modelValue: number
  min: number
  max: number
  step?: number
  label: string
}>()

const emit = defineEmits<{ 'update:modelValue': [value: number] }>()

const track = ref<HTMLElement | null>(null)
const dragging = ref(false)

const stepSize = computed(() => Math.max(1, Math.round(props.step ?? 1)))
const percent = computed(() => {
  const span = props.max - props.min
  if (span <= 0) return '0%'
  const ratio = (props.modelValue - props.min) / span
  return `${Math.min(100, Math.max(0, ratio * 100))}%`
})

function clampStep(value: number): number {
  const stepped = props.min + Math.round((value - props.min) / stepSize.value) * stepSize.value
  return Math.min(props.max, Math.max(props.min, stepped))
}

function updateFromClientX(clientX: number): void {
  const element = track.value
  if (!element) return
  const rect = element.getBoundingClientRect()
  if (rect.width <= 0) return
  const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
  const next = clampStep(props.min + ratio * (props.max - props.min))
  if (next !== props.modelValue) emit('update:modelValue', next)
}

function onPointerDown(event: PointerEvent): void {
  if (event.button !== undefined && event.button !== 0) return
  const element = event.currentTarget as HTMLElement | null
  dragging.value = true
  element?.setPointerCapture?.(event.pointerId)
  updateFromClientX(event.clientX)
}

function onPointerMove(event: PointerEvent): void {
  if (!dragging.value) return
  updateFromClientX(event.clientX)
}

function onPointerEnd(event: PointerEvent): void {
  if (!dragging.value) return
  dragging.value = false
  const element = event.currentTarget as HTMLElement | null
  element?.releasePointerCapture?.(event.pointerId)
}

function onKeydown(event: KeyboardEvent): void {
  const current = props.modelValue
  let next: number | null = null

  if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
    next = clampStep(current - stepSize.value)
  } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
    next = clampStep(current + stepSize.value)
  } else if (event.key === 'Home') {
    next = props.min
  } else if (event.key === 'End') {
    next = props.max
  }

  if (next === null) return
  event.preventDefault()
  if (next !== current) emit('update:modelValue', next)
}
</script>

<template>
  <div>
    <div class="mb-1 flex items-center justify-between">
      <span class="text-xs text-muted">{{ label }}</span>
      <span class="text-sm font-medium text-ink">{{ modelValue }} 人</span>
    </div>
    <div
      ref="track"
      role="slider"
      tabindex="0"
      :aria-label="label"
      :aria-valuemin="min"
      :aria-valuemax="max"
      :aria-valuenow="modelValue"
      :aria-valuetext="`${modelValue} 人`"
      class="relative flex h-11 cursor-pointer touch-none items-center outline-none focus-visible:ring-2 focus-visible:ring-ink/30"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerEnd"
      @pointercancel="onPointerEnd"
      @keydown="onKeydown"
    >
      <div class="field-shadow relative h-1.5 w-full rounded-full bg-ink/10">
        <div
          class="absolute inset-y-0 left-0 rounded-full bg-ink"
          :style="{ width: percent }"
          :class="dragging ? '' : 'transition-[width] duration-150'"
        ></div>
      </div>
      <div
        class="absolute top-1/2 size-5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ink shadow-[0_2px_6px_rgba(0,0,0,0.45)]"
        :style="{ left: percent }"
        :class="dragging ? '' : 'transition-[left] duration-150'"
        aria-hidden="true"
      ></div>
    </div>
    <div class="mt-0.5 flex justify-between text-[10px] text-muted/70">
      <span>{{ min }} 人</span>
      <span>{{ max }} 人</span>
    </div>
  </div>
</template>
