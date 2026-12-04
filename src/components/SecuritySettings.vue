<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Fingerprint, KeyRound, Monitor, Save, ScanFace, ShieldCheck, Waypoints } from '@lucide/vue'
import { NAlert, NButton, NCard, NCheckbox, NCheckboxGroup, NForm, NFormItem, NInput, useMessage } from 'naive-ui'
import { getNativeSecurityCapabilities, openBiometricEnrollment } from '@/lib/nativeSecurity'
import { cancelUserVerification, requestUserVerification, securityChallenge, securityProfile, setupSecurity, updateUserSecurity, useUserAuthorization, type SecurityAuthorization, type VerificationMethod } from '@/security'
import { t } from '@/preferences'
import GesturePad from './GesturePad.vue'

defineProps<{ onboarding?: boolean }>()
const emit = defineEmits<{ complete: []; skip: [] }>()
type DeviceMethod = 'face' | 'fingerprint' | 'hello' | 'windows' | 'passkey'
const deviceMethods: DeviceMethod[] = ['passkey', 'face', 'fingerprint', 'hello', 'windows']
const message = useMessage()
const editing = ref<'password' | 'gesture' | null>(null)
const password = ref('')
const confirmation = ref('')
const gesture = ref('')
const gestureConfirmation = ref('')
const gestureStage = ref(1)
const startupMethods = ref<VerificationMethod[]>([])
const localMethods = ref<VerificationMethod[]>([])
const busy = ref(false)
const loadingCapabilities = ref(false)
const errorText = ref('')
const activeDevice = ref<DeviceMethod | null>(null)
const cancelRequested = ref(false)
const capabilities = ref<Awaited<ReturnType<typeof getNativeSecurityCapabilities>> | null>(null)
const hasCredentials = computed(() => Boolean(securityProfile.value && Object.values(securityProfile.value.credentials).some(Boolean)))
let mounted = true
let settingsChallengeId: number | null = null
let ownFirstSetup = false

