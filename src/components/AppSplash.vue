<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId } from 'vue'
import { ArrowUp, Shield } from '@lucide/vue'
import { t, getActiveSplashBackground } from '@/preferences'
import { getSplashFrame, SPLASH_DURATION_MS } from '@/lib/splashAnimation'
import appConfig from '../../src-tauri/tauri.conf.json'

const emit = defineEmits<{ complete: [] }>()

const screen = ref<HTMLElement>()
const image = ref<HTMLImageElement>()
const imageFailed = ref(false)
const elapsed = ref(0)
const size = ref({ width: window.innerWidth, height: window.innerHeight })
const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
const duration = reducedMotion ? 360 : SPLASH_DURATION_MS
const maskId = `launch-tear-${useId()}`
const backgroundUrl = computed(() => getActiveSplashBackground()?.dataUrl)
const progress = computed(() => Math.min(elapsed.value / duration, 1))
const frame = computed(() => getSplashFrame(
  reducedMotion ? 1 : progress.value,
  size.value.width,
  size.value.height,
))

let animationFrame = 0
let preloadTimer = 0
let started = false
let startTime = 0
let resizeObserver: ResizeObserver | undefined

function update(now: number) {
  elapsed.value = now - startTime
  if (elapsed.value < duration) animationFrame = window.requestAnimationFrame(update)
  else emit('complete')
}

function startAnimation() {
  if (started) return
  started = true
  window.clearTimeout(preloadTimer)
  startTime = performance.now()
  animationFrame = window.requestAnimationFrame(update)
}

function onImageError() {
  imageFailed.value = true
  startAnimation()
}

onMounted(() => {
  const measure = () => {
    if (screen.value?.clientWidth && screen.value.clientHeight) {
      size.value = { width: screen.value.clientWidth, height: screen.value.clientHeight }
    }
  }
  measure()
  resizeObserver = new ResizeObserver(measure)
  resizeObserver.observe(screen.value!)

  if (!backgroundUrl.value || image.value?.complete) startAnimation()
  // Hold the green cover while loading; slow or broken images still allow startup.
  else preloadTimer = window.setTimeout(startAnimation, 1200)
})

onBeforeUnmount(() => {
  window.cancelAnimationFrame(animationFrame)
  window.clearTimeout(preloadTimer)
  resizeObserver?.disconnect()
})
</script>

<template>
  <div
    ref="screen"
    class="launch-screen"
    :style="{ '--launch-mark': `${frame.markSize}px`, '--launch-tilt': `${frame.tilt}deg` }"
  >
    <div class="launch-bg-layer" aria-hidden="true">
      <img
        v-if="backgroundUrl && !imageFailed"
        ref="image"
        :src="backgroundUrl"
        alt=""
        decoding="async"
        fetchpriority="high"
        @load="startAnimation"
        @error="onImageError"
      />
    </div>

    <svg class="launch-mask-svg" :viewBox="`0 0 ${size.width} ${size.height}`" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <mask :id="maskId" maskUnits="userSpaceOnUse" x="0" y="0" :width="size.width" :height="size.height" style="mask-type: luminance">
          <rect :width="size.width" :height="size.height" fill="white" />
          <path class="tear-path" :d="frame.tearPath" fill="black" />
        </mask>
      </defs>
      <rect :width="size.width" :height="size.height" fill="var(--pms-action)" :mask="`url(#${maskId})`" />
    </svg>

    <div
      v-if="!reducedMotion"
      class="launch-flight"
      :style="{ left: `${frame.x}px`, top: `${frame.y}px` }"
      aria-hidden="true"
    >
      <Shield class="launch-shield" :stroke-width="1.35" />
      <ArrowUp class="launch-arrow" :stroke-width="2.1" />
    </div>

    <div class="sr-only" role="progressbar" :aria-label="`${t('正在启动', 'Starting')} ${appConfig.productName}`" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="Math.round(progress * 100)"></div>
  </div>
</template>

<style scoped>
.launch-screen {
  position: fixed;
  z-index: 10000;
  inset: 0;
  overflow: hidden;
  isolation: isolate;
  background: var(--pms-action);
}
.launch-bg-layer {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(ellipse at 10% 26%, #ffe2ee 0%, #ffb4dc 10%, transparent 30%),
    radial-gradient(ellipse at 23% 76%, #8ce9ff 0%, #76aff9 17%, transparent 43%),
    radial-gradient(ellipse at 39% 22%, #f28ed0 0%, #eda7e8 14%, transparent 47%),
    radial-gradient(ellipse at 63% 33%, #a6d9ff 0%, #8195f9 17%, transparent 48%),
    radial-gradient(ellipse at 77% 90%, #ff9ccc 0%, transparent 50%),
    linear-gradient(145deg, #84cafe 4%, #e0a7ea 33%, #ac99ee 63%, #f18ac8 100%);
}
.launch-bg-layer img { display: block; width: 100%; height: 100%; object-fit: cover; object-position: center; }
.launch-mask-svg { position: absolute; inset: 0; width: 100%; height: 100%; }
.launch-flight {
  position: absolute;
  display: grid;
  width: var(--launch-mark);
  height: var(--launch-mark);
  place-items: center;
  color: var(--pms-action-ink);
  transform: translate(-50%, -50%);
}
.launch-shield {
  position: absolute;
  width: 100%;
  height: 100%;
  fill: #bef48e;
  filter: drop-shadow(0 2px 5px #17330029);
  transform: rotate(calc(var(--launch-tilt) + 90deg));
}
.launch-arrow { width: 41%; height: 41%; transform: rotate(calc(var(--launch-tilt) - 90deg)); }
</style>
