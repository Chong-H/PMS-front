import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { webcrypto } from 'node:crypto'

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => bridge)

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
  vi.stubGlobal('crypto', webcrypto)
  localStorage.clear()
  bridge.isTauri.mockReturnValue(true)
})

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('system verification for data mode changes', () => {
  it('requires a fresh pattern for every mode change and preserves cancellation', async () => {
    bridge.isTauri.mockReturnValue(false)
    const verification = await import('@/lib/appVerification')
    await verification.saveUnlockGesture('123698')
    const { verifyDataModeSwitch, SystemVerificationCancelledError } = await import('@/lib/systemVerification')
    const first = verifyDataModeSwitch()
    await verification.submitUnlockGesture('123698')
    await expect(first).resolves.toBeUndefined()
    const second = verifyDataModeSwitch()
    expect(verification.appVerificationChallenge.value?.purpose).toBe('data-mode')
    const rejected = expect(second).rejects.toBeInstanceOf(SystemVerificationCancelledError)
    verification.cancelAppVerification()
    await rejected
    expect(bridge.invoke).not.toHaveBeenCalled()
  })
  it('requires a fresh native prompt for every successful verification and passes the current language', async () => {
    const { language } = await import('@/preferences')
    const { verifyDataModeSwitch } = await import('@/lib/systemVerification')
    bridge.invoke.mockResolvedValue('verified')
    language.value = 'en'
    await verifyDataModeSwitch()
    language.value = 'zh-CN'
    await verifyDataModeSwitch()
    expect(bridge.invoke.mock.calls).toEqual([
      ['verify_data_mode', { language: 'en' }],
      ['verify_data_mode', { language: 'zh-CN' }],
    ])
  })

  it('distinguishes cancellation and permits a fresh verified retry', async () => {
    const { verifyDataModeSwitch, SystemVerificationCancelledError } = await import('@/lib/systemVerification')
    bridge.invoke.mockResolvedValueOnce('cancelled').mockResolvedValueOnce('verified')
    await expect(verifyDataModeSwitch()).rejects.toBeInstanceOf(SystemVerificationCancelledError)
    await expect(verifyDataModeSwitch()).resolves.toBeUndefined()
  })

  it.each(['unconfigured', 'unavailable', 'unexpected', undefined])('rejects a native result of %s without treating it as success', async result => {
    const { verifyDataModeSwitch, SystemVerificationCancelledError } = await import('@/lib/systemVerification')
    bridge.invoke.mockResolvedValue(result)
    const failure = await verifyDataModeSwitch().catch(error => error)
    expect(failure).toBeInstanceOf(Error)
    expect(failure).not.toBeInstanceOf(SystemVerificationCancelledError)
  })

  it('rejects bridge failures and releases the guard for retry', async () => {
    const { verifyDataModeSwitch } = await import('@/lib/systemVerification')
    bridge.invoke.mockRejectedValueOnce(new Error('native bridge stopped')).mockResolvedValueOnce('verified')
    await expect(verifyDataModeSwitch()).rejects.toThrow()
    await expect(verifyDataModeSwitch()).resolves.toBeUndefined()
  })

  it('rejects overlapping verification instead of sharing one proof with two operations', async () => {
    let complete!: (result: string) => void
    bridge.invoke.mockImplementationOnce(() => new Promise<string>(resolve => { complete = resolve }))
    const { verifyDataModeSwitch } = await import('@/lib/systemVerification')
    const first = verifyDataModeSwitch()
    await expect(verifyDataModeSwitch()).rejects.toThrow()
    expect(bridge.invoke).toHaveBeenCalledTimes(1)
    complete('verified')
    await first
  })

  it('bypasses native verification in a browser preview', async () => {
    bridge.isTauri.mockReturnValue(false)
    const { verifyDataModeSwitch } = await import('@/lib/systemVerification')
    await verifyDataModeSwitch()
    expect(bridge.invoke).not.toHaveBeenCalled()
  })

  it('still requires the native bridge when Tauri internals are present', async () => {
    bridge.isTauri.mockReturnValue(false)
    Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} })
    bridge.invoke.mockRejectedValueOnce(new Error('bridge unavailable'))
    const { verifyDataModeSwitch } = await import('@/lib/systemVerification')
    await expect(verifyDataModeSwitch()).rejects.toThrow()
    expect(bridge.invoke).toHaveBeenCalledWith('verify_data_mode', expect.any(Object))
  })
})
