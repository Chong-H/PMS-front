import { t } from '@/preferences'

const DATABASE = 'PassEPEE.device-vault'
const STORE = 'keys'
const SLOT = 'device'
const LOCK = 'PMS_LOCAL_VAULT_ACCESS'
const SECURITY_KEY = 'PMS_USER_SECURITY_V1'
const PRESENT_KEY = 'PMS_DEVICE_VAULT_PRESENT'
const CONTEXT = 'PassEPEE.device-vault.v1'
interface DeviceRecord {
  version: 1
  id: string
  key: CryptoKey
  iv: Uint8Array
  ciphertext: ArrayBuffer
}
let queue: Promise<unknown> = Promise.resolve()

function storageError() { return new Error(t('本机免验证加密存储不可用。请勿清除数据，可使用加密备份恢复。', 'Device encryption storage is unavailable. Preserve app data and recover using an encrypted backup.')) }
function context() { return new TextEncoder().encode(CONTEXT) }
function encode(bytes: Uint8Array) { return btoa(String.fromCharCode(...bytes)) }
function assertUnconfigured() {
  if (localStorage.getItem(SECURITY_KEY) !== null) throw new Error(t('安全验证已设置，请使用已录入的方式解锁。', 'Verification is configured. Unlock using an enrolled method.'))
}

/** Serialize credential adoption and anonymous access, including across WebViews/tabs. */
export function withDeviceVaultLock<T>(action: () => T | Promise<T>): Promise<T> {
  const pending = queue.then(async () => {
    if (navigator.locks) return navigator.locks.request(LOCK, action)
    return action()
  })
  queue = pending.catch(() => undefined)
  return pending
}

function database(): Promise<IDBDatabase> {
  if (!globalThis.indexedDB || !globalThis.crypto?.subtle) return Promise.reject(storageError())
  return new Promise((resolve, reject) => {
    let settled = false
    const request = indexedDB.open(DATABASE, 1)
    request.onupgradeneeded = () => { request.result.createObjectStore(STORE) }
    request.onsuccess = () => {
      if (settled) { request.result.close(); return }
      settled = true
      request.result.onversionchange = () => request.result.close()
      resolve(request.result)
    }
    request.onerror = request.onblocked = () => { settled = true; reject(storageError()) }
  })
}
async function readRecord(): Promise<DeviceRecord | null> {
  const db = await database()
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, 'readonly')
      const request = transaction.objectStore(STORE).get(SLOT)
      transaction.oncomplete = () => resolve(request.result ?? null)
      transaction.onerror = () => reject(storageError())
      transaction.onabort = () => reject(storageError())
    })
  } finally { db.close() }
}
async function unwrap(record: DeviceRecord): Promise<string> {
  if (record.version !== 1 || typeof record.id !== 'string' || record.key?.type !== 'secret'
    || record.key.extractable || record.key.algorithm.name !== 'AES-GCM'
    || (record.key.algorithm as AesKeyAlgorithm).length !== 256 || record.iv?.byteLength !== 12
    || record.ciphertext?.byteLength !== 48) throw storageError()
  let bytes: Uint8Array | undefined
  try {
    bytes = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: record.iv, additionalData: context() }, record.key, record.ciphertext))
    if (bytes.length !== 32) throw storageError()
    return encode(bytes)
  } catch { throw storageError() }
  finally { bytes?.fill(0) }
}

/** Only a wrapped random secret and a non-extractable CryptoKey are persisted in IndexedDB. */
export async function loadDeviceVaultSecret(): Promise<string | null> {
  if (!globalThis.indexedDB) {
    if (localStorage.getItem(PRESENT_KEY)) throw storageError()
    return null
  }
  const record = await readRecord()
  if (!record) {
    if (localStorage.getItem(PRESENT_KEY)) throw storageError()
    return null
  }
  // A failed post-enrollment cleanup must never leave this API as an anonymous unlock path.
  assertUnconfigured()
  const secret = await unwrap(record)
  assertUnconfigured()
  localStorage.setItem(PRESENT_KEY, '1')
  return secret
}

export function getOrCreateDeviceVaultSecret(): Promise<string> {
  return withDeviceVaultLock(async () => {
    assertUnconfigured()
    const existing = await readRecord()
    if (existing) {
      const secret = await unwrap(existing)
      assertUnconfigured()
      localStorage.setItem(PRESENT_KEY, '1')
      return secret
    }
    if (localStorage.getItem(PRESENT_KEY)) throw storageError()
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const bytes = crypto.getRandomValues(new Uint8Array(32))
    let secret: string
    let ciphertext: ArrayBuffer
    try {
      secret = encode(bytes)
      ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: context() }, key, bytes)
    } finally { bytes.fill(0) }
    const record: DeviceRecord = { version: 1, id: crypto.randomUUID(), key, iv, ciphertext }
    const db = await database()
    let collision = false
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(STORE, 'readwrite')
        const store = transaction.objectStore(STORE)
        const read = store.get(SLOT)
        read.onsuccess = () => {
          if (read.result) { collision = true; return }
          try { assertUnconfigured(); store.add(record, SLOT) }
          catch { transaction.abort() }
        }
        transaction.oncomplete = () => resolve()
        transaction.onabort = () => reject(storageError())
        transaction.onerror = () => reject(storageError())
      })
    } finally { db.close() }
    assertUnconfigured()
    if (collision) {
      const current = await readRecord()
      assertUnconfigured()
      if (!current) throw storageError()
      secret = await unwrap(current)
    }
    localStorage.setItem(PRESENT_KEY, '1')
    return secret
  })
}

/** Called after credential wrappers commit; never delete a different window's secret. */
export async function removeDeviceVaultSecret(expectedSecret?: string): Promise<void> {
  if (!globalThis.indexedDB) {
    if (localStorage.getItem(PRESENT_KEY)) throw storageError()
    return
  }
  const record = await readRecord()
  if (!record) {
    if (localStorage.getItem(SECURITY_KEY)) localStorage.removeItem(PRESENT_KEY)
    return
  }
  if (expectedSecret !== undefined && await unwrap(record) !== expectedSecret) throw new Error(t('本机加密密钥已更改，请重试。', 'The device encryption key changed. Try again.'))
  const db = await database()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE, 'readwrite')
      const store = transaction.objectStore(STORE)
      const read = store.get(SLOT)
      read.onsuccess = () => {
        if (read.result && read.result.id !== record.id) { transaction.abort(); return }
        store.delete(SLOT)
      }
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(storageError())
      transaction.onabort = () => reject(storageError())
    })
    localStorage.removeItem(PRESENT_KEY)
  } finally { db.close() }
}
