import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => bridge)
// The gate controls when the route can resolve. The actual 2FA UI has separate component tests.
vi.mock('@/views/TwoFactorView.vue', () => ({ default: { render: () => null } }))

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
  localStorage.clear()
  localStorage.setItem('PMS_AESKEY_LIST', JSON.stringify(['test-key']))
  localStorage.setItem('PMS_AESKEY_SELECTED', '0')
  bridge.isTauri.mockReturnValue(true)
})

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('cold-start verification', () => {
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
    expect(reads.mock.calls.flat().filter(key => key.startsWith('PMS_'))).toEqual([])

    bridge.invoke.mockResolvedValueOnce('verified')
    await verifyStartup()
    await navigation
    expect(router.currentRoute.value.path).toBe('/2fa')
    expect(store.aeskey).toBe('test-key')
    expect(launchState.value).toBe('ready')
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

  it('accepts an explicitly unconfigured device, requests verification once and skips a browser prompt', async () => {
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
})
