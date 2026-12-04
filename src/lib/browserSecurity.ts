import { t } from '@/preferences'

const DATABASE = 'PassEPEE.browser-security'
const STORE = 'credentials'
const PROTECTION = 'webauthn-local-aes-gcm' as const
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const encoder = new TextEncoder()
interface RecordEntry {
  version: 1
  profileId: string
  origin: string
  rpId: string
  bindingId: string
  credentialId: string
  userHandle: string
  publicKey: string
  signCount: number
  key: CryptoKey
  iv: Uint8Array
  ciphertext: ArrayBuffer
}
interface Operation {
  generation: number
  controller: AbortController
  transactions: Set<IDBTransaction>
}
let generation = 0
let active: Operation | undefined

export class BrowserSecurityError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message)
    this.name = 'BrowserSecurityError'
  }
}

function error(code: string): BrowserSecurityError {
  const messages: Record<string, [string, string]> = {
    unsupported: ['当前浏览器或环境不支持本机 WebAuthn 验证，请使用 HTTPS 或 localhost 的独立页面。', 'Local WebAuthn verification requires a supported browser on an HTTPS or localhost top-level page.'],
    unavailable: ['没有检测到可用的本机验证器，请先在设备系统中设置验证方式。', 'No user-verifying platform authenticator is available. Configure device authentication first.'],
    cancelled: ['已取消浏览器系统验证。', 'Browser device verification was cancelled.'],
    busy: ['另一项浏览器系统验证正在进行。', 'Another browser device verification is active.'],
    invalid_scope: ['本地安全设置标识无效。', 'Invalid local security profile.'],
    invalid_secret: ['本地加密密钥无效。', 'Invalid local encryption key.'],
    verification_failed: ['浏览器验证响应无效，未解锁或保存密钥。', 'The browser verification response was invalid. No key was unlocked or saved.'],
    synced_credential: ['此凭据允许云端同步，不能用于纯本地验证。请选择仅保存在此设备的系统凭据。', 'This credential permits cloud backup or synchronization. Use a device-bound system credential for local verification.'],
    replay_detected: ['验证计数器异常或验证已被其他页面使用，请重新验证。', 'The verification counter is invalid or another tab already used this response. Verify again.'],
    already_configured: ['本机验证记录已经存在，不能覆盖。', 'A local browser verification record already exists and cannot be overwritten.'],
    secret_mismatch: ['现有浏览器验证记录与当前加密库密钥不匹配，未覆盖原记录。', 'The existing browser verification record belongs to a different encryption key. The record was preserved.'],
    not_configured: ['此浏览器尚未录入本机验证。', 'Local browser verification is not configured.'],
    damaged_record: ['浏览器本地验证记录已损坏或与当前页面不匹配，请保留数据并使用其他已录入方式。', 'The local browser verification record is damaged or does not match this page. Preserve the data and use another enrolled method.'],
    storage_error: ['无法安全读写浏览器本地验证记录，请保留现有数据后重试。', 'The browser could not safely read or write the local verification record. Preserve existing data and try again.'],
  }
  const message = messages[code] ?? messages.verification_failed!
  return new BrowserSecurityError(code, t(message[0], message[1]))
}

function encode(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
function decode(value: unknown, max = 65536): Uint8Array {
  if (typeof value !== 'string' || value.length === 0 || value.length > max * 2 || !/^[A-Za-z0-9_-]+$/.test(value)) throw error('damaged_record')
  try {
    const bytes = Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
    if (bytes.length > max || encode(bytes) !== value) throw error('damaged_record')
    return bytes
  } catch { throw error('damaged_record') }
}
function bytes(value: unknown, max = 65536): Uint8Array {
  if (Object.prototype.toString.call(value) !== '[object ArrayBuffer]' || !(value as ArrayBuffer).byteLength || (value as ArrayBuffer).byteLength > max) throw error('verification_failed')
  return new Uint8Array(value as ArrayBuffer)
}
function equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let difference = 0
  for (let index = 0; index < a.length; index++) difference |= a[index]! ^ b[index]!
  return difference === 0
}
function validateProfile(profileId: string): void { if (!uuid.test(profileId)) throw error('invalid_scope') }
function secureContext(): boolean {
  try {
    return window.isSecureContext === true && window.top === window.self
      && (location.protocol === 'https:' || (location.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)))
  } catch { return false }
}
function environment(): boolean {
  try {
    return secureContext() && !!globalThis.crypto?.subtle && !!globalThis.indexedDB
      && typeof globalThis.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable === 'function'
      && typeof navigator.credentials?.create === 'function' && typeof navigator.credentials?.get === 'function'
  } catch { return false }
}

