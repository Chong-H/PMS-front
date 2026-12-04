import { shallowRef } from 'vue'
import { t } from '@/preferences'
import { cancelNativeVerification, getNativeSecurityCapabilities, protectUserSecret, unprotectUserSecret } from '@/lib/nativeSecurity'
import { loadDeviceVaultSecret, removeDeviceVaultSecret, withDeviceVaultLock } from '@/lib/deviceVault'

export type NativeVerificationMethod = 'face' | 'fingerprint' | 'windows' | 'hello' | 'passkey'
export type VerificationMethod = 'password' | 'gesture' | NativeVerificationMethod | 'system'
export type VerificationPurpose = 'startup' | 'local' | 'settings'
interface WrappedSecret { salt: string; iv: string; ciphertext: string }
export interface UserProfile {
  version: 1
  id: string
  /** Kept only when reading an earlier release; authentication never needs a name. */
  displayName?: string
  secretHash: string
  credentials: {
    password?: WrappedSecret
    gesture?: WrappedSecret
    face?: { bindingId: string; protection: string }
    fingerprint?: { bindingId: string; protection: string }
    windows?: { bindingId: string; protection: string }
    hello?: { bindingId: string; protection: string }
    passkey?: { bindingId: string; protection: string }
    /** Existing mixed-device bindings remain readable, but cannot be newly enrolled. */
    system?: { bindingId: string; protection: string }
  }
  startupMethods: VerificationMethod[]
  localMethods: VerificationMethod[]
}
export interface SecurityAuthorization { readonly id: number }
interface AuthorizationData { purpose: VerificationPurpose; secret: string; snapshot: string; expires: number }
interface Challenge {
  id: number
  purpose: VerificationPurpose
  methods: VerificationMethod[]
  busy: boolean
  error: string
}

export const USER_SECURITY_KEY = 'PMS_USER_SECURITY_V1'
const ATTEMPTS_KEY = 'PMS_USER_SECURITY_ATTEMPTS'
const FORMAT = 'PassEPEE.user-security.v1'
const ITERATIONS = 600_000
const methods: VerificationMethod[] = ['password', 'gesture', 'face', 'fingerprint', 'windows', 'hello', 'passkey', 'system']
const nativeMethods: NativeVerificationMethod[] = ['face', 'fingerprint', 'windows', 'hello', 'passkey']
export const securityProfile = shallowRef<UserProfile | null>(null)
export const securityChallenge = shallowRef<Challenge | null>(null)
export const securityProfileError = shallowRef('')
let snapshot: string | null = null
let sequence = 0
interface PendingVerification {
  id: number
  purpose: VerificationPurpose
  methods: VerificationMethod[]
  profile: UserProfile
  snapshot: string
  busy: boolean
  nativeActive: boolean
  resolve: (auth: SecurityAuthorization) => void
  reject: (error: Error) => void
}
let pending: PendingVerification | null = null
let setupGeneration = 0
let setupOperation: { generation: number; nativeActive: boolean } | null = null
let activeNativeMutations = 0
const authorizations = new WeakMap<SecurityAuthorization, AuthorizationData>()

export class VerificationCancelledError extends Error {
  constructor() { super(t('验证已取消', 'Verification cancelled.')) }
}