const labels = computed<Record<VerificationMethod, string>>(() => ({
  password: t('口令', 'Password'), gesture: t('手势', 'Pattern'), face: t('人脸验证', 'Face verification'),
  fingerprint: t('指纹验证', 'Fingerprint verification'), hello: 'Windows Hello', windows: t('Windows 登录密码', 'Windows login password'),
  passkey: t('设备验证（WebAuthn）', 'Device verification (WebAuthn)'),
  system: t('旧版系统验证', 'Legacy system verification'),
}))
const icons = { password: KeyRound, gesture: Waypoints, face: ScanFace, fingerprint: Fingerprint, hello: ShieldCheck, windows: Monitor, passkey: ShieldCheck, system: ShieldCheck }
const policyMethods = computed<VerificationMethod[]>(() => ['password', 'gesture', 'passkey', 'face', 'fingerprint', 'hello', 'windows', ...(securityProfile.value?.credentials.system ? ['system' as const] : [])])
function enrolled(method: VerificationMethod) { return Boolean(securityProfile.value?.credentials[method]) }
function capability(method: DeviceMethod) { return capabilities.value?.methods?.[method] }
function canEnroll(method: DeviceMethod) { return Boolean(capability(method)?.canEnroll) }
function canVerify(method: DeviceMethod) { return Boolean(capability(method)?.canAuthenticate) }
function reason(method: DeviceMethod) {
  if (loadingCapabilities.value || !capabilities.value) return t('正在扫描设备能力…', 'Scanning device capabilities…')
  const entry = capability(method)
  if (method === 'passkey' && capabilities.value.platform !== 'browser') return t('此选项仅用于浏览器版本；安装版请使用设备支持的其他验证方式。', 'This option is for the browser version. In the installed app, use another supported device method.')
  if (entry?.reason === 'browser_native_unavailable') {
    if (method === 'hello') return t('此项用于 Windows 安装版。浏览器中请使用“设备验证（WebAuthn）”调用 Windows Hello。', 'This option requires the Windows installed app. In a browser, use Device verification (WebAuthn) for Windows Hello.')
    return t('网页无法直接独立调用此设备接口；请使用安装版检测设备支持情况，或使用浏览器的设备验证（WebAuthn）。', 'A web page cannot directly use this independent device interface. Use the installed app to check device support, or choose Device verification (WebAuthn) in the browser.')
  }
  const messages: Record<string, [string, string]> = {
    independent_face_api_unavailable: ['此平台没有可供应用独立调用的人脸验证接口。', 'This platform does not expose independent face verification to apps.'],
    face_hardware_missing: ['设备未检测到可用的人脸识别传感器。', 'No usable face-recognition sensor was detected.'],
    fingerprint_hardware_missing: ['设备未检测到可用的指纹传感器。', 'No usable fingerprint sensor was detected.'],
    fingerprint_not_enrolled: ['设备支持指纹，请先完成设备指纹录入。', 'Fingerprint is supported. Enroll a fingerprint on the device first.'],
    fingerprint_unavailable: ['指纹验证暂不可用，请检查设备设置后刷新。', 'Fingerprint verification is temporarily unavailable. Check device settings and refresh.'],
    platform_unsupported: ['当前运行环境不支持此验证方式。', 'This verification method is unavailable in the current environment.'],
    windows_credentials_not_configured: ['请先配置 Windows 登录密码。', 'Configure a Windows login password first.'],
    windows_credentials_unavailable: ['Windows 登录密码验证暂不可用。', 'Windows login password verification is temporarily unavailable.'],
    windows_hello_not_configured: ['请先在 Windows 登录选项中配置 Windows Hello。', 'Configure Windows Hello in Windows sign-in options first.'],
    windows_hello_unavailable: ['Windows Hello 暂不可用，请检查 Windows 登录选项。', 'Windows Hello is unavailable. Check Windows sign-in options.'],
    browser_windows_password_unavailable: ['普通网页无法直接校验 Windows 账户密码；此方式需要 Windows 安装版。', 'A web page cannot directly verify a Windows account password. This method requires the Windows installed app.'],
    webauthn_insecure_context: ['设备验证需要 HTTPS 或 localhost 安全环境。', 'Device verification requires HTTPS or localhost.'],
    webauthn_unsupported: ['当前浏览器不支持所需的 WebAuthn 设备验证。', 'This browser does not support the required WebAuthn device verification.'],
    webauthn_no_platform_authenticator: ['当前浏览器未检测到可用的设备验证器；请检查系统登录与浏览器设置。', 'No platform authenticator is available to this browser. Check system sign-in and browser settings.'],
    webauthn_unavailable: ['浏览器设备验证暂不可用，请检查设备与浏览器设置后重试。', 'Browser device verification is unavailable. Check device and browser settings, then try again.'],
  }
  if (entry?.reason && messages[entry.reason]) return t(...messages[entry.reason])
  if (entry?.canAuthenticate) return enrolled(method) ? t('已启用，可以重新验证绑定。', 'Enabled. Verify again to rebind.') : t('设备可用，验证成功后可启用。', 'Available on this device. Verify to enable it.')
  if (entry?.state === 'not_enrolled') return t('设备支持，但尚未录入。', 'Supported by the device, but not enrolled.')
  if (entry?.state === 'no_hardware') return t('未检测到所需硬件。', 'The required hardware was not detected.')
  return t('当前环境无法独立使用此验证方式。', 'This method cannot be used independently in the current environment.')
}
const enrollmentDescription = computed(() => {
  if (activeDevice.value === 'fingerprint') return t('请将手指放在设备指纹传感器上，当前步骤只接受指纹。', 'Place your finger on the device fingerprint sensor. This step accepts fingerprint only.')
  if (activeDevice.value === 'face') return t('请正对人脸识别传感器，当前步骤只接受人脸。', 'Face the face-recognition sensor. This step accepts face verification only.')
  if (activeDevice.value === 'hello') return t('请在 Windows Hello 窗口中使用系统提供的 PIN、人脸或指纹选项验证。应用不区分本次使用了哪一种。', 'Verify in Windows Hello using a PIN, face or fingerprint option offered by Windows. The app does not distinguish which option was used.')
  if (activeDevice.value === 'passkey') return t('请完成浏览器的设备凭据创建和确认，可能出现两次系统提示，无需填写用户名。只选择保存在此设备的凭据；同步或云备份凭据不可用于纯本地模式。Windows 11 会通过 Windows Hello 提供 PIN、人脸或指纹选项，应用不区分本次使用哪一种。', 'Complete device-credential creation and confirmation in your browser. You may see two system prompts; no username is required. Choose a credential stored only on this device; synced or cloud-backed credentials cannot be used in fully local mode. On Windows 11, Windows Hello offers PIN, face or fingerprint options, and the app does not distinguish which was used.')
  return t('请在 Windows 系统窗口输入当前登录账户密码。密码仅用于本机验证，不会保存。', 'Enter the current Windows account password in the Windows system prompt. It is used only for verification on this device and is never saved.')
})
function policyDisabled(method: VerificationMethod, selected: VerificationMethod[]) {
  if (busy.value) return true
  if (selected.includes(method)) return false
  if (!enrolled(method)) return true
  return deviceMethods.includes(method as DeviceMethod) && !canVerify(method as DeviceMethod)
}
function clearSecrets() { password.value = ''; confirmation.value = ''; gesture.value = ''; gestureConfirmation.value = ''; gestureStage.value = 1 }
function resetDraft() {
  startupMethods.value = [...(securityProfile.value?.startupMethods ?? [])]
  localMethods.value = [...(securityProfile.value?.localMethods ?? [])]
  editing.value = null
  clearSecrets()
}
watch(securityProfile, resetDraft, { immediate: true })
function showError(error: unknown) { if (mounted) errorText.value = error instanceof Error ? error.message : t('操作失败，请重试。', 'The operation failed. Try again.') }
function edit(method: 'password' | 'gesture') { editing.value = editing.value === method ? null : method; clearSecrets(); errorText.value = '' }
function skip() { if (busy.value) return; cancelUserVerification(); clearSecrets(); emit('skip') }
function resetGesture() { gesture.value = ''; gestureConfirmation.value = ''; gestureStage.value = 1 }
async function existingProof(): Promise<SecurityAuthorization> {
  const verification = requestUserVerification('settings')
  settingsChallengeId = securityChallenge.value?.id ?? null
  try { return await verification } finally { settingsChallengeId = null }
}
async function refreshCapabilities() {
  if (loadingCapabilities.value) return
  loadingCapabilities.value = true
  try { const result = await getNativeSecurityCapabilities(); if (mounted) capabilities.value = result }
  catch (error) { showError(error) }
  finally { if (mounted) loadingCapabilities.value = false }
}
async function saveCredential(method: 'password' | 'gesture') {
  if (busy.value) return
  errorText.value = ''
  if (method === 'password' && ([...password.value].length < 4 || password.value !== confirmation.value)) {
    errorText.value = t('口令至少 4 个字符，且两次输入必须一致。', 'Use at least 4 characters and enter the same password twice.'); return
  }
  if (method === 'gesture' && (gesture.value.length < 6 || gesture.value !== gestureConfirmation.value)) {
    errorText.value = t('请两次绘制一致的手势，至少连接 6 个不同的点。', 'Draw the same pattern twice, connecting at least 6 different points.'); return
  }
  const credential = method === 'password' ? password.value : gesture.value
  const first = !hasCredentials.value
  ownFirstSetup = first
  busy.value = true
  try {
    if (first) await setupSecurity({ method, credential })
    else {
      const authorization = await existingProof()
      if (!mounted) return
      await updateUserSecurity(authorization, method === 'password' ? { password: credential } : { gesture: credential })
    }
    if (!mounted) return
    resetDraft()
    message.success(t('验证方式已保存', 'Verification method saved'))
    if (first) emit('complete')
  } catch (error) { showError(error) }
  finally { ownFirstSetup = false; clearSecrets(); if (mounted) busy.value = false }
}
async function enrollDevice(method: DeviceMethod) {
  if (busy.value || !canEnroll(method) || method === 'windows' || method === 'passkey') return
  busy.value = true; errorText.value = ''
  try {
    if (hasCredentials.value) {
      const authorization = await existingProof()
      if (!mounted) return
      await useUserAuthorization(authorization, 'settings', () => openBiometricEnrollment(method))
    } else await openBiometricEnrollment(method)
    if (mounted) await refreshCapabilities()
  } catch (error) { showError(error) }
  finally { if (mounted) busy.value = false }
}
async function enableDevice(method: DeviceMethod) {
  if (busy.value || !canVerify(method) || (method === 'passkey' && enrolled(method))) return
  const first = !hasCredentials.value
  busy.value = true; errorText.value = ''; cancelRequested.value = false; ownFirstSetup = first
  try {
    if (first) { activeDevice.value = method; await setupSecurity({ method }) }
    else {
      const authorization = await existingProof()
      if (!mounted) return
      activeDevice.value = method
      await updateUserSecurity(authorization, { enableMethod: method })
    }
    if (!mounted) return
    resetDraft()
    message.success(t('验证方式已启用', 'Verification method enabled'))
    if (first) emit('complete')
  } catch (error) { showError(error) }
  finally { ownFirstSetup = false; if (mounted) { activeDevice.value = null; cancelRequested.value = false; busy.value = false } }
}
function cancelEnrollment() {
  if (!activeDevice.value || cancelRequested.value) return
  cancelRequested.value = true
  cancelUserVerification()
}
async function savePolicies() {
  if (busy.value || !hasCredentials.value) return
  errorText.value = ''
  if (!startupMethods.value.length || !localMethods.value.length || [...startupMethods.value, ...localMethods.value].some(method => !enrolled(method))) {
    errorText.value = t('每个场景至少选择一种已录入的验证方式。', 'Select at least one enrolled method for each purpose.'); return
  }
  const changes = { startupMethods: [...startupMethods.value], localMethods: [...localMethods.value] }
  busy.value = true
  try {
    const authorization = await existingProof()
    if (!mounted) return
    await updateUserSecurity(authorization, changes)
    if (mounted) message.success(t('验证设置已保存', 'Verification settings saved'))
  } catch (error) { showError(error) }
  finally { if (mounted) busy.value = false }
}
function refreshOnFocus() { if (!busy.value) void refreshCapabilities() }
onMounted(() => { void refreshCapabilities(); window.addEventListener('focus', refreshOnFocus) })
onBeforeUnmount(() => {
  mounted = false
  window.removeEventListener('focus', refreshOnFocus)
  if (settingsChallengeId !== null && securityChallenge.value?.id === settingsChallengeId) cancelUserVerification()
  if (ownFirstSetup || activeDevice.value) cancelUserVerification()
  clearSecrets()
})
</script>

