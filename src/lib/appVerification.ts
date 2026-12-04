import { invoke, isTauri } from '@tauri-apps/api/core'
import { ref, shallowRef } from 'vue'
import { language, t } from '@/preferences'

export type AppVerificationPurpose = 'startup' | 'data-mode' | 'gesture-settings'
export type AppVerificationResult = 'verified' | 'unconfigured' | 'cancelled' | 'unavailable'
export const GESTURE_UNLOCK_KEY = 'PMS_GESTURE_UNLOCK_V1'
export const GESTURE_ATTEMPTS_KEY = 'PMS_GESTURE_ATTEMPTS_V1'
const ITERATIONS = 310_000
interface GestureConfig { version: 1; iterations: number; salt: string; hash: string }
interface Attempts { version: 1; salt: string; failures: number; retryAt: number }
export interface AppVerificationChallenge {
  id: number
  purpose: AppVerificationPurpose
  busy: boolean
  error: string
  retryAt: number
  systemAvailable: boolean
}
interface Pending {
  id: number
  purpose: AppVerificationPurpose
  snapshot: string | null
  config: GestureConfig | null
  systemBusy: boolean
  resolve: (result: AppVerificationResult) => void
}
export const hasGestureUnlock = ref(false)
export const gestureConfigError = ref(false)
export const appVerificationChallenge = shallowRef<AppVerificationChallenge | null>(null)
let pending: Pending | null = null
let sequence = 0
let cancellationGeneration = 0
let changingGesture = false