function secureCrypto() {
  if (!globalThis.crypto?.subtle) throw new Error(t('当前环境不支持安全加密，请使用应用或 HTTPS／localhost', 'Secure encryption requires the app, HTTPS, or localhost.'))
  return globalThis.crypto
}
function base64(bytes: Uint8Array) { return btoa(String.fromCharCode(...bytes)) }
function decode(value: unknown, length?: number): Uint8Array {
  if (typeof value !== 'string' || value.length > 2048 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) throw new Error('Invalid credential encoding')
  const bytes = Uint8Array.from(atob(value), char => char.charCodeAt(0))
  if (base64(bytes) !== value || (length !== undefined && bytes.length !== length)) throw new Error('Invalid credential encoding')
  return bytes
}
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function validateMethods(value: unknown, credentials: UserProfile['credentials']): VerificationMethod[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > methods.length
    || new Set(value).size !== value.length || value.some(method => !methods.includes(method) || !credentials[method as VerificationMethod])) {
    throw new Error(t('每个验证场景至少选择一种已录入的方式', 'Select at least one enrolled method for each verification context.'))
  }
  return [...value]
}
function parseProfile(raw: string): UserProfile {
  if (raw.length > 32_768) throw new Error('Invalid user profile')
  const value: unknown = JSON.parse(raw)
  if (!object(value) || value.version !== 1 || typeof value.id !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value.id)
    || (value.displayName !== undefined && (typeof value.displayName !== 'string' || value.displayName.length > 80))
    || !object(value.credentials)) throw new Error('Invalid security settings')
  decode(value.secretHash, 32)
  const credentials: UserProfile['credentials'] = {}
  for (const method of ['password', 'gesture'] as const) {
    const entry = value.credentials[method]
    if (entry === undefined) continue
    if (!object(entry)) throw new Error('Invalid user credential')
    decode(entry.salt, 16); decode(entry.iv, 12); decode(entry.ciphertext, 48)
    credentials[method] = { salt: entry.salt as string, iv: entry.iv as string, ciphertext: entry.ciphertext as string }
  }
  for (const method of [...nativeMethods, 'system'] as const) {
    const entry = value.credentials[method]
    if (entry === undefined) continue
    if (!object(entry) || typeof entry.bindingId !== 'string' || !entry.bindingId || entry.bindingId.length > 200
      || typeof entry.protection !== 'string' || !entry.protection || entry.protection.length > 100) throw new Error('Invalid device credential')
    credentials[method] = { bindingId: entry.bindingId, protection: entry.protection }
  }
  if (!methods.some(method => credentials[method])) throw new Error('Security settings contain no recoverable credential')
  return { version: 1, id: value.id, ...(typeof value.displayName === 'string' ? { displayName: value.displayName } : {}), secretHash: value.secretHash as string, credentials,
    startupMethods: validateMethods(value.startupMethods, credentials), localMethods: validateMethods(value.localMethods, credentials) }
}

/** Reads only the user's encrypted credential wrappers, never remote keys or account data. */
export function loadUserSecurity(): UserProfile | null {
  cancelUserVerification()
  securityProfileError.value = ''
  const raw = localStorage.getItem(USER_SECURITY_KEY)
  try {
    const profile = raw === null ? null : parseProfile(raw)
    snapshot = raw
    securityProfile.value = profile
    return profile
  } catch {
    snapshot = raw
    securityProfile.value = null
    securityProfileError.value = t('安全设置已损坏，请从备份恢复，不能覆盖现有密钥。', 'Security settings are damaged. Restore a backup; existing keys cannot be overwritten.')
    throw new Error(securityProfileError.value)
  }
}

function assertCurrent(expected = snapshot) {
  if (expected === null || localStorage.getItem(USER_SECURITY_KEY) !== expected || snapshot !== expected) {
    throw new Error(t('用户安全设置已更改，请重新验证', 'User security settings changed. Verify again.'))
  }
}
async function digestSecret(secret: string) {
  return base64(new Uint8Array(await secureCrypto().subtle.digest('SHA-256', decode(secret, 32))))
}
async function wrappingKey(credential: string, salt: string) {
  const bytes = new TextEncoder().encode(credential)
  try {
    const material = await secureCrypto().subtle.importKey('raw', bytes, 'PBKDF2', false, ['deriveKey'])
    return await secureCrypto().subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', iterations: ITERATIONS, salt: decode(salt, 16) }, material,
      { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  } finally { bytes.fill(0) }
}
function aad(id: string, method: VerificationMethod) { return new TextEncoder().encode(`${FORMAT}|${id}|${method}`) }
async function wrapSecret(secret: string, credential: string, id: string, method: VerificationMethod): Promise<WrappedSecret> {
  const api = secureCrypto()
  const salt = base64(api.getRandomValues(new Uint8Array(16)))
  const iv = api.getRandomValues(new Uint8Array(12))
  const key = await wrappingKey(credential, salt)
  const bytes = decode(secret, 32)
  try {
    const ciphertext = await api.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(id, method), tagLength: 128 }, key, bytes)
    return { salt, iv: base64(iv), ciphertext: base64(new Uint8Array(ciphertext)) }
  } finally { bytes.fill(0) }
}
async function unwrapSecret(entry: WrappedSecret, credential: string, id: string, method: VerificationMethod) {
  const key = await wrappingKey(credential, entry.salt)
  const bytes = new Uint8Array(await secureCrypto().subtle.decrypt({ name: 'AES-GCM', iv: decode(entry.iv, 12), additionalData: aad(id, method), tagLength: 128 }, key, decode(entry.ciphertext, 48)))
  try { return base64(bytes) } finally { bytes.fill(0) }
}
function validatePassword(password: string) {
  if ([...password].length < 4) throw new Error(t('口令至少需要 4 个字符', 'Use at least 4 characters for the passphrase.'))
}
function validateGesture(gesture: string) {
  if (!/^[1-9]{6,9}$/.test(gesture) || new Set(gesture).size !== gesture.length) throw new Error(t('手势至少连接 6 个不同的点', 'Connect at least 6 different dots.'))
  const points = [...gesture].map(value => Number(value) - 1)
  const selected = new Set<number>()
  let previous: number | undefined
  for (const point of points) {
    if (previous !== undefined) {
      const ax = previous % 3, ay = Math.floor(previous / 3), bx = point % 3, by = Math.floor(point / 3)
      if ((ax + bx) % 2 === 0 && (ay + by) % 2 === 0) {
        const middle = (ay + by) / 2 * 3 + (ax + bx) / 2
        if (middle !== point && middle !== previous && !selected.has(middle)) throw new Error(t('手势不能跳过未连接的中间点', 'Include unselected dots between connected dots.'))
      }
    }
    selected.add(point); previous = point
  }
}
function saveProfile(profile: UserProfile, expected: string | null) {
  if (localStorage.getItem(USER_SECURITY_KEY) !== expected) throw new Error(t('用户设置已在其他窗口更改，请重试', 'User settings changed in another window. Try again.'))
  const raw = JSON.stringify(profile)
  const validated = parseProfile(raw)
  localStorage.setItem(USER_SECURITY_KEY, raw)
  snapshot = raw
  securityProfile.value = validated
}