export async function getBrowserSecurityCapability(): Promise<{ state: 'available' | 'unsupported' | 'unavailable'; canAuthenticate: boolean; canEnroll: boolean; reason: string }> {
  if (!secureContext()) return { state: 'unsupported', canAuthenticate: false, canEnroll: false, reason: 'webauthn_insecure_context' }
  if (!environment()) return { state: 'unsupported', canAuthenticate: false, canEnroll: false, reason: 'webauthn_unsupported' }
  try {
    if (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()) return { state: 'available', canAuthenticate: true, canEnroll: true, reason: '' }
    return { state: 'unavailable', canAuthenticate: false, canEnroll: false, reason: 'webauthn_no_platform_authenticator' }
  } catch { return { state: 'unavailable', canAuthenticate: false, canEnroll: false, reason: 'webauthn_unavailable' } }
}

function begin(requireWebAuthn = true): Operation {
  if (active) throw error('busy')
  if (requireWebAuthn && !environment()) throw error('unsupported')
  const operation = { generation: ++generation, controller: new AbortController(), transactions: new Set<IDBTransaction>() }
  active = operation
  return operation
}
function check(operation: Operation): void {
  if (active !== operation || operation.generation !== generation || operation.controller.signal.aborted) throw error('cancelled')
}
function normalize(value: unknown, operation: Operation): BrowserSecurityError {
  if (operation.generation !== generation || operation.controller.signal.aborted) return error('cancelled')
  if (value instanceof BrowserSecurityError) return value
  const name = value instanceof Error || value instanceof DOMException ? value.name : ''
  if (name === 'AbortError' || name === 'NotAllowedError') return error('cancelled')
  if (['NotSupportedError', 'SecurityError', 'InvalidStateError'].includes(name)) return error('unsupported')
  return error('verification_failed')
}
function finish(operation: Operation): void { if (active === operation) active = undefined }
export function cancelBrowserVerification(): void {
  generation++
  active?.controller.abort()
  for (const transaction of active?.transactions ?? []) { try { transaction.abort() } catch { /* Already committed/aborted. */ } }
}

function database(): Promise<IDBDatabase> {
  if (!globalThis.indexedDB) return Promise.reject(error('storage_error'))
  return new Promise((resolve, reject) => {
    let settled = false
    const request = indexedDB.open(DATABASE, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE)
    request.onsuccess = () => {
      if (settled) { request.result.close(); return }
      settled = true
      request.result.onversionchange = () => request.result.close()
      resolve(request.result)
    }
    request.onerror = request.onblocked = () => { settled = true; reject(error('storage_error')) }
  })
}
async function read(profileId: string): Promise<RecordEntry | undefined> {
  const db = await database()
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, 'readonly')
      const request = transaction.objectStore(STORE).get(profileId)
      transaction.oncomplete = () => resolve(request.result)
      transaction.onabort = transaction.onerror = () => reject(error('storage_error'))
    })
  } catch { throw error('storage_error') }
  finally { db.close() }
}