function nativeEnvironment() {
  return isTauri() || '__TAURI_INTERNALS__' in window ||
    location.protocol === 'tauri:' || location.hostname === 'tauri.localhost'
}
function message(zh: string, en: string) { return t(zh, en) }
function unavailable() { return new Error(message('安全验证暂不可用，请重试或使用系统验证。', 'Security verification is unavailable. Try again or use system verification.')) }
function configChanged() { return new Error(message('手势设置已在其他窗口更改，请重新验证。', 'Pattern settings changed in another window. Verify again.')) }
function assertPattern(pattern: string) {
  if (!/^[1-9]{6,9}$/.test(pattern) || new Set(pattern).size !== pattern.length) {
    throw new Error(message('手势需连接 6 至 9 个不同的点。', 'Connect 6 to 9 different points.'))
  }
}
function encode(bytes: Uint8Array) { return btoa(String.fromCharCode(...bytes)) }
function decode(value: string, length: number) {
  const bytes = Uint8Array.from(atob(value), value => value.charCodeAt(0))
  if (bytes.length !== length || encode(bytes) !== value) throw unavailable()
  return bytes
}
function parseConfig(raw: string | null): GestureConfig | null {
  if (raw === null) return null
  const value: unknown = JSON.parse(raw)
  if (!value || typeof value !== 'object') throw unavailable()
  const config = value as GestureConfig
  if (config.version !== 1 || config.iterations !== ITERATIONS || typeof config.salt !== 'string' || typeof config.hash !== 'string') throw unavailable()
  decode(config.salt, 24)
  decode(config.hash, 32)
  return config
}
export function refreshGestureUnlock(): void {
  try {
    const raw = localStorage.getItem(GESTURE_UNLOCK_KEY)
    hasGestureUnlock.value = raw !== null
    parseConfig(raw)
    gestureConfigError.value = false
  } catch {
    // A damaged or unreadable configuration must never become an unconfigured device.
    hasGestureUnlock.value = true
    gestureConfigError.value = true
  }
}
function readAttempts(config: GestureConfig): Attempts {
  const raw = localStorage.getItem(GESTURE_ATTEMPTS_KEY)
  if (raw === null) return { version: 1, salt: config.salt, failures: 0, retryAt: 0 }
  const value = JSON.parse(raw) as Attempts
  if (!value || value.version !== 1 || typeof value.salt !== 'string' ||
    !Number.isSafeInteger(value.failures) || value.failures < 0 ||
    !Number.isSafeInteger(value.retryAt) || value.retryAt < 0) throw unavailable()
  return value.salt === config.salt ? value : { version: 1, salt: config.salt, failures: 0, retryAt: 0 }
}
async function derive(pattern: string, salt: Uint8Array) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(pattern), 'PBKDF2', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS }, material, 256))
}
function updateChallenge(update: Partial<AppVerificationChallenge>) {
  if (appVerificationChallenge.value) appVerificationChallenge.value = { ...appVerificationChallenge.value, ...update }
}
function current(request: Pending) { return pending === request }
function assertSnapshot(request: Pending) {
  if (localStorage.getItem(GESTURE_UNLOCK_KEY) !== request.snapshot) throw configChanged()
}
function finish(request: Pending, result: AppVerificationResult) {
  if (!current(request)) return
  pending = null
  appVerificationChallenge.value = null
  request.resolve(result)
}
async function systemResult(purpose: AppVerificationPurpose, request: Pending): Promise<AppVerificationResult> {
  if (!nativeEnvironment()) return purpose === 'data-mode' ? 'verified' : 'unconfigured'
  request.systemBusy = true
  try {
    const result = await invoke<unknown>(purpose === 'data-mode' ? 'verify_data_mode' : 'verify_startup', { language: language.value })
    return result === 'verified' || result === 'unconfigured' || result === 'cancelled' ? result : 'unavailable'
  } catch { return 'unavailable' }
  finally { request.systemBusy = false }
}
function requestVerification(purpose: AppVerificationPurpose): Promise<AppVerificationResult> {
  if (pending) return Promise.reject(new Error(message('请先完成当前安全验证。', 'Complete the current security verification first.')))
  refreshGestureUnlock()
  let snapshot: string | null
  try { snapshot = localStorage.getItem(GESTURE_UNLOCK_KEY) } catch { return Promise.resolve('unavailable') }
  let config: GestureConfig | null = null
  try { config = parseConfig(snapshot) } catch { /* A system-authenticated reset remains available. */ }
  return new Promise(resolve => {
    const request: Pending = { id: ++sequence, purpose, snapshot, config, resolve, systemBusy: false }
    pending = request
    if (snapshot !== null) {
      let retryAt = 0
      let error = config ? '' : message('手势设置已损坏，请使用系统验证后重新设置手势。', 'Pattern settings are damaged. Use system verification and set up your pattern again.')
      if (config) {
        try { retryAt = readAttempts(config).retryAt }
        catch { error = message('无法读取手势尝试记录，请使用系统验证。', 'Pattern attempt records cannot be read. Use system verification.') }
      }
      appVerificationChallenge.value = { id: request.id, purpose, busy: false, error, retryAt, systemAvailable: nativeEnvironment() }
      return
    }
    void systemResult(purpose, request).then(result => {
      if (!current(request)) return
      try { assertSnapshot(request); finish(request, result) }
      catch { finish(request, 'unavailable') }
    })
  })
}
export function requestAppVerification(purpose: AppVerificationPurpose): Promise<AppVerificationResult> {
  if (changingGesture) return Promise.reject(new Error(message('正在保存手势设置，请稍候。', 'Pattern settings are being saved. Please wait.')))
  return requestVerification(purpose)
}
export async function submitUnlockGesture(pattern: string): Promise<void> {
  const request = pending
  if (!request || !appVerificationChallenge.value || appVerificationChallenge.value.busy) return
  updateChallenge({ busy: true, error: '' })
  try {
    assertSnapshot(request)
    if (!request.config) throw unavailable()
    const attempts = readAttempts(request.config)
    if (attempts.retryAt > Date.now()) {
      updateChallenge({ retryAt: attempts.retryAt })
      throw new Error(message('尝试次数过多，请稍后重试。', 'Too many attempts. Try again later.'))
    }
    assertPattern(pattern)
    const computed = await derive(pattern, decode(request.config.salt, 24))
    if (!current(request)) return
    assertSnapshot(request)
    const expected = decode(request.config.hash, 32)
    const latest = readAttempts(request.config)
    if (latest.retryAt > Date.now()) {
      updateChallenge({ retryAt: latest.retryAt })
      throw new Error(message('尝试次数过多，请稍后重试。', 'Too many attempts. Try again later.'))
    }
    let difference = 0
    for (let index = 0; index < expected.length; index++) difference |= computed[index]! ^ expected[index]!
    if (difference !== 0) {
      // Re-read after the asynchronous derivation so concurrent windows cannot overwrite newer failures.
      const failures = latest.failures + 1
      const retryAt = failures < 5 ? 0 : Date.now() + Math.min(900_000, 30_000 * 2 ** Math.min(failures - 5, 5))
      localStorage.setItem(GESTURE_ATTEMPTS_KEY, JSON.stringify({ version: 1, salt: request.config.salt, failures, retryAt }))
      updateChallenge({ retryAt })
      throw new Error(message(retryAt ? '手势不正确，尝试次数过多，请稍后重试。' : '手势不正确，请重新绘制。', retryAt ? 'Incorrect pattern. Too many attempts; try again later.' : 'Incorrect pattern. Draw again.'))
    }
    localStorage.removeItem(GESTURE_ATTEMPTS_KEY)
    finish(request, 'verified')
  } catch (error) {
    if (current(request)) updateChallenge({ error: error instanceof Error ? error.message : unavailable().message })
  } finally {
    if (current(request)) updateChallenge({ busy: false })
  }
}
export async function useSystemVerification(): Promise<void> {
  const request = pending
  if (!request || !appVerificationChallenge.value?.systemAvailable || appVerificationChallenge.value.busy) return
  updateChallenge({ busy: true, error: '' })
  try {
    assertSnapshot(request)
    const result = await systemResult(request.purpose, request)
    if (!current(request)) return
    assertSnapshot(request)
    if (result === 'verified') finish(request, 'verified')
    else updateChallenge({ error: result === 'cancelled'
      ? message('系统验证已取消，可重新绘制手势或重试系统验证。', 'System verification was cancelled. Draw your pattern or retry system verification.')
      : message('系统验证未通过，请检查系统设置或使用手势。', 'System verification did not succeed. Check system settings or use your pattern.') })
  } catch (error) {
    if (current(request)) updateChallenge({ error: error instanceof Error ? error.message : unavailable().message })
  } finally {
    if (current(request)) updateChallenge({ busy: false })
  }
}
export function cancelAppVerification(): void {
  cancellationGeneration++
  const request = pending
  const cancelSystemPrompt = request?.systemBusy
  if (request) finish(request, 'cancelled')
  if (cancelSystemPrompt) void invoke('cancel_device_verification').catch(() => {})
}
async function changeGesture(pattern: string | null) {
  if (changingGesture || pending) throw new Error(message('请先完成当前安全验证。', 'Complete the current security verification first.'))
  if (pattern !== null) assertPattern(pattern)
  const snapshot = localStorage.getItem(GESTURE_UNLOCK_KEY)
  if (pattern === null && snapshot === null) { refreshGestureUnlock(); return }
  const generation = cancellationGeneration
  changingGesture = true
  try {
    const result = await requestVerification('gesture-settings')
    if (result !== 'verified' && !(snapshot === null && result === 'unconfigured')) {
      throw new Error(result === 'cancelled' ? message('安全验证已取消。', 'Security verification was cancelled.') : unavailable().message)
    }
    if (generation !== cancellationGeneration) throw new Error(message('安全验证已取消。', 'Security verification was cancelled.'))
    if (localStorage.getItem(GESTURE_UNLOCK_KEY) !== snapshot) throw configChanged()
    if (pattern === null) localStorage.removeItem(GESTURE_UNLOCK_KEY)
    else {
      const salt = crypto.getRandomValues(new Uint8Array(24))
      const hash = await derive(pattern, salt)
      if (generation !== cancellationGeneration) throw new Error(message('安全验证已取消。', 'Security verification was cancelled.'))
      if (localStorage.getItem(GESTURE_UNLOCK_KEY) !== snapshot) throw configChanged()
      localStorage.setItem(GESTURE_UNLOCK_KEY, JSON.stringify({ version: 1, iterations: ITERATIONS, salt: encode(salt), hash: encode(hash) }))
    }
    // A fresh salt naturally invalidates older attempts even if this optional cleanup fails.
    try { localStorage.removeItem(GESTURE_ATTEMPTS_KEY) } catch { /* Does not alter the saved credential. */ }
    refreshGestureUnlock()
  } finally { changingGesture = false }
}
export function saveUnlockGesture(pattern: string): Promise<void> { return changeGesture(pattern) }
export function removeUnlockGesture(): Promise<void> { return changeGesture(null) }

refreshGestureUnlock()