async function bindNativeSecret(id: string, secret: string, method: NativeVerificationMethod, assertActive?: () => void) {
  const capabilities = await getNativeSecurityCapabilities()
  const capability = capabilities.methods?.[method]
  if (!capability || capability.state !== 'available' || !capability.canAuthenticate) {
    throw new Error(t('此设备尚不能单独使用所选验证方式，请检查硬件和系统录入状态', 'This device cannot authenticate with the selected method. Check its hardware and system enrollment.'))
  }
  assertActive?.()
  return protectUserSecret(id, secret, method)
}

function deviceVaultCleanupError() {
  return new Error(t('验证方式已保存，但免验证密钥清理失败。本地数据已保留；请使用已录入方式验证后重试。', 'The verification method was saved, but the anonymous key could not be removed. Local data is preserved. Verify with an enrolled method to retry.'))
}

async function createSecurity(input: { method: Exclude<VerificationMethod, 'system'>; credential?: string }, legacyDisplayName?: string) {
  if (localStorage.getItem(USER_SECURITY_KEY) !== null) throw new Error(t('安全验证已设置，请先通过已有方式验证', 'Security settings already exist. Verify with an enrolled method first.'))
  if (setupOperation) throw new Error(t('请先完成当前录入', 'Complete the current enrollment first.'))
  if (input.method === 'password') validatePassword(input.credential ?? '')
  else if (input.method === 'gesture') validateGesture(input.credential ?? '')
  else if (!nativeMethods.includes(input.method)) throw new Error('Invalid enrollment method')
  const operation = { generation: ++setupGeneration, nativeActive: false }
  setupOperation = operation
  try {
    return await withDeviceVaultLock(async () => {
      if (localStorage.getItem(USER_SECURITY_KEY) !== null) throw new Error('Security settings already exist')
      const assertActive = () => { if (operation.generation !== setupGeneration) throw new VerificationCancelledError() }
      assertActive()
      const api = secureCrypto()
      const id = api.randomUUID()
      const existingDeviceSecret = await loadDeviceVaultSecret()
      const secret = existingDeviceSecret ?? base64(api.getRandomValues(new Uint8Array(32)))
      const credentials: UserProfile['credentials'] = {}
      if (input.method === 'password' || input.method === 'gesture') {
        credentials[input.method] = await wrapSecret(secret, input.credential!, id, input.method)
      } else {
        operation.nativeActive = true
        credentials[input.method] = await bindNativeSecret(id, secret, input.method, assertActive)
        operation.nativeActive = false
      }
      const profile: UserProfile = { version: 1, id, secretHash: await digestSecret(secret), credentials,
        ...(legacyDisplayName !== undefined ? { displayName: legacyDisplayName.trim().slice(0, 80) } : {}),
        startupMethods: [input.method], localMethods: [input.method] }
      if (await loadDeviceVaultSecret() !== existingDeviceSecret) throw new Error(t('本地加密状态已更改，请重新录入', 'Local encryption changed. Enroll the method again.'))
      assertActive()
      saveProfile(profile, null)
      // Persist a recoverable credential before removing the anonymous device unlock path.
      if (existingDeviceSecret !== null) {
        try { await removeDeviceVaultSecret(existingDeviceSecret) }
        catch { throw deviceVaultCleanupError() }
      }
    })
  } finally {
    if (setupOperation === operation) setupOperation = null
  }
}