function associated(record: RecordEntry): Uint8Array {
  return encoder.encode(JSON.stringify(['PassEPEE.browser-security.v1', record.origin, record.rpId, record.profileId,
    record.bindingId, record.credentialId, record.userHandle, record.publicKey]))
}
function validateRecord(record: RecordEntry, profileId: string): void {
  try {
    if (!record || record.version !== 1 || record.profileId !== profileId || record.origin !== location.origin
      || record.rpId !== location.hostname || !uuid.test(record.bindingId) || decode(record.userHandle, 64).length !== 32
      || decode(record.credentialId, 1024).length === 0 || decode(record.publicKey, 512).length === 0
      || !Number.isSafeInteger(record.signCount) || record.signCount < 0 || record.signCount > 0xffffffff
      || record.key?.type !== 'secret' || record.key.extractable !== false || record.key.algorithm.name !== 'AES-GCM'
      || (record.key.algorithm as AesKeyAlgorithm).length !== 256 || !record.key.usages.includes('decrypt')
      || record.iv?.byteLength !== 12 || record.ciphertext?.byteLength !== 48) throw error('damaged_record')
  } catch { throw error('damaged_record') }
}
async function commit(operation: Operation, record: RecordEntry, previous?: RecordEntry): Promise<void> {
  const db = await database()
  try {
    check(operation)
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE, 'readwrite')
      operation.transactions.add(transaction)
      let failure: BrowserSecurityError | undefined
      const store = transaction.objectStore(STORE)
      const existing = store.get(record.profileId)
      existing.onsuccess = () => {
        try {
          check(operation)
          if (!previous) {
            if (existing.result !== undefined) throw error('already_configured')
            store.add(record, record.profileId)
          } else {
            const current = existing.result as RecordEntry | undefined
            if (!current || current.bindingId !== previous.bindingId || current.signCount !== previous.signCount
              || current.credentialId !== previous.credentialId || current.publicKey !== previous.publicKey) throw error('replay_detected')
            store.put(record, record.profileId)
          }
        } catch (value) { failure = value instanceof BrowserSecurityError ? value : error('storage_error'); transaction.abort() }
      }
      transaction.oncomplete = () => { operation.transactions.delete(transaction); resolve() }
      transaction.onabort = transaction.onerror = () => { operation.transactions.delete(transaction); reject(failure ?? error(operation.controller.signal.aborted ? 'cancelled' : 'storage_error')) }
    })
    check(operation)
  } catch (value) { if (value instanceof BrowserSecurityError) throw value; throw error('storage_error') }
  finally { db.close() }
}

async function clientData(value: unknown, type: string, challenge: Uint8Array): Promise<Uint8Array> {
  const raw = bytes(value, 8192)
  let data: Record<string, unknown>
  try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)) }
  catch { throw error('verification_failed') }
  if (!data || data.type !== type || data.challenge !== encode(challenge) || data.origin !== location.origin
    || (data.crossOrigin !== undefined && data.crossOrigin !== false)
    || (data.topOrigin !== undefined && data.topOrigin !== location.origin)) throw error('verification_failed')
  return new Uint8Array(await crypto.subtle.digest('SHA-256', raw))
}
async function authData(value: unknown, rpId: string): Promise<{ raw: Uint8Array; count: number }> {
  const raw = bytes(value)
  if (raw.length < 37 || !equal(raw.subarray(0, 32), new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(rpId))))) throw error('verification_failed')
  const flags = raw[32]!
  if (flags & 0x18) throw error('synced_credential') // BE or BS: backup-eligible/synchronized credentials are not purely local.
  if ((flags & 0x05) !== 0x05) throw error('verification_failed') // Both user presence and verification are required.
  return { raw, count: new DataView(raw.buffer, raw.byteOffset + 33, 4).getUint32(0) }
}
function credential(value: Credential | null, expectedId?: string): PublicKeyCredential {
  const result = value as PublicKeyCredential | null
  if (!result || result.type !== 'public-key' || result.authenticatorAttachment !== 'platform') throw error('verification_failed')
  const id = encode(bytes(result.rawId, 1024))
  if (result.id !== id || (expectedId !== undefined && id !== expectedId)) throw error('verification_failed')
  return result
}

