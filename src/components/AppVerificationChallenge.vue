<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { LockKeyhole } from '@lucide/vue'
import { NAlert, NButton, NCard, NModal } from 'naive-ui'
import { appVerificationChallenge, cancelAppVerification, gestureConfigError, submitUnlockGesture, useSystemVerification } from '@/lib/appVerification'
import { t } from '@/preferences'
import GesturePad from './GesturePad.vue'

const pattern = ref('')
const now = ref(Date.now())
let timer: ReturnType<typeof setInterval> | undefined
const remaining = computed(() => Math.max(0, Math.ceil(((appVerificationChallenge.value?.retryAt ?? 0) - now.value) / 1000)))
const disabled = computed(() => Boolean(appVerificationChallenge.value?.busy) || remaining.value > 0 || gestureConfigError.value)
const description = computed(() => {
  if (appVerificationChallenge.value?.purpose === 'startup') return t('绘制已设置的手势，解锁后进入应用。', 'Draw your saved pattern to unlock the app.')
  if (appVerificationChallenge.value?.purpose === 'data-mode') return t('请验证身份后切换数据模式。', 'Verify your identity to change data mode.')
  return t('请验证身份后修改手势解锁。', 'Verify your identity to change pattern unlock.')
})

watch(() => appVerificationChallenge.value?.id, id => {
  pattern.value = ''
  now.value = Date.now()
  if (timer) clearInterval(timer)
  timer = id === undefined ? undefined : setInterval(() => { now.value = Date.now() }, 250)
}, { immediate: true })
onBeforeUnmount(() => { if (timer) clearInterval(timer) })

async function verify(value: string) {
  if (disabled.value) return
  const id = appVerificationChallenge.value?.id
  try { await submitUnlockGesture(value) }
  finally {
    if (appVerificationChallenge.value?.id === id) pattern.value = ''
    now.value = Date.now()
  }
}
</script>

<template>
  <n-modal :show="appVerificationChallenge !== null" :mask-closable="false" :close-on-esc="false" :auto-focus="true">
    <n-card v-if="appVerificationChallenge" class="app-verification-card" role="dialog" aria-modal="true" aria-labelledby="app-verification-title">
      <div class="verification-heading"><LockKeyhole :size="24" aria-hidden="true" /><h2 id="app-verification-title">{{ t('手势解锁', 'Pattern unlock') }}</h2></div>
      <p class="verification-description">{{ description }}</p>
      <n-alert v-if="gestureConfigError" type="error" role="alert">{{ appVerificationChallenge.systemAvailable ? t('手势配置无法读取，请使用系统验证后重新设置手势。', 'The pattern configuration could not be read. Use system verification, then set a new pattern.') : t('手势配置无法读取，当前浏览器没有系统备用验证。', 'The pattern configuration could not be read. This browser has no system verification fallback.') }}</n-alert>
      <GesturePad v-else v-model="pattern" :disabled="disabled" concealed @complete="verify" />
      <n-alert v-if="appVerificationChallenge.error" type="error" role="alert">{{ appVerificationChallenge.error }}</n-alert>
      <p v-if="remaining" class="verification-description" role="status" aria-live="polite">{{ t(`请在 ${remaining} 秒后重试手势。`, `Try the pattern again in ${remaining} seconds.`) }}</p>
      <div class="verification-actions">
        <n-button secondary @click="cancelAppVerification">{{ t('取消验证', 'Cancel verification') }}</n-button>
        <n-button v-if="appVerificationChallenge.systemAvailable" secondary :loading="appVerificationChallenge.busy" :disabled="appVerificationChallenge.busy" @click="useSystemVerification">{{ t('使用系统验证', 'Use system verification') }}</n-button>
      </div>
    </n-card>
  </n-modal>
</template>

<style scoped>
.app-verification-card { width: min(440px, calc(100vw - 32px)); max-height: calc(100dvh - 32px); overflow-y: auto; border-radius: 24px; }
.app-verification-card :deep(.n-card__content) { display: grid; gap: 14px; }
.verification-heading { display: flex; align-items: center; gap: 10px; color: var(--pms-accent); }
.verification-heading h2 { margin: 0; color: var(--pms-text); font-size: 21px; }
.verification-description { margin: 0; color: var(--pms-muted); font-size: 13px; line-height: 1.7; }
.verification-actions { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 8px; }
</style>
