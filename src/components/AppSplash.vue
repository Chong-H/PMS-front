<script setup lang="ts">
import { ArrowUp, Shield } from '@lucide/vue'
import CountdownProgress from '@/components/CountdownProgress.vue'
import appConfig from '../../src-tauri/tauri.conf.json'

defineEmits<{ complete: [] }>()

const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
const duration = reducedMotion ? 360 : 1600
</script>

<template>
  <div class="launch-screen" :style="{ '--launch-duration': `${duration}ms` }">
    <div class="launch-flight" aria-hidden="true">
      <div class="launch-wake"><div class="launch-colors"></div></div>
      <div class="launch-head">
        <Shield class="launch-shield" :stroke-width="1.35" />
        <ArrowUp class="launch-arrow" :stroke-width="2.1" />
      </div>
    </div>
    <CountdownProgress
      class="sr-only"
      :duration-ms="duration"
      :label="`正在启动 ${appConfig.productName}`"
      :show-label="false"
      @complete="$emit('complete')"
    />
  </div>
</template>

<style scoped>
.launch-screen {
  --launch-height: 100vh;
  --launch-tilt: 47deg;
  --launch-mark: clamp(65px, 16vmin, 104px);
  position: fixed;
  z-index: 10000;
  inset: 0;
  overflow: hidden;
  isolation: isolate;
  background: var(--pms-action);
}

@media (orientation: portrait) {
  .launch-screen { --launch-tilt: 64deg; }
}

@media (orientation: landscape) {
  .launch-screen { --launch-tilt: 30deg; }
}

@supports (height: 100dvh) {
  .launch-screen { --launch-height: 100dvh; }
}

@supports (transform: rotate(atan2(100vh, 100vw))) {
  .launch-screen { --launch-tilt: atan2(var(--launch-height), 100vw); }
}

.launch-flight {
  position: absolute;
  top: 50%;
  left: 50%;
  animation: launch-fly var(--launch-duration) cubic-bezier(0.55, 0.16, 0.29, 0.92) both;
}

.launch-wake {
  position: absolute;
  transform: rotate(var(--launch-tilt));
}

.launch-colors {
  position: absolute;
  top: 0;
  left: calc(-0.36 * var(--launch-mark));
  width: 142vmax;
  height: clamp(165px, 47vmin, 460px);
  border-radius: 999px 36% 40% 999px;
  background:
    radial-gradient(ellipse at 10% 26%, #ffe2ee 0%, #ffb4dc 10%, transparent 30%),
    radial-gradient(ellipse at 23% 76%, #8ce9ff 0%, #76aff9 17%, transparent 43%),
    radial-gradient(ellipse at 39% 22%, #f28ed0 0%, #eda7e8 14%, transparent 47%),
    radial-gradient(ellipse at 63% 33%, #a6d9ff 0%, #8195f9 17%, transparent 48%),
    radial-gradient(ellipse at 77% 90%, #ff9ccc 0%, transparent 50%),
    linear-gradient(145deg, #84cafe 4%, #e0a7ea 33%, #ac99ee 63%, #f18ac8 100%);
  filter: blur(clamp(6px, 1.3vmin, 14px));
  transform: translateY(-50%) scaleY(0.25);
  transform-origin: left center;
  animation: launch-bloom var(--launch-duration) ease-out both;
}

.launch-colors::after {
  position: absolute;
  inset: 9% 6% 15% 3%;
  border-radius: inherit;
  background:
    radial-gradient(ellipse at 19% 68%, #ff71b98c 0%, transparent 25%),
    radial-gradient(ellipse at 32% 49%, #f4eaff93 0%, transparent 31%),
    radial-gradient(ellipse at 44% 27%, #64d9fa9e 0%, transparent 33%);
  content: '';
}

.launch-head {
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

.launch-arrow {
  width: 41%;
  height: 41%;
  transform: rotate(calc(var(--launch-tilt) - 90deg));
}

@keyframes launch-fly {
  0%, 9% { transform: translate(61vw, calc(0.61 * var(--launch-height))); }
  91%, 100% { transform: translate(-61vw, calc(-0.61 * var(--launch-height))); }
}

@keyframes launch-bloom {
  0%, 15% { transform: translateY(-50%) scaleY(0.25); }
  40% { transform: translateY(-50%) scaleY(0.48); }
  66% { transform: translateY(-50%) scaleY(1.35); }
  88%, 100% { transform: translateY(-50%) scaleY(3.65); }
}

@media (prefers-reduced-motion: reduce) {
  .launch-flight { animation: none; }
  .launch-wake { display: none; }
}
</style>
