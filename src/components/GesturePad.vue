<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { NButton } from 'naive-ui'
import { t } from '@/preferences'

const props = withDefaults(defineProps<{ disabled?: boolean; minPoints?: number; concealed?: boolean; label?: string }>(), { minPoints: 6 })
const pattern = defineModel<string>({ default: '' })
// A controlled v-model updates its prop on the next render. Keep the current
// stroke synchronous so points crossed within one pointer event are not lost.
const current = ref(pattern.value)
watch(pattern, value => {
  if (value !== current.value) releasePointer()
  current.value = value
}, { flush: 'sync' })
function setPattern(value: string) { current.value = value; pattern.value = value }
const emit = defineEmits<{ complete: [value: string] }>()
const surface = ref<HTMLElement | null>(null)
const focused = ref(1)
const error = ref('')
let pointer: number | null = null
let previous: { x: number; y: number } | null = null
const points = Array.from({ length: 9 }, (_, index) => index + 1)
const centers = (point: number) => ({ x: ((point - 1) % 3) * 100 + 50, y: Math.floor((point - 1) / 3) * 100 + 50 })
const trace = computed(() => [...current.value].map(value => { const point = centers(Number(value)); return `${point.x},${point.y}` }).join(' '))

function append(point: number) {
  if (props.disabled || current.value.includes(String(point))) return
  let next = current.value
  const last = Number(next[next.length - 1])
  if (last) {
    const from = centers(last)
    const to = centers(point)
    const middle = points.find(candidate => {
      const center = centers(candidate)
      return center.x === (from.x + to.x) / 2 && center.y === (from.y + to.y) / 2
    })
    if (middle && !next.includes(String(middle))) next += middle
  }
  setPattern(next + point)
  error.value = ''
}

function position(event: PointerEvent) {
  const bounds = surface.value!.getBoundingClientRect()
  return { x: (event.clientX - bounds.left) / bounds.width * 300, y: (event.clientY - bounds.top) / bounds.height * 300 }
}

function crossPoints(from: { x: number; y: number }, to: { x: number; y: number }) {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const distance = dx * dx + dy * dy
  const hits = points.map(point => {
    const center = centers(point)
    const fraction = distance ? Math.max(0, Math.min(1, ((center.x - from.x) * dx + (center.y - from.y) * dy) / distance)) : 0
    return { point, fraction, distance: Math.hypot(center.x - from.x - fraction * dx, center.y - from.y - fraction * dy) }
  }).filter(hit => hit.distance <= 28).sort((a, b) => a.fraction - b.fraction)
  for (const hit of hits) append(hit.point)
}

function pointerDown(event: PointerEvent) {
  if (props.disabled || pointer !== null || (event.button !== undefined && event.button !== 0)) return
  event.preventDefault()
  setPattern('')
  error.value = ''
  pointer = event.pointerId
  previous = position(event)
  crossPoints(previous, previous)
  try { surface.value?.setPointerCapture(event.pointerId) } catch { /* Capture is optional on embedded WebViews. */ }
}

function pointerMove(event: PointerEvent) {
  if (pointer !== event.pointerId || !previous || props.disabled) return
  const current = position(event)
  crossPoints(previous, current)
  previous = current
}

function finish() {
  if (props.disabled) return
  if (current.value.length < props.minPoints) {
    error.value = t(`请至少连接 ${props.minPoints} 个不同的点。`, `Connect at least ${props.minPoints} different points.`)
    return
  }
  emit('complete', current.value)
}

function pointerUp(event: PointerEvent) {
  if (pointer !== event.pointerId) return
  pointerMove(event)
  releasePointer()
  finish()
}

function releasePointer() {
  const activePointer = pointer
  // Release can synchronously dispatch lostpointercapture. Stop tracking first
  // so a completed stroke cannot be cancelled while its result is being saved.
  pointer = null
  previous = null
  if (activePointer !== null) {
    try { surface.value?.releasePointerCapture(activePointer) } catch { /* Capture may be unavailable or already released. */ }
  }
}

function cancelStroke() {
  releasePointer()
  setPattern('')
  error.value = ''
}

function pointerCancel(event: PointerEvent) {
  if (pointer !== event.pointerId) return
  cancelStroke()
}

function windowBlur() {
  if (pointer !== null) cancelStroke()
}

function clear() {
  if (!props.disabled) cancelStroke()
}

watch(() => props.disabled, disabled => {
  if (disabled && pointer !== null) cancelStroke()
}, { flush: 'sync' })