<template>
  <div class="security-settings">
    <n-alert v-if="errorText" type="error" role="alert">{{ errorText }}</n-alert>
    <n-card v-if="!hasCredentials" class="content-card security-intro">
      <h2>{{ t('设置安全验证', 'Set up security verification') }}</h2>
      <p class="security-note">{{ t('不需要注册账号或填写用户名。可以录入任意一种可用方式，也可以暂时跳过，之后再设置。跳过后仍可直接使用本地模式，本地账号库仍会加密保存。', 'No account or username is required. Enroll any available method, or skip and add one later. Local mode remains available when skipped, and the local vault stays encrypted.') }}</p>
      <n-button v-if="onboarding" secondary :disabled="busy" @click="skip">{{ t('暂时跳过', 'Skip for now') }}</n-button>
    </n-card>
    <n-card class="content-card">
      <div class="security-heading"><ShieldCheck :size="22" aria-hidden="true" /><h2>{{ t('可用验证方式', 'Verification methods') }}</h2><n-button size="small" secondary :disabled="busy" :loading="loadingCapabilities" @click="refreshCapabilities">{{ t('重新扫描设备', 'Scan device again') }}</n-button></div>
      <p class="security-note">{{ t('人脸、指纹分别检测并调用对应设备接口；不支持独立调用的方式不可启用。已有验证方式时，添加或修改前先验证其中一项。', 'Face and fingerprint are detected and invoked separately. A method cannot be enabled without an independent device interface. Verify with an existing method before adding or changing one.') }}</p>
      <n-alert v-if="activeDevice" class="native-enrollment" type="info">
        <strong>{{ t('请验证新方式', 'Verify the new method') }}</strong>
        <p>{{ enrollmentDescription }}</p>
        <n-button size="small" secondary :loading="cancelRequested" @click="cancelEnrollment">{{ t('取消本次录入', 'Cancel enrollment') }}</n-button>
      </n-alert>
      <div class="credential-row" data-method="password"><span><KeyRound :size="19" aria-hidden="true" />{{ t('口令', 'Password') }}<small>{{ enrolled('password') ? t('已录入', 'Enrolled') : t('未录入，可选', 'Not enrolled, optional') }}</small></span><n-button secondary :disabled="busy" @click="edit('password')">{{ editing === 'password' ? t('取消', 'Cancel') : enrolled('password') ? t('修改口令', 'Change password') : t('录入口令', 'Enroll password') }}</n-button></div>
      <n-form v-if="editing === 'password'" class="credential-editor" label-placement="top" :disabled="busy" @submit.prevent="saveCredential('password')">
        <n-form-item :label="t('口令', 'Password')" :label-props="{ for: 'security-password' }" :show-feedback="false"><n-input v-model:value="password" type="password" show-password-on="click" :input-props="{ id: 'security-password', autocomplete: 'new-password' }" :placeholder="t('至少 4 个字符', 'At least 4 characters')" /></n-form-item>
        <n-form-item :label="t('确认口令', 'Confirm password')" :label-props="{ for: 'security-password-confirmation' }" :show-feedback="false"><n-input v-model:value="confirmation" type="password" show-password-on="click" :input-props="{ id: 'security-password-confirmation', autocomplete: 'new-password' }" /></n-form-item>
        <p class="security-note">{{ t('口令由你自行选择，建议使用较长且不易猜测的内容。', 'Choose your own password. A longer, hard-to-guess password is recommended.') }}</p>
        <div class="section-actions"><n-button type="primary" attr-type="submit" :loading="busy">{{ hasCredentials ? t('验证并保存口令', 'Verify and save password') : t('保存口令', 'Save password') }}</n-button></div>
      </n-form>
      <div class="credential-row" data-method="gesture"><span><Waypoints :size="19" aria-hidden="true" />{{ t('手势', 'Pattern') }}<small>{{ enrolled('gesture') ? t('已录入', 'Enrolled') : t('未录入，可选', 'Not enrolled, optional') }}</small></span><n-button secondary :disabled="busy" @click="edit('gesture')">{{ editing === 'gesture' ? t('取消', 'Cancel') : enrolled('gesture') ? t('重新录入手势', 'Enroll pattern again') : t('录入手势', 'Enroll pattern') }}</n-button></div>
      <div v-if="editing === 'gesture'" class="credential-editor">
        <p class="security-note">{{ gestureStage === 1 ? t('绘制手势，至少连接 6 个不同的点。', 'Draw a pattern connecting at least 6 different points.') : t('再次绘制同一手势以确认。', 'Draw the same pattern again to confirm.') }}</p>
        <GesturePad v-show="gestureStage === 1" v-model="gesture" :disabled="busy" @complete="gestureStage = 2" />
        <GesturePad v-show="gestureStage === 2" v-model="gestureConfirmation" :disabled="busy" />
        <p v-if="gestureConfirmation" class="security-note" role="status">{{ gesture === gestureConfirmation ? t('两次手势一致。', 'Patterns match.') : t('两次手势不一致，请重新绘制。', 'Patterns do not match. Draw again.') }}</p>
        <div class="section-actions"><n-button secondary :disabled="busy" @click="resetGesture">{{ t('重新绘制', 'Restart pattern') }}</n-button><n-button type="primary" :loading="busy" @click="saveCredential('gesture')">{{ hasCredentials ? t('验证并保存手势', 'Verify and save pattern') : t('保存手势', 'Save pattern') }}</n-button></div>
      </div>
      <section v-for="method in deviceMethods" :key="method" class="device-method" :data-method="method">
        <div class="credential-row"><span><component :is="icons[method]" :size="19" aria-hidden="true" />{{ labels[method] }}<small>{{ enrolled(method) ? t('已启用', 'Enabled') : t('未启用', 'Not enabled') }}</small></span></div>
        <p class="security-note device-reason" role="status">{{ reason(method) }}</p>
        <p v-if="method === 'windows'" class="security-note">{{ t('在 Windows 系统窗口输入当前登录账户的密码。密码仅用于本机身份验证，不会保存；此方式与应用口令、人脸和指纹分别设置。', 'Enter the current Windows account password in the Windows system prompt. The password is used only for local identity verification and is never saved. Configure this separately from the app password, face and fingerprint methods.') }}</p>
        <p v-if="method === 'hello'" class="security-note">{{ t('Windows Hello 提供设备已配置的 PIN、人脸或指纹选项，由 Windows 系统处理。应用不区分此次用了哪种方式；它与专用人脸、专用指纹和 Windows 登录密码分别设置。', 'Windows Hello offers the PIN, face or fingerprint options configured on this device. Windows handles verification, and the app does not distinguish which option was used. Configure it separately from dedicated face, dedicated fingerprint and the Windows login password.') }}</p>
        <p v-if="method === 'passkey'" class="security-note">{{ t('浏览器通过 WebAuthn 创建设备凭据并确认，可能出现两次系统提示，无需用户名。Windows 11 可通过 Windows Hello 提供 PIN、人脸或指纹选项，由系统决定可用选项；应用不区分此次用了哪种方式，也不将它当作独立人脸或指纹验证。', 'The browser uses WebAuthn to create and confirm a device credential. You may see two system prompts; no username is required. On Windows 11, Windows Hello can offer PIN, face or fingerprint options chosen by the system. The app does not distinguish which option was used or treat it as dedicated face or fingerprint verification.') }}</p>
        <p v-if="method === 'passkey'" class="security-note">{{ t('只绑定保存在此设备的凭据；同步或云备份凭据不可用于纯本地模式。', 'Bind only a credential stored on this device; synced or cloud-backed credentials cannot be used in fully local mode.') }}</p>
        <p v-if="method === 'passkey' && enrolled(method)" class="security-note">{{ t('此浏览器已绑定设备凭据，可在下方选择用于开屏和本地操作验证。', 'A device credential is already bound to this browser. Select it below for startup and local-operation verification.') }}</p>
        <div v-if="method !== 'passkey' || !enrolled(method)" class="device-actions">
          <n-button v-if="method !== 'windows' && method !== 'passkey'" secondary :disabled="busy || !canEnroll(method)" @click="enrollDevice(method)">{{ method === 'face' ? t('设备录入人脸', 'Enroll face on device') : method === 'hello' ? t('Windows Hello 设置', 'Windows Hello settings') : t('设备录入指纹', 'Enroll fingerprint on device') }}</n-button>
          <n-button secondary :disabled="busy || !canVerify(method)" @click="enableDevice(method)">{{ enrolled(method) ? t('重新验证并绑定', 'Verify and rebind') : t('验证并启用', 'Verify and enable') }}</n-button>
        </div>
      </section>
      <n-alert v-if="enrolled('system')" type="info" class="legacy-notice">{{ t('检测到旧版系统验证记录。它仅保留兼容访问；可添加上面的独立验证方式，再修改场景选择。', 'A legacy system verification record is retained for access. Enroll an independent method above, then update your verification choices.') }}</n-alert>
    </n-card>
    <n-form v-if="hasCredentials" label-placement="top" :disabled="busy" @submit.prevent="savePolicies">
      <n-card class="content-card">
        <div class="security-heading"><ShieldCheck :size="22" aria-hidden="true" /><h2>{{ t('验证场景', 'Verification purposes') }}</h2></div>
        <p class="security-note">{{ t('分别选择开屏和本地操作所需方式。每个场景可多选，任选一种通过即可。未录入或设备不可用的方式不能新增选择。', 'Choose startup and local-operation methods independently. Any selected method can verify you. Unenrolled or unavailable methods cannot be newly selected.') }}</p>
        <fieldset class="policy-field"><legend>{{ t('开屏验证', 'Startup verification') }}</legend><n-checkbox-group v-model:value="startupMethods" class="policy-methods"><n-checkbox v-for="method in policyMethods" :key="method" :value="method" :disabled="policyDisabled(method, startupMethods)">{{ labels[method] }}</n-checkbox></n-checkbox-group></fieldset>
        <fieldset class="policy-field"><legend>{{ t('本地账号库操作', 'Local vault operations') }}</legend><n-checkbox-group v-model:value="localMethods" class="policy-methods"><n-checkbox v-for="method in policyMethods" :key="method" :value="method" :disabled="policyDisabled(method, localMethods)">{{ labels[method] }}</n-checkbox></n-checkbox-group></fieldset>
        <p class="security-note">{{ t('修改验证方式和场景前，任选一项已录入的方式确认身份。没有强制保留的口令方式。', 'Verify with any enrolled method before changing credentials or purposes. A password is optional.') }}</p>
        <div class="section-actions"><n-button type="primary" attr-type="submit" :loading="busy"><template #icon><Save :size="17" aria-hidden="true" /></template>{{ t('验证并保存场景', 'Verify and save purposes') }}</n-button></div>
      </n-card>
    </n-form>
  </div>
</template>

<style scoped>
.security-settings, .credential-editor { display: grid; gap: 16px; }
.security-heading { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; margin-bottom: 16px; color: var(--pms-accent); }
.security-heading h2 { flex: 1; margin: 0; color: var(--pms-text); font-size: 18px; font-weight: 680; }
.security-intro h2 { margin: 0; font-size: 20px; }
.security-note { margin: 10px 0 16px; color: var(--pms-muted); font-size: 13px; line-height: 1.7; }
.credential-row { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; padding: 14px 0; }
.credential-row > span { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; font-weight: 600; }
.credential-row small { color: var(--pms-muted); font-weight: 400; }
.credential-editor { padding: 14px; margin-bottom: 12px; border: 1px solid var(--pms-line); border-radius: 16px; }
.device-method { border-top: 1px solid var(--pms-line); padding: 6px 0 16px; }
.device-method .credential-row { padding-bottom: 0; }
.device-actions, .section-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.policy-field { padding: 14px 0; border: 0; border-bottom: 1px solid var(--pms-line); }
.policy-field legend { font-weight: 650; color: var(--pms-text); }
.policy-methods { display: grid; gap: 12px; margin-top: 8px; }
.section-actions, .legacy-notice { margin-top: 16px; }
</style>
