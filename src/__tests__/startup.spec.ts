import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { webcrypto } from 'node:crypto'

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => bridge)
vi.mock('@/views/TwoFactorView.vue', () => ({ default: { render: () => null } }))

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
  vi.stubGlobal('crypto', webcrypto)
  localStorage.clear()
  localStorage.setItem('PMS_AESKEY_LIST', JSON.stringify(['test-key']))
  localStorage.setItem('PMS_AESKEY_SELECTED', '0')
  bridge.isTauri.mockReturnValue(true)
  bridge.invoke.mockResolvedValue(undefined)
})

afterEach(async () => {
  const security = await import('@/security')
  security.cancelUserVerification()
  const verification = await import('@/lib/appVerification')
  verification.cancelAppVerification()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('startup identity verification', () => {
  it('keeps account keys unread until an enrolled gesture succeeds and allows retry after cancellation', async () => {
    bridge.isTauri.mockReturnValue(false)
    const verification = await import('@/lib/appVerification')
    await verification.saveUnlockGesture('123698')
    bridge.isTauri.mockReturnValue(true)
    const startup = await import('@/startup')
    const { store } = await import('@/stores/storeAuth')
    const first = startup.verifyStartup()
    expect(startup.launchState.value).toBe('verifying')
    expect(store.aeskey).toBeNull()
    await verification.submitUnlockGesture('147896')
    expect(verification.appVerificationChallenge.value?.error).toBeTruthy()
    expect(store.aeskey).toBeNull()
    verification.cancelAppVerification()
    await first
    expect(startup.launchState.value).toBe('cancelled')
    const retry = startup.verifyStartup()
    await verification.submitUnlockGesture('123698')
    await retry
    expect(startup.launchState.value).toBe('ready')
    expect(store.aeskey).toBe('test-key')
    expect(bridge.invoke).not.toHaveBeenCalled()
  })
  it('holds a direct 2FA link and credential reads through cancellation, then allows a verified retry', async () => {
    const reads = vi.spyOn(Storage.prototype, 'getItem')
    const { default: router } = await import('@/router')
    const { launchState, verifyStartup } = await import('@/startup')
    const { store } = await import('@/stores/storeAuth')
    const navigation = router.push('/2fa')
    bridge.invoke.mockResolvedValueOnce('cancelled')
    await verifyStartup()
    expect(launchState.value).toBe('cancelled')
    expect(store.aeskey).toBeNull()
    expect(router.currentRoute.value.name).toBeUndefined()
    expect(reads.mock.calls.flat().filter(key => key.startsWith('PMS_') && !key.startsWith('PMS_GESTURE_'))).toEqual([])

    bridge.invoke.mockResolvedValueOnce('verified')
    await verifyStartup()
    await navigation
    expect(router.currentRoute.value.path).toBe('/2fa')
    expect(store.aeskey).toBe('test-key')
    expect(launchState.value).toBe('ready')
    expect(bridge.invoke.mock.calls.map(call => call[0])).toEqual(['verify_startup', 'verify_startup'])
  })

  it('stays locked on an unavailable bridge or unexpected result and exits without navigating', async () => {
    const { launchState, verifyStartup, exitLockedApp } = await import('@/startup')
    const { installAndroidBackHandler } = await import('@/androidBack')
    const { default: router } = await import('@/router')
    installAndroidBackHandler(router)
    bridge.invoke.mockRejectedValueOnce(new Error('bridge unavailable'))
    await verifyStartup()
    expect(launchState.value).toBe('unavailable')
    expect(window.pmsHandleAndroidBack?.()).toBe(false)
    bridge.invoke.mockResolvedValueOnce('unexpected')
    await verifyStartup()
    expect(launchState.value).toBe('unavailable')
    await exitLockedApp()
    expect(bridge.invoke).toHaveBeenLastCalledWith('exit_locked_app')
  })

  it('preserves the original unconfigured-device behavior, deduplicates prompts and skips a browser prompt', async () => {
    const native = await import('@/startup')
    bridge.invoke.mockResolvedValueOnce('unconfigured')
    await Promise.all([native.verifyStartup(), native.verifyStartup()])
    expect(native.launchState.value).toBe('ready')
    expect(bridge.invoke).toHaveBeenCalledTimes(1)
    vi.resetModules()
    bridge.isTauri.mockReturnValue(false)
    const browser = await import('@/startup')
    await browser.verifyStartup()
    expect(browser.launchState.value).toBe('ready')
    expect(bridge.invoke).toHaveBeenCalledTimes(1)
  })

  it('retains an old local-vault profile without using its password or pattern as the startup gate', async () => {
    const encode = (length: number) => btoa(String.fromCharCode(...new Uint8Array(length)))
    const raw = JSON.stringify({
      version: 1, id: '01234567-89ab-4cde-8fab-0123456789ab', secretHash: encode(32),
      credentials: { password: { salt: encode(16), iv: encode(12), ciphertext: encode(48) } },
      startupMethods: ['password'], localMethods: ['password'],
    })
    localStorage.setItem('PMS_USER_SECURITY_V1', raw)
    const startup = await import('@/startup')
    const security = await import('@/security')
    bridge.invoke.mockResolvedValueOnce('verified')
    await startup.verifyStartup()
    expect(startup.launchState.value).toBe('ready')
    expect(security.securityChallenge.value).toBeNull()
    expect(security.securityProfile.value?.localMethods).toEqual(['password'])
    expect(localStorage.getItem(security.USER_SECURITY_KEY)).toBe(raw)
  })

  it('preserves damaged legacy credentials and refuses to replace their local-vault key', async () => {
    localStorage.setItem('PMS_USER_SECURITY_V1', '{damaged')
    localStorage.setItem('PMS_LOCAL_VAULT_V1', '{legacy-vault-data')
    const startup = await import('@/startup')
    const security = await import('@/security')
    bridge.invoke.mockResolvedValueOnce('verified')
    await startup.verifyStartup()
    expect(startup.launchState.value).toBe('ready')
    expect(security.securityProfileError.value).not.toBe('')
    const { openLocalWorkspace } = await import('@/localSecurity')
    await expect(openLocalWorkspace()).rejects.toThrow(security.securityProfileError.value)
    expect(localStorage.getItem(security.USER_SECURITY_KEY)).toBe('{damaged')
    expect(localStorage.getItem('PMS_DEVICE_VAULT_PRESENT')).toBeNull()
  })

  it('ignores a late successful prompt after the locked app has been exited', async () => {
    let finish!: (result: string) => void
    bridge.invoke.mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve }))
    const startup = await import('@/startup')
    const { store } = await import('@/stores/storeAuth')
    const verifying = startup.verifyStartup()
    await startup.exitLockedApp()
    finish('verified')
    await verifying
    expect(startup.launchState.value).not.toBe('ready')
    expect(store.aeskey).toBeNull()
  })
})