/** WebAuthn ECDSA uses ASN.1 DER, while WebCrypto ECDSA expects the fixed-width P1363 form. */
function signature(value: unknown): Uint8Array {
  const der = bytes(value, 72)
  if (der[0] !== 0x30 || der[1] !== der.length - 2) throw error('verification_failed')
  const output = new Uint8Array(64)
  let offset = 2
  for (let part = 0; part < 2; part++) {
    if (der[offset++] !== 0x02) throw error('verification_failed')
    const length = der[offset++]!
    if (length < 1 || length > 33 || offset + length > der.length || (der[offset]! & 0x80)) throw error('verification_failed')
    let integer = der.subarray(offset, offset + length)
    if (integer[0] === 0 && integer.length > 1) {
      if (!(integer[1]! & 0x80)) throw error('verification_failed')
      integer = integer.subarray(1)
    }
    if (integer.length > 32 || integer.every(byte => byte === 0)) throw error('verification_failed')
    output.set(integer, part * 32 + 32 - integer.length)
    offset += length
  }
  if (offset !== der.length) throw error('verification_failed')
  return output
}
async function assertion(operation: Operation, record: RecordEntry): Promise<number> {
  check(operation)
  const challenge = crypto.getRandomValues(new Uint8Array(32))
  const result = credential(await navigator.credentials.get({ publicKey: { challenge, rpId: record.rpId,
    allowCredentials: [{ type: 'public-key', id: decode(record.credentialId), transports: ['internal'] }], userVerification: 'required', timeout: 60000 },
  signal: operation.controller.signal }), record.credentialId)
  check(operation)
  const response = result.response as AuthenticatorAssertionResponse
  if (response.userHandle !== null && response.userHandle !== undefined
    && !equal(bytes(response.userHandle, 64), decode(record.userHandle, 64))) throw error('verification_failed')
  const clientHash = await clientData(response.clientDataJSON, 'webauthn.get', challenge)
  const authenticator = await authData(response.authenticatorData, record.rpId)
  if (authenticator.raw[32]! & 0x40) throw error('verification_failed')
  if ((record.signCount !== 0 || authenticator.count !== 0) && authenticator.count <= record.signCount) throw error('replay_detected')
  const key = await crypto.subtle.importKey('spki', decode(record.publicKey, 512), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
  const signed = new Uint8Array(authenticator.raw.length + clientHash.length)
  signed.set(authenticator.raw); signed.set(clientHash, authenticator.raw.length)
  if (!await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signature(response.signature), signed)) throw error('verification_failed')
  check(operation)
  return authenticator.count
}

async function recover(operation: Operation, record: RecordEntry): Promise<{ raw: Uint8Array; signCount: number }> {
  const signCount = await assertion(operation, record)
  let raw: Uint8Array | undefined
  try {
    try { raw = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: record.iv, additionalData: associated(record) }, record.key, record.ciphertext)) }
    catch { throw error('damaged_record') }
    if (raw.length !== 32) throw error('damaged_record')
    check(operation)
    return { raw, signCount }
  } catch (value) { raw?.fill(0); throw value }
}