/** Enroll the first method directly; no account, name, or compulsory passphrase is created. */
export function setupSecurity(input: { method: Exclude<VerificationMethod, 'system'>; credential?: string }) {
  return createSecurity(input)
}

/** Compatibility for callers from the earlier release; new UI uses setupSecurity. */
export function setupUser(input: { displayName: string; password: string }) {
  return createSecurity({ method: 'password', credential: input.password }, input.displayName)
}

function remainingLockout() {
  try {
    const value = JSON.parse(localStorage.getItem(ATTEMPTS_KEY) || '{}')
    return typeof value.until === 'number' ? Math.max(0, Math.min(30_000, value.until - Date.now())) : 0
  } catch { return 0 }
}
function recordFailure() {
  try {
    const previous = JSON.parse(localStorage.getItem(ATTEMPTS_KEY) || '{}')
    const failures = typeof previous.failures === 'number' && !previous.until ? previous.failures + 1 : 1
    localStorage.setItem(ATTEMPTS_KEY, JSON.stringify(failures >= 5 ? { failures: 0, until: Date.now() + 30_000 } : { failures }))
  } catch { /* Credential verification remains cryptographic when attempt metadata is unavailable. */ }
}

export function requestUserVerification(purpose: VerificationPurpose): Promise<SecurityAuthorization> {
  if (purpose !== 'startup' && purpose !== 'local' && purpose !== 'settings') {
    return Promise.reject(new Error('Invalid verification context'))
  }
  if (snapshot === null) return Promise.reject(new Error(t('尚未设置安全验证方式', 'No security verification method is configured.')))
  let profile: UserProfile
  try { assertCurrent(); profile = parseProfile(snapshot) } catch (error) { return Promise.reject(error) }
  if (pending) return Promise.reject(new Error(t('请先完成当前验证', 'Complete the current verification first.')))
  const allowed = purpose === 'startup' ? profile.startupMethods
    : purpose === 'settings' ? methods.filter(method => Boolean(profile.credentials[method]))
      : profile.localMethods
  const id = ++sequence
  return new Promise((resolve, reject) => {
    // The public refs describe the prompt; only this private snapshot grants authority.
    pending = { id, purpose, methods: [...allowed], profile, snapshot: snapshot!, busy: false, nativeActive: false, resolve, reject }
    securityChallenge.value = { id, purpose, methods: [...allowed], busy: false, error: '' }
  })
}

export async function completeUserVerification(method: VerificationMethod, credential = ''): Promise<void> {
  const verification = pending
  if (!verification || verification.busy) return
  const challenge: Challenge = { id: verification.id, purpose: verification.purpose, methods: [...verification.methods], busy: false, error: '' }
  const profile = verification.profile
  const expected = verification.snapshot
  if (!challenge.methods.includes(method)) {
    securityChallenge.value = { ...challenge, error: t('当前场景未启用此验证方式', 'This method is not enabled for this context.') }
    return
  }
  const remaining = remainingLockout()
  if (remaining) {
    securityChallenge.value = { ...challenge, error: t(`尝试过多，请 ${Math.ceil(remaining / 1000)} 秒后重试`, `Too many attempts. Try again in ${Math.ceil(remaining / 1000)} seconds.`) }
    return
  }
  verification.busy = true
  securityChallenge.value = { ...challenge, busy: true, error: '' }
  try {
    assertCurrent(expected)
    let secret: string
    if (method !== 'password' && method !== 'gesture') {
      if (!profile.credentials[method]) throw new Error('Device verification is not enrolled')
      verification.nativeActive = true
      secret = method === 'system' ? await unprotectUserSecret(profile.id) : await unprotectUserSecret(profile.id, method)
      verification.nativeActive = false
    } else {
      const wrapped = profile.credentials[method]
      if (!wrapped) throw new Error('Credential is not enrolled')
      if (method === 'gesture') validateGesture(credential)
      secret = await unwrapSecret(wrapped, credential, profile.id, method)
    }
    if (await digestSecret(secret) !== profile.secretHash) throw new Error('Credential does not match this user')
    assertCurrent(expected)
    if (pending !== verification) return
    const auth = Object.freeze({ id: challenge.id })
    authorizations.set(auth, { secret, purpose: challenge.purpose, snapshot: expected, expires: Date.now() + 60_000 })
    const resolve = verification.resolve
    pending = null
    securityChallenge.value = null
    try { localStorage.removeItem(ATTEMPTS_KEY) } catch { /* Non-secret attempt metadata only. */ }
    resolve(auth)
  } catch (error) {
    if (pending !== verification) return
    verification.busy = false
    verification.nativeActive = false
    if (method === 'password' || method === 'gesture') recordFailure()
    securityChallenge.value = { ...challenge, busy: false, error: method !== 'password' && method !== 'gesture'
      ? (error instanceof Error ? error.message : t('系统验证取消或不可用，请重试或使用其他已选方式。', 'System verification was cancelled or unavailable. Try again or use another selected method.'))
      : t('密码或手势错误，请重试。', 'Incorrect password or gesture. Try again.') }
  }
}

