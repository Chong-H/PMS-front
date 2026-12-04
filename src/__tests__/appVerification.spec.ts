import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => bridge)
type Verification = typeof import('@/lib/appVerification')
let security: Verification
const pattern = '123698'
beforeEach(async () => {
  vi.resetModules()
  vi.resetAllMocks()
  localStorage.clear()
  vi.stubGlobal('crypto', webcrypto)
  bridge.isTauri.mockReturnValue(false)
  bridge.invoke.mockResolvedValue('verified')
  const { setLanguage } = await import('@/preferences')
  setLanguage('en')
  security = await import('@/lib/appVerification')
})
afterEach(() => {
  security.cancelAppVerification()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__')
})
async function enroll() { await security.saveUnlockGesture(pattern) }
async function verify(purpose: 'startup' | 'data-mode' | 'gesture-settings' = 'startup', value = pattern) {
  const result = security.requestAppVerification(purpose)
  await security.submitUnlockGesture(value)
  return result
}

describe('cross-platform application pattern verification', () => {
  it('stores only a salted derived verifier and independently verifies startup and mode changes', async () => {
    await enroll()
    const raw = localStorage.getItem(security.GESTURE_UNLOCK_KEY)!
    expect(raw).not.toContain(pattern)
    expect(JSON.parse(raw)).toMatchObject({ version: 1, iterations: 310_000 })
    expect(security.hasGestureUnlock.value).toBe(true)
    expect(await verify()).toBe('verified')
    expect(await verify('data-mode')).toBe('verified')
    expect(bridge.invoke).not.toHaveBeenCalled()
  })
  it.each(['12345', '1234561', '1234560', '1234567891'])('rejects invalid enrollment %s', async value => {
    await expect(security.saveUnlockGesture(value)).rejects.toThrow('6 to 9 different points')
    expect(localStorage.getItem(security.GESTURE_UNLOCK_KEY)).toBeNull()
  })
  it('requires fresh existing verification before replacement and removal', async () => {
    await enroll()
    const original = localStorage.getItem(security.GESTURE_UNLOCK_KEY)
    const change = security.saveUnlockGesture('147896')
    expect(security.appVerificationChallenge.value?.purpose).toBe('gesture-settings')
    expect(localStorage.getItem(security.GESTURE_UNLOCK_KEY)).toBe(original)
    await security.submitUnlockGesture(pattern)
    await change
    expect(await verify('startup', '147896')).toBe('verified')
    const remove = security.removeUnlockGesture()
    await security.submitUnlockGesture('147896')
    await remove
    expect(security.hasGestureUnlock.value).toBe(false)
    expect(localStorage.getItem(security.GESTURE_UNLOCK_KEY)).toBeNull()
  })
  it('persists failed attempts and cooldown across module reloads and clears them only after success', async () => {
    await enroll()
    const result = security.requestAppVerification('startup')
    for (let attempt = 0; attempt < 5; attempt++) await security.submitUnlockGesture('147896')
    expect(security.appVerificationChallenge.value?.retryAt).toBeGreaterThan(Date.now())
    await security.submitUnlockGesture(pattern)
    expect(security.appVerificationChallenge.value?.error).toContain('Too many attempts')
    security.cancelAppVerification()
    expect(await result).toBe('cancelled')
    vi.resetModules()
    security = await import('@/lib/appVerification')
    const reloaded = security.requestAppVerification('data-mode')
    expect(security.appVerificationChallenge.value?.retryAt).toBeGreaterThan(Date.now())
    const cooldown = security.appVerificationChallenge.value!.retryAt
    vi.spyOn(Date, 'now').mockReturnValue(cooldown + 1)
    await security.submitUnlockGesture(pattern)
    expect(await reloaded).toBe('verified')
    expect(localStorage.getItem(security.GESTURE_ATTEMPTS_KEY)).toBeNull()
  })
  it('cancels a challenge and never shares a verification with overlapping requests', async () => {
    await enroll()
    const result = security.requestAppVerification('startup')
    await expect(security.requestAppVerification('data-mode')).rejects.toThrow('current security verification')
    security.cancelAppVerification()
    expect(await result).toBe('cancelled')
    await security.submitUnlockGesture(pattern)
    expect(security.appVerificationChallenge.value).toBeNull()
  })
  it('does not accept a credential whose configuration changed while its hash was being derived', async () => {
    await enroll()
    const result = security.requestAppVerification('startup')
    const hashing = security.submitUnlockGesture(pattern)
    localStorage.setItem(security.GESTURE_UNLOCK_KEY, 'damaged')
    await hashing
    expect(security.appVerificationChallenge.value?.error).toContain('changed in another window')
    security.cancelAppVerification()
    expect(await result).toBe('cancelled')
  })
  it('does not commit a setting after cancellation during hashing', async () => {
    // Import/derive happens after the initial browser authorization microtask.
    const saving = security.saveUnlockGesture(pattern)
    await Promise.resolve()
    security.cancelAppVerification()
    await expect(saving).rejects.toThrow('cancelled')
    expect(localStorage.getItem(security.GESTURE_UNLOCK_KEY)).toBeNull()
  })
  it('retains the enrolled verifier when storage fails', async () => {
    await enroll()
    const original = localStorage.getItem(security.GESTURE_UNLOCK_KEY)
    const setItem = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key === security.GESTURE_UNLOCK_KEY) throw new Error('Disk full')
      return setItem.call(this, key, value)
    })
    const change = security.saveUnlockGesture('147896')
    await security.submitUnlockGesture(pattern)
    await expect(change).rejects.toThrow('Disk full')
    expect(localStorage.getItem(security.GESTURE_UNLOCK_KEY)).toBe(original)
  })
  it('fails closed for damaged settings and does not let an unconfigured system bypass them', async () => {
    bridge.isTauri.mockReturnValue(true)
    localStorage.setItem(security.GESTURE_UNLOCK_KEY, '{broken')
    security.refreshGestureUnlock()
    expect(security.gestureConfigError.value).toBe(true)
    expect(security.hasGestureUnlock.value).toBe(true)
    const result = security.requestAppVerification('startup')
    bridge.invoke.mockResolvedValueOnce('unconfigured')
    await security.useSystemVerification()
    expect(security.appVerificationChallenge.value).not.toBeNull()
    expect(security.appVerificationChallenge.value?.error).toContain('did not succeed')
    bridge.invoke.mockResolvedValueOnce('verified')
    await security.useSystemVerification()
    expect(await result).toBe('verified')
  })
  it('does not let an unconfigured system bypass a valid enrolled pattern either', async () => {
    await enroll()
    bridge.isTauri.mockReturnValue(true)
    const result = security.requestAppVerification('data-mode')
    bridge.invoke.mockResolvedValueOnce('unconfigured')
    await security.useSystemVerification()
    expect(security.appVerificationChallenge.value).not.toBeNull()
    bridge.invoke.mockResolvedValueOnce('verified')
    await security.useSystemVerification()
    expect(await result).toBe('verified')
    expect(bridge.invoke).toHaveBeenLastCalledWith('verify_data_mode', { language: 'en' })
  })
  it('preserves native startup and data-mode behavior when no pattern exists', async () => {
    bridge.isTauri.mockReturnValue(true)
    bridge.invoke.mockResolvedValueOnce('unconfigured').mockResolvedValueOnce('cancelled')
    expect(await security.requestAppVerification('startup')).toBe('unconfigured')
    expect(await security.requestAppVerification('data-mode')).toBe('cancelled')
    expect(bridge.invoke.mock.calls).toEqual([
      ['verify_startup', { language: 'en' }], ['verify_data_mode', { language: 'en' }],
    ])
  })
  it('checks the configuration again after native verification and ignores cancelled native results', async () => {
    bridge.isTauri.mockReturnValue(true)
    let resolve!: (result: string) => void
    bridge.invoke.mockImplementationOnce(() => new Promise(done => { resolve = done }))
    const result = security.requestAppVerification('startup')
    localStorage.setItem(security.GESTURE_UNLOCK_KEY, 'new configuration')
    resolve('verified')
    expect(await result).toBe('unavailable')
    localStorage.removeItem(security.GESTURE_UNLOCK_KEY)
    bridge.invoke.mockImplementationOnce(() => new Promise(done => { resolve = done }))
    const cancelled = security.requestAppVerification('startup')
    security.cancelAppVerification()
    resolve('verified')
    expect(await cancelled).toBe('cancelled')
  })
})
