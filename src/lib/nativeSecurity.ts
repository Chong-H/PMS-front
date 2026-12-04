import { invoke, isTauri } from '@tauri-apps/api/core'
import { language, t } from '@/preferences'
import { cancelBrowserVerification, getBrowserSecurityCapability, protectBrowserSecret, removeBrowserSecret, unprotectBrowserSecret } from '@/lib/browserSecurity'

export type BiometricState = 'available' | 'not_enrolled' | 'no_hardware' | 'unavailable' | 'unsupported'
export type NativeProtection = 'android-keystore-auth-per-use' | 'windows-dpapi-hello' | 'unsupported'
  | 'android-keystore-fingerprint' | 'windows-dpapi-fingerprint'
  | 'windows-dpapi-credentials'
  | 'webauthn-local-aes-gcm'
export type NativeVerificationMethod = 'face' | 'fingerprint' | 'windows' | 'hello' | 'passkey'
export interface DeviceVerificationCapability {
  state: BiometricState
  canAuthenticate: boolean
  canEnroll: boolean
  reason: string
}
export interface NativeSecurityCapabilities {
  platform: 'android' | 'windows' | 'browser' | 'unsupported'
  methods: Record<NativeVerificationMethod, DeviceVerificationCapability>
  biometric: {
    state: BiometricState
    policy: 'system-strong' | 'windows-hello' | 'unsupported'
    canSelectModality: false
    protection: NativeProtection
  }
}
export interface UserSecretBinding {
  bindingId: string
  protection: NativeProtection
}

function unavailableMethods(): NativeSecurityCapabilities['methods'] {
  return Object.fromEntries(['face', 'fingerprint', 'windows', 'hello', 'passkey'].map(method => [method, {
    state: 'unsupported', canAuthenticate: false, canEnroll: false, reason: 'platform_unsupported',
  }])) as NativeSecurityCapabilities['methods']
}

function validateMethod(method: unknown): asserts method is NativeVerificationMethod {
  if (method !== 'face' && method !== 'fingerprint' && method !== 'windows' && method !== 'hello' && method !== 'passkey') {
    throw new NativeSecurityError('invalid_method', t('请选择独立的设备验证方式', 'Choose a specific device verification method.'))
  }
}

const VAULT_ID = 'user-security'
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export class NativeSecurityError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message)
    this.name = 'NativeSecurityError'
  }
}

function unsupported() {
  return new NativeSecurityError('unsupported', t('当前环境不支持系统生物验证，请使用密码或手势', 'System authentication is unavailable here. Use a password or gesture.'))
}

function validateProfile(profileId: string) {
  if (!uuidPattern.test(profileId)) throw new NativeSecurityError('invalid_scope', t('用户标识无效', 'Invalid user profile.'))
}

function validateSecret(secret: string) {
  try {
    if (secret.length === 44) {
      const raw = atob(secret)
      if (raw.length === 32 && btoa(raw) === secret) return
    }
  } catch { /* Reject malformed or noncanonical encodings. */ }
  throw new NativeSecurityError('invalid_secret', t('用户密钥无效', 'Invalid user key.'))
}

function normalizeError(error: unknown): NativeSecurityError {
  if (error instanceof NativeSecurityError) return error
  const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code : 'unavailable'
  const messages: Record<string, [string, string]> = {
    cancelled: ['已取消系统验证', 'System verification was cancelled.'],
    busy: ['其他系统验证正在进行，请稍后重试', 'Another system prompt is active. Try again.'],
    locked_out: ['系统生物验证已暂时锁定，请使用密码或手势', 'System biometrics are locked. Use your password or gesture.'],
    invalidated: ['系统生物凭据已变更或密钥不可用，请使用密码登录后重新启用', 'System credentials changed or the key is unavailable. Sign in with your password and enable system unlock again.'],
    not_configured: ['此用户尚未启用系统验证', 'System unlock is not configured for this user.'],
    not_enrolled: ['请先在系统设置中录入强生物凭据', 'Enroll a strong biometric in system settings first.'],
    no_hardware: ['设备没有可用的强生物验证硬件', 'No strong biometric hardware is available.'],
    storage_error: ['无法保存或读取受保护的用户密钥', 'Could not save or read the protected user key.'],
    damaged_record: ['系统解锁记录已损坏，请使用密码登录后重新启用', 'The system unlock record is damaged. Sign in with your password and enable it again.'],
    unsupported: ['当前环境不支持系统验证', 'System authentication is unavailable on this platform.'],
    unsupported_credential: ['请使用当前 Windows 登录账户的非空密码；此方式不接受 PIN，无密码账户或设备策略可能不支持', 'Use the nonempty password of the currently signed-in Windows account, not a PIN. Passwordless accounts or device policies may not support this method.'],
    no_match: ['验证未通过，请重试所选验证方式', 'Verification failed. Try the selected verification method again.'],
    windows_password_rejected: ['Windows 账户密码验证未通过，请输入当前登录账户的密码；企业或微软账户也可能受设备策略限制', 'Windows account verification failed. Use the current account password; enterprise or Microsoft accounts may also be restricted by device policy.'],
  }
  const text = messages[code] ?? ['系统验证或密钥保护失败，请使用密码或手势重试', 'System verification or key protection failed. Use your password or gesture.']
  return new NativeSecurityError(code, t(text[0], text[1]))
}

