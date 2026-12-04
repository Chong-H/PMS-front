<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { Waypoints } from '@lucide/vue'
import { NAlert, NButton, NCard, useMessage } from 'naive-ui'
import { cancelAppVerification, gestureConfigError, hasGestureUnlock, refreshGestureUnlock, removeUnlockGesture, saveUnlockGesture } from '@/lib/appVerification'
import { t } from '@/preferences'
import GesturePad from './GesturePad.vue'

refreshGestureUnlock()
const message = useMessage()
const editing = ref(false)
const stage = ref(1)
const pattern = ref('')
const confirmation = ref('')
const busy = ref(false)
const errorText = ref('')
const matches = computed(() => pattern.value.length >= 6 && pattern.value === confirmation.value)
let mounted = true

function reset() { pattern.value = ''; confirmation.value = ''; stage.value = 1; errorText.value = '' }
function edit() { reset(); editing.value = !editing.value }
async function save() {
  if (busy.value || !matches.value) return
  const value = pattern.value
  busy.value = true
  errorText.value = ''
  try {
    await saveUnlockGesture(value)
    if (mounted) { editing.value = false; reset(); message.success(t('手势解锁已启用', 'Pattern unlock enabled')) }
  } catch (error) {
    if (mounted) errorText.value = error instanceof Error ? error.message : t('手势保存失败，请重试。', 'Could not save the pattern. Try again.')
  } finally { busy.value = false }
}
async function remove() {
  if (busy.value) return
  busy.value = true
  errorText.value = ''
  try {
    await removeUnlockGesture()
    if (mounted) { editing.value = false; reset(); message.success(t('手势解锁已关闭', 'Pattern unlock disabled')) }
  } catch (error) {
    if (mounted) errorText.value = error instanceof Error ? error.message : t('无法关闭手势解锁，请重试。', 'Could not disable pattern unlock. Try again.')
  } finally { busy.value = false }
}
onBeforeUnmount(() => {
  mounted = false
  if (busy.value) cancelAppVerification()
  reset()
})
</script>

<template>
  <n-card class="content-card gesture-unlock-settings">
    <h2><Waypoints :size="21" aria-hidden="true" />{{ t('手势解锁', 'Pattern unlock') }}<small>{{ hasGestureUnlock ? t('已启用', 'Enabled') : t('未启用', 'Disabled') }}</small></h2>
    <p>{{ t('手机用手指滑动，电脑用鼠标按住拖动，连接至少 6 个不同的点。设置后，开屏和切换数据模式时都可使用手势，也可选择系统验证。', 'On a phone, swipe with your finger; on a computer, drag with the mouse. Connect at least 6 different points. Once enabled, use the pattern at startup and when changing data mode, or choose system verification.') }}</p>
    <p>{{ t('手势只保存在当前设备；添加、修改或关闭时需要验证身份。忘记手势时，安装版可使用已配置的系统验证恢复；浏览器没有系统备用验证，请记住手势。', 'The pattern is saved only on this device. Adding, changing or disabling it requires identity verification. Installed apps can recover through configured system verification; browsers have no system fallback, so remember your pattern.') }}</p>
    <n-alert v-if="gestureConfigError" type="error">{{ t('手势配置无法读取，请通过系统验证重新设置或关闭。', 'The pattern configuration could not be read. Use system verification to reset or disable it.') }}</n-alert>
    <n-alert v-if="errorText" type="error" role="alert">{{ errorText }}</n-alert>
    <div class="gesture-setting-actions">
      <n-button type="primary" :disabled="busy" @click="edit">{{ editing ? t('取消设置', 'Cancel setup') : hasGestureUnlock || gestureConfigError ? t('修改手势', 'Change pattern') : t('添加手势', 'Add pattern') }}</n-button>
      <n-button v-if="hasGestureUnlock || gestureConfigError" secondary :disabled="busy" @click="remove">{{ t('关闭手势解锁', 'Disable pattern unlock') }}</n-button>
    </div>
    <div v-if="editing" class="gesture-editor">
      <p role="status">{{ stage === 1 ? t('第一步：绘制新手势。', 'Step 1: draw a new pattern.') : t('第二步：再次绘制同一手势。', 'Step 2: draw the same pattern again.') }}</p>
      <GesturePad v-show="stage === 1" v-model="pattern" :disabled="busy" @complete="stage = 2" />
      <GesturePad v-show="stage === 2" v-model="confirmation" :disabled="busy" concealed />
      <p v-if="confirmation" role="status">{{ matches ? t('两次手势一致，可以保存。', 'Patterns match. Ready to save.') : t('两次手势不一致，请重新绘制。', 'Patterns do not match. Draw again.') }}</p>
      <div class="gesture-setting-actions">
        <n-button secondary :disabled="busy" @click="reset">{{ t('重新设置', 'Start again') }}</n-button>
        <n-button type="primary" :disabled="!matches || busy" :loading="busy" @click="save">{{ t('验证并保存手势', 'Verify and save pattern') }}</n-button>
      </div>
    </div>
  </n-card>
</template>

<style scoped>
.gesture-unlock-settings :deep(.n-card__content), .gesture-editor { display: grid; gap: 16px; }
.gesture-unlock-settings h2 { display: flex; align-items: center; flex-wrap: wrap; gap: 9px; margin: 0; color: var(--pms-text); font-size: 17px; font-weight: 680; }
.gesture-unlock-settings h2 svg { flex-shrink: 0; color: var(--pms-accent); }
.gesture-unlock-settings h2 small { margin-left: auto; color: var(--pms-muted); font-size: 12px; font-weight: 400; }
.gesture-unlock-settings p { margin: 0; color: var(--pms-muted); font-size: 14px; line-height: 1.75; }
.gesture-setting-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.gesture-editor { padding-top: 16px; border-top: 1px solid var(--pms-line); }
</style>