function keyDown(event: KeyboardEvent, point: number) {
  if (props.disabled) return
  if (event.key === ' ' || event.key === 'Enter') {
    event.preventDefault()
    append(point)
    return
  }
  if (event.key === 'Escape') { event.preventDefault(); clear(); return }
  if (event.key === 'Backspace') { event.preventDefault(); setPattern(current.value.slice(0, -1)); return }
  const moves: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 3, ArrowUp: -3 }
  if (!(event.key in moves)) return
  event.preventDefault()
  focused.value = Math.max(1, Math.min(9, point + moves[event.key]!))
  void nextTick(() => surface.value?.querySelector<HTMLButtonElement>(`[data-point="${focused.value}"]`)?.focus())
}

onMounted(() => {
  // Some embedded WebViews do not implement pointer capture. A release outside
  // the grid must still end the active stroke; bubbling releases are ignored
  // after the surface handler has already finished them.
  window.addEventListener('pointerup', pointerUp)
  window.addEventListener('pointercancel', pointerCancel)
  window.addEventListener('blur', windowBlur)
})
onBeforeUnmount(() => {
  window.removeEventListener('pointerup', pointerUp)
  window.removeEventListener('pointercancel', pointerCancel)
  window.removeEventListener('blur', windowBlur)
  cancelStroke()
})
</script>

<template>
  <div class="gesture-pad">
    <p class="gesture-instructions">{{ label || t('连接至少 6 个点；也可用方向键移动、空格选点。', 'Connect at least 6 points, or use arrow keys and Space to select points.') }}</p>
    <div ref="surface" class="gesture-surface" role="group" :aria-label="t('九宫格手势', 'Pattern grid')" :class="{ disabled, concealed }" @pointerdown="pointerDown" @pointermove="pointerMove" @pointerup="pointerUp" @pointercancel="pointerCancel" @lostpointercapture="pointerCancel">
      <svg v-if="!concealed" viewBox="0 0 300 300" class="gesture-trace" aria-hidden="true"><polyline :points="trace" /></svg>
      <button v-for="point in points" :key="point" :data-point="point" type="button" class="gesture-point" :class="{ selected: current.includes(String(point)) }" :tabindex="point === focused ? 0 : -1" :disabled="disabled" :aria-label="t(`第 ${Math.floor((point - 1) / 3) + 1} 行，第 ${(point - 1) % 3 + 1} 列`, `Row ${Math.floor((point - 1) / 3) + 1}, column ${(point - 1) % 3 + 1}`)" :aria-pressed="current.includes(String(point))" @focus="focused = point" @keydown="keyDown($event, point)" @click="($event.detail === 0) && append(point)"><span /></button>
    </div>
    <p class="gesture-status" :class="{ error }" aria-live="polite">{{ error || t(`已选择 ${current.length} 个点`, `${current.length} points selected`) }}</p>
    <div class="gesture-actions">
      <n-button size="small" secondary :disabled="disabled || !current" @click="clear">{{ t('重新绘制', 'Clear pattern') }}</n-button>
      <n-button size="small" secondary :disabled="disabled || current.length < minPoints" @click="finish">{{ t('完成图案', 'Complete pattern') }}</n-button>
    </div>
  </div>
</template>

<style scoped>
.gesture-pad { display: grid; justify-items: center; gap: 10px; width: 100%; }
.gesture-instructions, .gesture-status { margin: 0; color: var(--pms-muted); font-size: 13px; text-align: center; }
.gesture-surface { position: relative; display: grid; grid-template-columns: repeat(3, 1fr); width: min(100%, 300px); aspect-ratio: 1; border: 1px solid var(--pms-line); border-radius: 24px; background: var(--pms-subtle); touch-action: none; user-select: none; }
.gesture-trace { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.gesture-trace polyline { fill: none; stroke: var(--pms-accent); stroke-width: 5; stroke-linejoin: round; stroke-linecap: round; }
.gesture-point { z-index: 1; display: grid; place-items: center; aspect-ratio: 1; border: 0; border-radius: 18px; background: transparent; cursor: crosshair; }
.gesture-point span { width: 20px; height: 20px; border: 2px solid var(--pms-muted); border-radius: 50%; background: var(--pms-surface); }
.gesture-point.selected span { border-color: var(--pms-accent); background: var(--pms-accent); box-shadow: 0 0 0 8px var(--pms-accent-soft); }
.concealed .gesture-point.selected span { border-color: var(--pms-muted); background: var(--pms-surface); box-shadow: none; }
.gesture-point:focus-visible { outline: 2px solid var(--pms-accent); outline-offset: -7px; }
.gesture-surface.disabled { opacity: .6; }
.gesture-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; }
.gesture-status.error { color: var(--pms-danger); }
</style>