async function nativeCall<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) throw unsupported()
  try { return await invoke<T>(command, args) }
  catch (error) { throw normalizeError(error) }
}

async function browserCall<T>(action: () => Promise<T>): Promise<T> {
  if (isTauri()) throw unsupported()
  try { return await action() }
  catch (error) {
    if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
      throw new NativeSecurityError(error.code, error.message)
    }
    throw normalizeError(error)
  }
}

export async function getNativeSecurityCapabilities(): Promise<NativeSecurityCapabilities> {
  if (!isTauri()) {
    const methods = unavailableMethods()
    for (const method of ['face', 'fingerprint', 'hello'] as const) methods[method].reason = 'browser_native_unavailable'
    methods.windows.reason = 'browser_windows_password_unavailable'
    methods.passkey = await getBrowserSecurityCapability()
    return {
      platform: 'browser', methods,
      biometric: { state: 'unsupported', policy: 'unsupported', canSelectModality: false, protection: 'unsupported' },
    }
  }
  const result = await nativeCall<NativeSecurityCapabilities>('security_capabilities')
  // An older binary cannot establish independent modality support.
  return { ...result, methods: { ...unavailableMethods(), ...result.methods,
    passkey: { state: 'unsupported', canAuthenticate: false, canEnroll: false, reason: 'webauthn_browser_only' },
  } }
}

export async function openBiometricEnrollment(preferred: 'face' | 'fingerprint' | 'system' | 'hello'): Promise<void> {
  if (!['face', 'fingerprint', 'system', 'hello'].includes(preferred)) {
    throw new NativeSecurityError('invalid_method', t('系统录入方式无效', 'Invalid system enrollment method.'))
  }
  await nativeCall<void>('open_biometric_enrollment', { preferred })
}

export async function protectUserSecret(profileId: string, secret: string, method?: NativeVerificationMethod): Promise<UserSecretBinding> {
  validateProfile(profileId)
  validateSecret(secret)
  validateMethod(method)
  const result = method === 'passkey'
    ? await browserCall(() => protectBrowserSecret(profileId, secret))
    : await nativeCall<UserSecretBinding>('protect_unlock_secret', {
      profileId, vaultId: VAULT_ID, secretBase64: secret, language: language.value, method,
    })
  const expectedProtection = method === 'fingerprint'
    ? ['android-keystore-fingerprint', 'windows-dpapi-fingerprint']
    : method === 'windows' ? ['windows-dpapi-credentials']
      : method === 'hello' ? ['windows-dpapi-hello']
        : method === 'passkey' ? ['webauthn-local-aes-gcm'] : []
  if (!result || typeof result.bindingId !== 'string' || !result.bindingId
    || !expectedProtection.includes(result.protection)) {
    throw new NativeSecurityError('protection_failed', t('系统未能安全保存用户密钥', 'The system did not securely protect the user key.'))
  }
  return result
}

export async function unprotectUserSecret(profileId: string, method?: NativeVerificationMethod): Promise<string> {
  validateProfile(profileId)
  if (method !== undefined) validateMethod(method)
  const result = method === 'passkey'
    ? { secretBase64: await browserCall(() => unprotectBrowserSecret(profileId)) }
    : await nativeCall<{ secretBase64: string }>('unprotect_unlock_secret', {
      profileId, vaultId: VAULT_ID, language: language.value, ...(method === undefined ? {} : { method }),
    })
  if (!result || typeof result.secretBase64 !== 'string') {
    throw new NativeSecurityError('protection_failed', t('系统未返回有效用户密钥', 'The system did not return a valid user key.'))
  }
  validateSecret(result.secretBase64)
  return result.secretBase64
}

export async function removeUserSecret(profileId: string, method?: NativeVerificationMethod): Promise<void> {
  validateProfile(profileId)
  if (method !== undefined) validateMethod(method)
  if (method === 'passkey') { await browserCall(() => removeBrowserSecret(profileId)); return }
  await nativeCall<void>('remove_unlock_secret', { profileId, vaultId: VAULT_ID, ...(method === undefined ? {} : { method }) })
}

export async function cancelNativeVerification(): Promise<void> {
  cancelBrowserVerification()
  if (isTauri()) await nativeCall<void>('cancel_device_verification')
}
