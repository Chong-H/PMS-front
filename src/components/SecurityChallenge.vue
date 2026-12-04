<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Fingerprint, KeyRound, LockKeyhole, Monitor, ScanFace, ShieldCheck, Waypoints } from '@lucide/vue'
import { NAlert, NButton, NCard, NForm, NFormItem, NInput, NModal } from 'naive-ui'
import { cancelUserVerification, completeUserVerification, securityChallenge, type VerificationMethod } from '@/security'
import { t } from '@/preferences'
import GesturePad from './GesturePad.vue'

const selected = ref<VerificationMethod | null>(null)
const credential = ref('')
const submitting = ref(false)
const localError = ref('')
const busy = computed(() => submitting.value || Boolean(securityChallenge.value?.busy))
const description = computed(() => {
  if (securityChallenge.value?.purpose === 'startup') return t('请选择一种已启用的方式，验证后进入应用。', 'Use any enabled method to enter the app.')
  if (securityChallenge.value?.purpose === 'local') return t('此旧版账号库仍由原凭据加密，请用原来启用的方式取回解密密钥。新设置的手势解锁不会更改旧库凭据。', 'This older vault still uses its original credential to protect its encryption key. A newly configured unlock pattern does not change older vault credentials.')
  return t('请先任选一项已录入的方式验证，再修改安全设置。', 'Verify with any enrolled method before changing security settings.')
})
const methodLabel = (method: VerificationMethod) => ({ password: t('口令', 'Password'), gesture: t('手势', 'Pattern'), face: t('人脸验证', 'Face verification'), fingerprint: t('指纹验证', 'Fingerprint verification'), hello: 'Windows Hello', windows: t('Windows 登录密码', 'Windows login password'), passkey: t('设备验证（WebAuthn）', 'Device verification (WebAuthn)'), system: t('旧版系统验证', 'Legacy system verification') })[method]
const methodIcon = (method: VerificationMethod) => ({ password: KeyRound, gesture: Waypoints, face: ScanFace, fingerprint: Fingerprint, hello: ShieldCheck, windows: Monitor, passkey: ShieldCheck, system: ShieldCheck })[method]
const isDeviceMethod = computed(() => selected.value !== null && selected.value !== 'password' && selected.value !== 'gesture')
const deviceDescription = computed(() => {
  if (selected.value === 'fingerprint') return t('请将手指放在设备的指纹传感器上。此步骤只接受指纹验证，可随时取消。', 'Place your finger on the device fingerprint sensor. This step accepts fingerprint only and can be cancelled.')
  if (selected.value === 'face') return t('请正对设备的人脸识别传感器，完成独立人脸验证。', 'Face the device face-recognition sensor to complete independent face verification.')
  if (selected.value === 'hello') return t('请在 Windows Hello 窗口中使用系统提供的 PIN、人脸或指纹选项验证。应用不区分本次具体用了哪一种；此方式与专用人脸和指纹验证独立。', 'Use a PIN, face or fingerprint option offered by Windows Hello. The app does not distinguish which option was used. This is separate from dedicated face and fingerprint verification.')
  if (selected.value === 'passkey') return t('请在浏览器的 WebAuthn 系统提示中验证设备凭据。Windows 11 可通过 Windows Hello 提供 PIN、人脸或指纹选项，由系统决定；应用不区分本次使用哪一种，这与独立人脸和指纹验证不同。无需填写用户名。', 'Verify the device credential in your browser’s WebAuthn system prompt. On Windows 11, Windows Hello can offer PIN, face or fingerprint options chosen by the system. The app does not distinguish which option was used; this is separate from dedicated face and fingerprint verification. No username is required.')
  if (selected.value === 'windows') return t('请在 Windows 系统窗口输入当前登录账户的密码。密码仅用于本机验证，不会保存。', 'Enter the current Windows account password in the Windows system prompt. It is used only for verification on this device and is never saved.')
  return t('此验证方式仅用于取回旧版账号库的解密密钥。', 'This legacy method is only used to recover the encryption key for an older vault.')
})

function clear() { credential.value = ''; localError.value = '' }
watch(() => securityChallenge.value?.id, () => {
  clear()
  submitting.value = false
  selected.value = securityChallenge.value?.methods[0] ?? null
}, { immediate: true })

