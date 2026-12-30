import { animate } from 'animejs'
import { ref, type Ref } from 'vue'

export interface BottomSheetOptions {
  readonly backdrop: Ref<HTMLElement | null>
  readonly panel: Ref<HTMLElement | null>
  readonly handle: Ref<HTMLElement | null>
  readonly onClose: () => void
}

export function useBottomSheet(options: BottomSheetOptions) {
  const { backdrop, panel, handle } = options
  const mounted = ref(false)
  const dragging = ref(false)

  let animation: ReturnType<typeof animate> | null = null
  let dragStartY = 0
  let dragOffsetY = 0
  let dragStretch = 1
  let activePointerId: number | null = null

  function prefersReducedMotion(): boolean {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  }

  function isMobile(): boolean {
    return window.matchMedia('(max-width: 639px)').matches
  }

  function cancelAnimation(): void {
    animation?.cancel()
    animation = null
  }

  function resetPanelTransform(): void {
    const panelElement = panel.value
    if (panelElement) {
      panelElement.style.transform = ''
      panelElement.style.transformOrigin = ''
      panelElement.style.opacity = ''
    }
    const backdropElement = backdrop.value
    if (backdropElement) backdropElement.style.opacity = ''
  }

  function animateIn(): void {
    const backdropElement = backdrop.value
    const panelElement = panel.value
    if (!backdropElement || !panelElement) return

    cancelAnimation()
    resetPanelTransform()

    if (prefersReducedMotion()) {
      backdropElement.style.opacity = '1'
      panelElement.style.opacity = '1'
      return
    }

    animate(backdropElement, { opacity: [0, 1], duration: 200, ease: 'outQuad' })

    if (!isMobile()) {
      panelElement.style.opacity = '0'
      animate(panelElement, {
        opacity: [0, 1],
        scale: [0.96, 1],
        translateY: [8, 0],
        duration: 280,
        ease: 'outExpo',
      })
      return
    }

    panelElement.style.opacity = '1'
    panelElement.style.transformOrigin = 'bottom center'
    animation = animate(panelElement, {
      translateY: ['100%', '0%'],
      duration: 320,
      ease: 'outExpo',
      onComplete: () => {
        panelElement.style.transform = ''
        animation = null
      },
    })
  }

  function animateOut(): void {
    const backdropElement = backdrop.value
    const panelElement = panel.value
    cancelAnimation()

    if (!backdropElement || !panelElement) {
      mounted.value = false
      return
    }

    if (prefersReducedMotion()) {
      resetPanelTransform()
      mounted.value = false
      return
    }

    animate(backdropElement, { opacity: [1, 0], duration: 180, ease: 'inQuad' })

    if (!isMobile()) {
      animate(panelElement, {
        opacity: [1, 0],
        scale: [1, 0.96],
        translateY: [0, 8],
        duration: 180,
        ease: 'inQuad',
        onComplete: () => {
          resetPanelTransform()
          mounted.value = false
        },
      })
      return
    }

    panelElement.style.transformOrigin = 'bottom center'
    animate(panelElement, {
      translateY: '100%',
      duration: 240,
      ease: 'inQuad',
      onComplete: () => {
        resetPanelTransform()
        mounted.value = false
      },
    })
  }

  function onHandlePointerDown(event: PointerEvent): void {
    if (!isMobile() || !panel.value) return
    if (event.button !== undefined && event.button !== 0) return

    cancelAnimation()
    activePointerId = event.pointerId
    dragging.value = true
    dragStartY = event.clientY
    dragOffsetY = 0
    dragStretch = 1
    panel.value.style.transformOrigin = 'bottom center'
    handle.value?.setPointerCapture?.(event.pointerId)
    event.preventDefault()
  }

  function onHandlePointerMove(event: PointerEvent): void {
    if (!dragging.value || event.pointerId !== activePointerId) return
    const panelElement = panel.value
    if (!panelElement) return

    const deltaY = event.clientY - dragStartY
    if (deltaY >= 0) {
      dragOffsetY = deltaY
      dragStretch = 1
    } else {
      dragOffsetY = 0
      const pullUp = Math.min(-deltaY, 72)
      dragStretch = 1 + pullUp / 1200
    }

    panelElement.style.transform = `translateY(${dragOffsetY}px) scaleY(${dragStretch})`

    const backdropElement = backdrop.value
    if (backdropElement) {
      const height = panelElement.getBoundingClientRect().height || 1
      const progress = Math.min(1, Math.max(0, dragOffsetY / height))
      backdropElement.style.opacity = `${1 - progress * 0.6}`
    }
  }

  function onHandlePointerUp(event: PointerEvent): void {
    if (!dragging.value || event.pointerId !== activePointerId) return
    dragging.value = false
    activePointerId = null
    handle.value?.releasePointerCapture?.(event.pointerId)

    const panelElement = panel.value
    if (!panelElement) return
    const backdropElement = backdrop.value

    const height = panelElement.getBoundingClientRect().height || 1
    const threshold = Math.min(120, height * 0.3)
    const shouldClose = dragOffsetY > threshold

    if (shouldClose) {
      if (prefersReducedMotion()) {
        resetPanelTransform()
        mounted.value = false
        options.onClose()
        return
      }
      if (backdropElement) {
        animate(backdropElement, { opacity: 0, duration: 180, ease: 'inQuad' })
      }
      const currentY = dragOffsetY
      animation = animate(panelElement, {
        translateY: [currentY, height],
        scaleY: 1,
        duration: 200,
        ease: 'inQuad',
        onComplete: () => {
          resetPanelTransform()
          mounted.value = false
          options.onClose()
        },
      })
      return
    }

    if (prefersReducedMotion()) {
      resetPanelTransform()
      return
    }

    if (backdropElement) {
      animate(backdropElement, { opacity: 1, duration: 200, ease: 'outQuad' })
    }
    animation = animate(panelElement, {
      translateY: 0,
      scaleY: 1,
      duration: 280,
      ease: 'outBack',
      onComplete: () => {
        resetPanelTransform()
        animation = null
      },
    })
  }

  return {
    mounted,
    dragging,
    animateIn,
    animateOut,
    onHandlePointerDown,
    onHandlePointerMove,
    onHandlePointerUp,
  }
}