/** This is a local encrypted store with a WebAuthn application gate, not a UV-bound encryption key. */
export async function protectBrowserSecret(profileId: string, secret: string): Promise<{ bindingId: string; protection: typeof PROTECTION }> {
  validateProfile(profileId)
  const operation = begin()
  let raw: Uint8Array | undefined
  try {
    try {
      raw = Uint8Array.from(atob(secret), c => c.charCodeAt(0))
      if (raw.length !== 32 || btoa(String.fromCharCode(...raw)) !== secret) throw error('invalid_secret')
    } catch { throw error('invalid_secret') }
    const existing = await read(profileId)
    check(operation)
    if (existing !== undefined) {
      validateRecord(existing, profileId)
      const verified = await recover(operation, existing)
      try {
        if (!equal(raw, verified.raw)) throw error('secret_mismatch')
        check(operation)
        await commit(operation, { ...existing, signCount: verified.signCount }, existing)
        return { bindingId: existing.bindingId, protection: PROTECTION }
      } finally { verified.raw.fill(0) }
    }
    const challenge = crypto.getRandomValues(new Uint8Array(32))
    const userHandle = crypto.getRandomValues(new Uint8Array(32))
    const result = credential(await navigator.credentials.create({ publicKey: { challenge,
      rp: { id: location.hostname, name: 'PassEPEE' }, user: { id: userHandle, name: 'PassEPEE local security', displayName: 'PassEPEE local security' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }], authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'discouraged', requireResidentKey: false, userVerification: 'required' },
      attestation: 'none', timeout: 60000 }, signal: operation.controller.signal }))
    check(operation)
    const response = result.response as AuthenticatorAttestationResponse
    if (typeof response.getAuthenticatorData !== 'function' || typeof response.getPublicKey !== 'function'
      || typeof response.getPublicKeyAlgorithm !== 'function' || response.getPublicKeyAlgorithm() !== -7) throw error('unsupported')
    await clientData(response.clientDataJSON, 'webauthn.create', challenge)
    const authenticator = await authData(response.getAuthenticatorData(), location.hostname)
    if (!(authenticator.raw[32]! & 0x40) || authenticator.raw.length < 55) throw error('verification_failed')
    const length = new DataView(authenticator.raw.buffer, authenticator.raw.byteOffset + 53, 2).getUint16(0)
    if (length < 1 || length > 1024 || authenticator.raw.length <= 55 + length
      || !equal(authenticator.raw.subarray(55, 55 + length), bytes(result.rawId, 1024))) throw error('verification_failed')
    const publicKey = bytes(response.getPublicKey(), 512)
    await crypto.subtle.importKey('spki', publicKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
    const record: RecordEntry = { version: 1, profileId, origin: location.origin, rpId: location.hostname, bindingId: crypto.randomUUID(),
      credentialId: result.id, userHandle: encode(userHandle), publicKey: encode(publicKey), signCount: authenticator.count,
      key, iv: crypto.getRandomValues(new Uint8Array(12)), ciphertext: new ArrayBuffer(0) }
    record.signCount = await assertion(operation, record)
    record.ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: record.iv, additionalData: associated(record) }, key, raw)
    check(operation)
    await commit(operation, record)
    return { bindingId: record.bindingId, protection: PROTECTION }
  } catch (value) { throw normalize(value, operation) }
  finally { raw?.fill(0); finish(operation) }
}

export async function unprotectBrowserSecret(profileId: string): Promise<string> {
  validateProfile(profileId)
  const operation = begin()
  let raw: Uint8Array | undefined
  try {
    const record = await read(profileId)
    check(operation)
    if (!record) throw error('not_configured')
    validateRecord(record, profileId)
    const verified = await recover(operation, record)
    raw = verified.raw
    const signCount = verified.signCount
    await commit(operation, { ...record, signCount }, record)
    check(operation)
    return btoa(String.fromCharCode(...raw))
  } catch (value) { throw normalize(value, operation) }
  finally { raw?.fill(0); finish(operation) }
}

export async function removeBrowserSecret(profileId: string): Promise<void> {
  validateProfile(profileId)
  const operation = begin(false)
  try {
    const db = await database()
    try {
      check(operation)
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(STORE, 'readwrite')
        operation.transactions.add(transaction)
        transaction.objectStore(STORE).delete(profileId)
        transaction.oncomplete = () => { operation.transactions.delete(transaction); resolve() }
        transaction.onabort = transaction.onerror = () => { operation.transactions.delete(transaction); reject(error('storage_error')) }
      })
      check(operation)
    } finally { db.close() }
  } catch (value) { throw value instanceof BrowserSecurityError ? value : error('storage_error') }
  finally { finish(operation) }
}