function select(method: VerificationMethod) {
  if (busy.value || !securityChallenge.value?.methods.includes(method)) return
  clear()
  selected.value = method
}

async function verify(pattern?: string) {
  const challenge = securityChallenge.value
  const method = selected.value
  if (!challenge || !method || busy.value || !challenge.methods.includes(method)) return
  const value = method === 'gesture' && pattern ? pattern : credential.value
  if (!isDeviceMethod.value && !value) {
    localError.value = t('请输入验证凭据。', 'Enter your verification credential.')
    return
  }
  submitting.value = true
  localError.value = ''
  try {
    await completeUserVerification(method, isDeviceMethod.value ? undefined : value)
  } catch (error) {
    if (securityChallenge.value?.id === challenge.id) localError.value = error instanceof Error ? error.message : t('验证失败，请重试。', 'Verification failed. Try again.')
  } finally {
    if (securityChallenge.value?.id === challenge.id) {
      credential.value = ''
      submitting.value = false
    }
  }
}

function cancel() {
  clear()
  cancelUserVerification()
}
</script>

<template>
  <n-modal :show="securityChallenge !== null" :mask-closable="false" :close-on-esc="false" :auto-focus="true">
    <n-card v-if="securityChallenge" class="verification-card" role="dialog" aria-modal="true" aria-labelledby="security-challenge-title">
      <div class="verification-heading"><LockKeyhole :size="24" aria-hidden="true" /><h2 id="security-challenge-title">{{ t('身份验证', 'Verify your identity') }}</h2></div>
      <p class="verification-description">{{ description }}</p>
      <div class="verification-methods" role="group" :aria-label="t('选择验证方式', 'Choose a verification method')">
        <n-button v-for="method in securityChallenge.methods" :key="method" :type="selected === method ? 'primary' : 'default'" :secondary="selected !== method" :aria-pressed="selected === method" :disabled="busy" @click="select(method)">
          <template #icon><component :is="methodIcon(method)" :size="17" aria-hidden="true" /></template>
          {{ methodLabel(method) }}
        </n-button>
      </div>
      <n-alert v-if="localError || securityChallenge.error" type="error" role="alert">{{ localError || securityChallenge.error }}</n-alert>
      <n-form class="verification-form" label-placement="top" :disabled="busy" @submit.prevent="verify()">
        <n-form-item v-if="selected === 'password'" :label="t('口令', 'Password')" :label-props="{ for: 'security-challenge-password' }" :show-feedback="false">
          <n-input id="security-password-control" v-model:value="credential" type="password" show-password-on="click" :input-props="{ id: 'security-challenge-password', autocomplete: 'current-password', spellcheck: false }" :placeholder="t('输入已设置的口令', 'Enter your password')" />
        </n-form-item>
        <GesturePad v-else-if="selected === 'gesture'" v-model="credential" :disabled="busy" concealed @complete="verify" />
        <p v-else-if="isDeviceMethod" class="system-description">{{ deviceDescription }}</p>
        <div class="verification-actions">
          <n-button secondary :disabled="false" @click="cancel">{{ t('取消验证', 'Cancel verification') }}</n-button>
          <n-button v-if="selected !== 'gesture'" type="primary" attr-type="submit" :loading="busy">{{ isDeviceMethod ? t('开始设备验证', 'Verify with device') : t('验证', 'Verify') }}</n-button>
        </div>
      </n-form>
    </n-card>
  </n-modal>
</template>

<style scoped>
.verification-card { width: min(440px, calc(100vw - 32px)); max-height: calc(100dvh - 32px); overflow-y: auto; border-radius: 24px; }
.verification-heading { display: flex; align-items: center; gap: 10px; color: var(--pms-accent); }
.verification-heading h2 { margin: 0; color: var(--pms-text); font-size: 21px; }
.verification-description, .system-description { margin: 12px 0 18px; color: var(--pms-muted); font-size: 13px; line-height: 1.7; }
.verification-methods, .verification-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.verification-methods { margin-bottom: 18px; }
.verification-form { display: grid; gap: 14px; margin-top: 16px; }
.verification-actions { justify-content: flex-end; }
</style>
