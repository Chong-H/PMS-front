<script setup lang="ts">
import { t } from '@/preferences'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

const props = withDefaults(defineProps<{
  durationMs: number
  label: string
  showLabel?: boolean
}>(), { showLabel: true })
const emit = defineEmits<{ complete: [] }>()

const elapsed = ref(0)
const progress = computed(() => Math.min(elapsed.value / props.durationMs, 1))
const remaining = computed(() => Math.ceil(Math.max(props.durationMs - elapsed.value, 0) / 1000))

let animationFrame = 0
let timer = 0
let startTime = 0

function update(now: number) {
  elapsed.value = Math.max(0, now - startTime)
  if (progress.value < 1) animationFrame = window.requestAnimationFrame(update)
}

onMounted(() => {
  startTime = performance.now()
  animationFrame = window.requestAnimationFrame(update)
  timer = window.setTimeout(() => {
    window.cancelAnimationFrame(animationFrame)
    elapsed.value = props.durationMs
    emit('complete')
  }, props.durationMs)
})

onBeforeUnmount(() => {
  window.clearTimeout(timer)
  window.cancelAnimationFrame(animationFrame)
})
</script>

<template>
  <div class="countdown-progress">
    <div v-if="showLabel" class="countdown-label" aria-hidden="true">
      <span>{{ label }}</span>
      <span class="countdown-time">{{ t(remaining + ' 秒', remaining + 's') }}</span>
    </div>
    <div
      class="countdown-track"
      role="progressbar"
      :aria-label="label"
      :aria-valuenow="Math.floor(progress * 100)"
      :aria-valuetext="remaining ? t(`剩余 ${remaining} 秒`, `${remaining}s remaining`) : t('已完成', 'Complete')"
    >
      <div class="countdown-fill" :style="{ width: `${progress * 100}%` }"></div>
    </div>
  </div>
</template>

<style scoped>
.countdown-progress {
  display: grid;
  gap: 8px;
}

.countdown-label {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  color: var(--pms-muted);
  font-size: 13px;
  font-weight: 600;
}

.countdown-time {
  flex: none;
  color: var(--pms-accent);
  font-variant-numeric: tabular-nums;
}

.countdown-track {
  height: 8px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--pms-subtle);
}

.countdown-fill {
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(100deg, var(--pms-progress-start), var(--pms-progress-end));
}

@media (prefers-reduced-motion: reduce) {
  .countdown-fill {
    background: var(--pms-progress-end);
  }
}
</style>
