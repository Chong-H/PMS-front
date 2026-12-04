import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getNativeSecurityCapabilities, NativeSecurityError, openBiometricEnrollment,
  protectUserSecret, removeUserSecret, unprotectUserSecret,
  cancelNativeVerification,
} from '@/lib/nativeSecurity'
import { language } from '@/preferences'

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => bridge)
const browser = vi.hoisted(() => ({
  getBrowserSecurityCapability: vi.fn(), protectBrowserSecret: vi.fn(), unprotectBrowserSecret: vi.fn(),
  removeBrowserSecret: vi.fn(), cancelBrowserVerification: vi.fn(),
}))
vi.mock('@/lib/browserSecurity', () => browser)
const profileId = '01234567-89ab-4cde-8fab-0123456789ab'
const secret = btoa(String.fromCharCode(...new Uint8Array(32).fill(42)))

beforeEach(() => {
  vi.resetAllMocks()
  bridge.isTauri.mockReturnValue(true)
  browser.getBrowserSecurityCapability.mockResolvedValue({ state: 'unsupported', canAuthenticate: false, canEnroll: false, reason: 'webauthn_unsupported' })
  language.value = 'zh-CN'
})
afterEach(() => { vi.restoreAllMocks() })

describe('native user key protection bridge', () => {
  it('reports unsupported browser capabilities and never pretends biometric authentication succeeded', async () => {
    bridge.isTauri.mockReturnValue(false)
    expect(await getNativeSecurityCapabilities()).toMatchObject({
      platform: 'browser', biometric: { state: 'unsupported', canSelectModality: false },
      methods: { hello: { state: 'unsupported', canAuthenticate: false, canEnroll: false } },
    })
    await expect(protectUserSecret(profileId, secret, 'fingerprint')).rejects.toMatchObject({ code: 'unsupported' })
    await expect(protectUserSecret(profileId, secret, 'hello')).rejects.toMatchObject({ code: 'unsupported' })
    await expect(unprotectUserSecret(profileId)).rejects.toMatchObject({ code: 'unsupported' })
    await expect(openBiometricEnrollment('face')).rejects.toMatchObject({ code: 'unsupported' })
    expect(bridge.invoke).not.toHaveBeenCalled()
  })

  it('reports browser platform verification independently from native Hello and account passwords', async () => {
    bridge.isTauri.mockReturnValue(false)
    const available = { state: 'available', canAuthenticate: true, canEnroll: false, reason: '' }
    browser.getBrowserSecurityCapability.mockResolvedValue(available)
    const result = await getNativeSecurityCapabilities()
    expect(result.platform).toBe('browser')
    expect(result.methods.passkey).toEqual(available)
    expect(result.methods.hello).toMatchObject({ canAuthenticate: false, reason: 'browser_native_unavailable' })
    expect(result.methods.windows).toMatchObject({ canAuthenticate: false, reason: 'browser_windows_password_unavailable' })
    expect(bridge.invoke).not.toHaveBeenCalled()
  })

  it('routes browser credential protection and fresh unlock to WebAuthn without a native bridge', async () => {
    bridge.isTauri.mockReturnValue(false)
    browser.protectBrowserSecret.mockResolvedValue({ bindingId: 'local-binding', protection: 'webauthn-local-aes-gcm' })
    await expect(protectUserSecret(profileId, secret, 'passkey')).resolves.toEqual({ bindingId: 'local-binding', protection: 'webauthn-local-aes-gcm' })
    expect(browser.protectBrowserSecret).toHaveBeenCalledWith(profileId, secret)
    browser.unprotectBrowserSecret.mockResolvedValue(secret)
    await expect(unprotectUserSecret(profileId, 'passkey')).resolves.toBe(secret)
    await removeUserSecret(profileId, 'passkey')
    expect(browser.removeBrowserSecret).toHaveBeenCalledWith(profileId)
    await cancelNativeVerification()
    expect(browser.cancelBrowserVerification).toHaveBeenCalled()
    expect(bridge.invoke).not.toHaveBeenCalled()
  })

  it('rejects a wrong protection scheme or malformed browser key, and preserves WebAuthn cancellation', async () => {
    bridge.isTauri.mockReturnValue(false)
    browser.protectBrowserSecret.mockResolvedValue({ bindingId: 'wrong', protection: 'windows-dpapi-hello' })
    await expect(protectUserSecret(profileId, secret, 'passkey')).rejects.toMatchObject({ code: 'protection_failed' })
    browser.unprotectBrowserSecret.mockResolvedValue('not-a-key')
    await expect(unprotectUserSecret(profileId, 'passkey')).rejects.toMatchObject({ code: 'invalid_secret' })
    browser.unprotectBrowserSecret.mockRejectedValue(Object.assign(new Error('已取消浏览器验证'), { code: 'cancelled' }))
    await expect(unprotectUserSecret(profileId, 'passkey')).rejects.toMatchObject({ code: 'cancelled', message: '已取消浏览器验证' })
    expect(bridge.invoke).not.toHaveBeenCalled()
  })

  it('keeps browser-only bindings unavailable in the native runtime', async () => {
    bridge.invoke.mockResolvedValue({ platform: 'windows', methods: { passkey: { canAuthenticate: true } }, biometric: {} })
    expect((await getNativeSecurityCapabilities()).methods.passkey.canAuthenticate).toBe(false)
    await expect(protectUserSecret(profileId, secret, 'passkey')).rejects.toMatchObject({ code: 'unsupported' })
    await expect(unprotectUserSecret(profileId, 'passkey')).rejects.toMatchObject({ code: 'unsupported' })
    expect(browser.protectBrowserSecret).not.toHaveBeenCalled()
    expect(browser.unprotectBrowserSecret).not.toHaveBeenCalled()
  })

  it('queries native capabilities without reading credentials', async () => {
    const capability = { platform: 'android', biometric: {
      state: 'available', policy: 'system-strong', canSelectModality: false,
      protection: 'android-keystore-auth-per-use',
    } }
    bridge.invoke.mockResolvedValueOnce(capability)
    const detected = await getNativeSecurityCapabilities()
    expect(detected).toMatchObject(capability)
    expect(detected.methods.fingerprint.canAuthenticate).toBe(false)
    expect(bridge.invoke).toHaveBeenCalledWith('security_capabilities', undefined)
  })

  it('sends only the selected profile and random key to the native protect command', async () => {
    bridge.invoke.mockResolvedValueOnce({ bindingId: 'binding', protection: 'android-keystore-fingerprint' })
    expect(await protectUserSecret(profileId, secret, 'fingerprint')).toEqual({ bindingId: 'binding', protection: 'android-keystore-fingerprint' })
    expect(bridge.invoke).toHaveBeenCalledWith('protect_unlock_secret', {
      profileId, vaultId: 'user-security', secretBase64: secret, language: 'zh-CN', method: 'fingerprint',
    })
  })

  it('rejects unsafe profile paths and malformed user secrets before invoking native APIs', async () => {
    for (const invalid of ['../outside', '', profileId.toUpperCase()]) {
      await expect(protectUserSecret(invalid, secret)).rejects.toMatchObject({ code: 'invalid_scope' })
      await expect(unprotectUserSecret(invalid)).rejects.toMatchObject({ code: 'invalid_scope' })
      await expect(removeUserSecret(invalid)).rejects.toMatchObject({ code: 'invalid_scope' })
    }
    for (const invalid of ['password', secret.replace('=', ''), btoa('short'), '_'.repeat(43) + '=']) {
      await expect(protectUserSecret(profileId, invalid)).rejects.toMatchObject({ code: 'invalid_secret' })
    }
    expect(bridge.invoke).not.toHaveBeenCalled()
  })

  it('returns a validated key only from the single authentication-and-unprotect command', async () => {
    language.value = 'en'
    bridge.invoke.mockResolvedValueOnce({ secretBase64: secret })
    expect(await unprotectUserSecret(profileId)).toBe(secret)
    expect(bridge.invoke).toHaveBeenCalledWith('unprotect_unlock_secret', {
      profileId, vaultId: 'user-security', language: 'en',
    })
    bridge.invoke.mockResolvedValueOnce({ secretBase64: 'invalid' })
    await expect(unprotectUserSecret(profileId)).rejects.toMatchObject({ code: 'invalid_secret' })
  })

  it('preserves cancellation and invalidation errors without returning cached credentials', async () => {
    bridge.invoke.mockRejectedValueOnce({ code: 'cancelled', message: 'native cancellation' })
    await expect(unprotectUserSecret(profileId)).rejects.toMatchObject({ name: 'NativeSecurityError', code: 'cancelled' })
    bridge.invoke.mockRejectedValueOnce({ code: 'invalidated', message: 'changed enrollment' })
    await expect(unprotectUserSecret(profileId)).rejects.toMatchObject({ code: 'invalidated' })
    expect(bridge.invoke).toHaveBeenCalledTimes(2)
  })

  it('does not accept a claimed success without a known protection scheme', async () => {
    bridge.invoke.mockResolvedValueOnce({ bindingId: 'binding', protection: 'plaintext' })
    await expect(protectUserSecret(profileId, secret, 'fingerprint')).rejects.toBeInstanceOf(NativeSecurityError)
  })

  it('rejects generic or different-method protection when a fingerprint was requested', async () => {
    for (const protection of ['android-keystore-auth-per-use', 'windows-dpapi-hello']) {
      bridge.invoke.mockResolvedValueOnce({ bindingId: 'binding', protection })
      await expect(protectUserSecret(profileId, secret, 'fingerprint')).rejects.toMatchObject({ code: 'protection_failed' })
    }
    bridge.invoke.mockResolvedValueOnce({ bindingId: 'binding', protection: 'windows-dpapi-fingerprint' })
    await expect(protectUserSecret(profileId, secret, 'windows')).rejects.toMatchObject({ code: 'protection_failed' })
  })

  it('accepts the independently verified Windows account password protection', async () => {
    bridge.invoke.mockResolvedValueOnce({ bindingId: 'binding', protection: 'windows-dpapi-credentials' })
    await expect(protectUserSecret(profileId, secret, 'windows')).resolves.toEqual({ bindingId: 'binding', protection: 'windows-dpapi-credentials' })
    expect(bridge.invoke).toHaveBeenCalledWith('protect_unlock_secret', expect.objectContaining({ method: 'windows' }))
  })

  it('keeps new Windows Hello enrollment and unlock separate from legacy system records', async () => {
    bridge.invoke.mockResolvedValueOnce({ bindingId: 'hello-binding', protection: 'windows-dpapi-hello' })
    await expect(protectUserSecret(profileId, secret, 'hello')).resolves.toEqual({ bindingId: 'hello-binding', protection: 'windows-dpapi-hello' })
    expect(bridge.invoke).toHaveBeenLastCalledWith('protect_unlock_secret', expect.objectContaining({ method: 'hello' }))
    bridge.invoke.mockResolvedValueOnce({ secretBase64: secret })
    await expect(unprotectUserSecret(profileId, 'hello')).resolves.toBe(secret)
    expect(bridge.invoke).toHaveBeenLastCalledWith('unprotect_unlock_secret', expect.objectContaining({ method: 'hello' }))
    bridge.invoke.mockResolvedValueOnce(undefined)
    await removeUserSecret(profileId, 'hello')
    expect(bridge.invoke).toHaveBeenLastCalledWith('remove_unlock_secret', { profileId, vaultId: 'user-security', method: 'hello' })
    bridge.invoke.mockResolvedValueOnce(undefined)
    await openBiometricEnrollment('hello')
    expect(bridge.invoke).toHaveBeenLastCalledWith('open_biometric_enrollment', { preferred: 'hello' })
    bridge.invoke.mockResolvedValueOnce({ bindingId: 'wrong-binding', protection: 'windows-dpapi-credentials' })
    await expect(protectUserSecret(profileId, secret, 'hello')).rejects.toMatchObject({ code: 'protection_failed' })
  })

  it('uses only explicit native Hello availability and never infers it from generic legacy capabilities', async () => {
    const hello = { state: 'available', canAuthenticate: true, canEnroll: true, reason: '' }
    bridge.invoke.mockResolvedValueOnce({ platform: 'windows', methods: { hello }, biometric: { state: 'available' } })
    const supported = await getNativeSecurityCapabilities()
    expect(supported.methods.hello).toEqual(hello)
    expect(supported.methods.fingerprint.canAuthenticate).toBe(false)
    bridge.invoke.mockResolvedValueOnce({ platform: 'windows', methods: { windows: hello }, biometric: { state: 'available' } })
    expect((await getNativeSecurityCapabilities()).methods.hello.canAuthenticate).toBe(false)
  })

  it('uses fixed enrollment choices and scopes removal to a single user profile', async () => {
    bridge.invoke.mockResolvedValue(undefined)
    await openBiometricEnrollment('fingerprint')
    expect(bridge.invoke).toHaveBeenCalledWith('open_biometric_enrollment', { preferred: 'fingerprint' })
    await removeUserSecret(profileId)
    expect(bridge.invoke).toHaveBeenCalledWith('remove_unlock_secret', { profileId, vaultId: 'user-security' })
    bridge.invoke.mockClear()
    await expect(openBiometricEnrollment('arbitrary' as 'face')).rejects.toMatchObject({ code: 'invalid_method' })
    expect(bridge.invoke).not.toHaveBeenCalled()
  })

  it('never treats a generic biometric capability as independent face or fingerprint support', async () => {
    bridge.invoke.mockResolvedValue({ platform: 'android', biometric: { state: 'available' } })
    const capability = await getNativeSecurityCapabilities()
    expect(capability.methods.face).toMatchObject({ state: 'unsupported', canAuthenticate: false, canEnroll: false })
    expect(capability.methods.fingerprint.canAuthenticate).toBe(false)
  })

  it('keeps native device methods and their protected records explicitly separated', async () => {
    bridge.invoke.mockResolvedValue({ secretBase64: secret })
    await unprotectUserSecret(profileId, 'fingerprint')
    expect(bridge.invoke).toHaveBeenLastCalledWith('unprotect_unlock_secret', {
      profileId, vaultId: 'user-security', language: 'zh-CN', method: 'fingerprint',
    })
    await unprotectUserSecret(profileId, 'windows')
    expect(bridge.invoke).toHaveBeenLastCalledWith('unprotect_unlock_secret', {
      profileId, vaultId: 'user-security', language: 'zh-CN', method: 'windows',
    })
    await removeUserSecret(profileId, 'fingerprint')
    expect(bridge.invoke).toHaveBeenLastCalledWith('remove_unlock_secret', { profileId, vaultId: 'user-security', method: 'fingerprint' })
    bridge.invoke.mockClear()
    await expect(protectUserSecret(profileId, secret)).rejects.toMatchObject({ code: 'invalid_method' })
    await expect(unprotectUserSecret(profileId, 'system' as 'face')).rejects.toMatchObject({ code: 'invalid_method' })
    expect(bridge.invoke).not.toHaveBeenCalled()
  })

  it('cancels active native scanning without invoking a second authentication method', async () => {
    bridge.invoke.mockResolvedValue(undefined)
    await cancelNativeVerification()
    expect(bridge.invoke).toHaveBeenCalledWith('cancel_device_verification', undefined)
    bridge.invoke.mockClear(); bridge.isTauri.mockReturnValue(false)
    await cancelNativeVerification()
    expect(bridge.invoke).not.toHaveBeenCalled()
  })
})