export function cancelUserVerification() {
  setupGeneration++
  const cancelNative = Boolean(pending?.nativeActive || setupOperation?.nativeActive || activeNativeMutations)
  const reject = pending?.reject
  pending = null
  securityChallenge.value = null
  if (cancelNative) void cancelNativeVerification().catch(() => undefined)
  reject?.(new VerificationCancelledError())
}

export async function useUserAuthorization<T>(auth: SecurityAuthorization, purpose: VerificationPurpose, action: (secret: string) => T | Promise<T>): Promise<T> {
  const grant = authorizations.get(auth)
  authorizations.delete(auth)
  if (!grant || grant.purpose !== purpose || Date.now() >= grant.expires) throw new Error(t('验证已过期，请重新验证', 'Verification expired. Verify again.'))
  const generation = setupGeneration
  const assertAuthorized = () => {
    if (generation !== setupGeneration) throw new VerificationCancelledError()
    if (Date.now() >= grant.expires) throw new Error(t('验证已过期，请重新验证', 'Verification expired. Verify again.'))
    assertCurrent(grant.snapshot)
  }
  assertAuthorized()
  // A failed first-enrollment cleanup must never leave an anonymous unlock path in use.
  // Only a verified root may remove it; no protected action receives that root on failure.
  await withDeviceVaultLock(async () => {
    assertAuthorized()
    try { await removeDeviceVaultSecret(grant.secret) }
    catch { throw deviceVaultCleanupError() }
  })
  assertAuthorized()
  return action(grant.secret)
}

export async function updateUserSecurity(auth: SecurityAuthorization, changes: {
  displayName?: string; password?: string; gesture?: string
  startupMethods?: VerificationMethod[]; localMethods?: VerificationMethod[]; enableMethod?: NativeVerificationMethod
  /** Earlier callers receive an explicit migration error rather than enrolling a mixed method. */
  enableSystem?: boolean
}) {
  return useUserAuthorization(auth, 'settings', async secret => {
    const expected = snapshot!
    const generation = setupGeneration
    const assertActive = () => {
      if (generation !== setupGeneration) throw new VerificationCancelledError()
      assertCurrent(expected)
    }
    const current = parseProfile(expected)
    const next: UserProfile = { ...current, credentials: { ...current.credentials } }
    if (changes.displayName !== undefined) next.displayName = changes.displayName.trim().slice(0, 80)
    if (changes.password !== undefined) { validatePassword(changes.password); next.credentials.password = await wrapSecret(secret, changes.password, current.id, 'password') }
    if (changes.gesture !== undefined) { validateGesture(changes.gesture); next.credentials.gesture = await wrapSecret(secret, changes.gesture, current.id, 'gesture') }
    if (changes.enableSystem) throw new Error(t('请分别选择人脸、指纹、Windows 登录凭据、Windows Hello 或浏览器通行密钥', 'Select face, fingerprint, Windows credentials, Windows Hello, or a browser passkey separately.'))
    if (changes.enableMethod) {
      if (!nativeMethods.includes(changes.enableMethod)) throw new Error('Invalid device enrollment method')
      assertActive()
      activeNativeMutations++
      try { next.credentials[changes.enableMethod] = await bindNativeSecret(current.id, secret, changes.enableMethod, assertActive) }
      finally { activeNativeMutations-- }
    }
    next.startupMethods = validateMethods(changes.startupMethods ?? current.startupMethods, next.credentials)
    next.localMethods = validateMethods(changes.localMethods ?? current.localMethods, next.credentials)
    assertActive()
    saveProfile(next, expected)
  })
}
