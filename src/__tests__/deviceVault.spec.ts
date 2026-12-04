import { encryptedFields } from './helpers/accountFixtures'
import { webcrypto } from 'node:crypto'
import { IDBDatabase as FakeIDBDatabase, IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getOrCreateDeviceVaultSecret, loadDeviceVaultSecret, removeDeviceVaultSecret } from '@/lib/deviceVault'
import { openLocalWorkspace } from '@/localSecurity'
import { addLocalAccount, createLocalVault, hasRecordLocalVault, listLocalAccounts, localVaultFieldKey, localVaultUnlocked, lockLocalVault } from '@/lib/localVault'
import { accountEncryptionKey, dataMode, refreshLocalWorkspace } from '@/dataMode'
import { store } from '@/stores/storeAuth'
import { decrypt } from '@/stores/decode'
import { cancelUserVerification, completeUserVerification, loadUserSecurity, securityChallenge, setupSecurity } from '@/security'

const activeKey = '1234567890123456'

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('indexedDB', new IDBFactory())
  localStorage.clear()
  loadUserSecurity()
  lockLocalVault()
  dataMode.value = 'remote'
  store.aeskey = activeKey
})
afterEach(() => {
  dataMode.value = 'remote'
  cancelUserVerification(); lockLocalVault()
  vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear()
})

async function rawRecord(change?: (value: any) => any): Promise<any> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('PassEPEE.device-vault', 1)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('keys', change ? 'readwrite' : 'readonly')
      const store = tx.objectStore('keys')
      const request = store.get('device')
      request.onsuccess = () => { if (change) store.put(change(request.result), 'device') }
      tx.oncomplete = () => resolve(request.result)
      tx.onerror = () => reject(tx.error)
    })
  } finally { db.close() }
}

describe('legacy device encryption and selected AES key local use', () => {
  it('persists a non-extractable wrapping key and encrypted secret, and reopens the same key', async () => {
    expect(await loadDeviceVaultSecret()).toBeNull()
    const secret = await getOrCreateDeviceVaultSecret()
    expect(atob(secret)).toHaveLength(32)
    expect(await loadDeviceVaultSecret()).toBe(secret)
    expect(await getOrCreateDeviceVaultSecret()).toBe(secret)
    const record = await rawRecord()
    expect(record.key.extractable).toBe(false)
    await expect(crypto.subtle.exportKey('raw', record.key)).rejects.toThrow()
    expect(record.ciphertext.byteLength).toBe(48)
    expect(Object.keys(record)).not.toContain('secret')
    expect(JSON.stringify(record)).not.toContain(secret)
    expect(Object.values(localStorage).join('')).not.toContain(secret)
  })

  it('serializes concurrent first use to the same persisted secret', async () => {
    const results = await Promise.all(Array.from({ length: 4 }, () => getOrCreateDeviceVaultSecret()))
    expect(new Set(results).size).toBe(1)
    expect(await loadDeviceVaultSecret()).toBe(results[0])
  })

  it('reads local records with the selected AES key without device secrets, enrollment or changing mode', async () => {
    const databaseOpen = vi.spyOn(indexedDB, 'open')
    store.aeskey = null
    await refreshLocalWorkspace()
    expect(listLocalAccounts()).toEqual([])
    expect(hasRecordLocalVault()).toBe(true)
    store.aeskey = activeKey
    await openLocalWorkspace()
    expect(localVaultUnlocked.value).toBe(true)
    expect(hasRecordLocalVault()).toBe(true)
    expect(accountEncryptionKey.value).toBe(activeKey)
    expect(securityChallenge.value).toBeNull()
    await addLocalAccount({ web: 'No-account local record', ...encryptedFields({ acc: 'selected-key user' }, activeKey), description: 'Encrypted without enrollment' })
    expect(localStorage.getItem('PMS_LOCAL_VAULT_V1')).not.toContain('No-account local record')
    lockLocalVault()
    await openLocalWorkspace()
    expect(listLocalAccounts()[0].web).toBe('No-account local record')
    expect(decrypt(listLocalAccounts()[0].acc!, activeKey, listLocalAccounts()[0].IVacc)).toBe('selected-key user')
    expect(localStorage.getItem('PMS_USER_SECURITY_V1')).toBeNull()
    expect(localStorage.getItem('PMS_DEVICE_VAULT_PRESENT')).toBeNull()
    expect(securityChallenge.value).toBeNull()
    expect(databaseOpen).not.toHaveBeenCalled()
    expect(dataMode.value).toBe('remote')
  })

  it('migrates an older device vault after its short passphrase is verified and keeps its account fields', async () => {
    const oldSecret = await getOrCreateDeviceVaultSecret()
    await createLocalVault(oldSecret)
    const previousFieldKey = localVaultFieldKey.value!
    await addLocalAccount({ web: 'Keep this record', ...encryptedFields({ acc: 'legacy user' }, previousFieldKey), ...encryptedFields({ pin: 'legacy password' }, previousFieldKey) })
    const before = localStorage.getItem('PMS_LOCAL_VAULT_V1')
    lockLocalVault()
    await setupSecurity({ method: 'password', credential: '2468' })
    expect(await loadDeviceVaultSecret()).toBeNull()
    expect(localStorage.getItem('PMS_LOCAL_VAULT_V1')).toBe(before)
    await expect(getOrCreateDeviceVaultSecret()).rejects.toThrow()
    expect(localVaultUnlocked.value).toBe(false)
    const opening = openLocalWorkspace()
    await vi.waitFor(() => expect(securityChallenge.value?.purpose).toBe('local'))
    await completeUserVerification('password', '2468')
    await opening
    expect(hasRecordLocalVault()).toBe(true)
    expect(dataMode.value).toBe('remote')
    expect(accountEncryptionKey.value).toBe(activeKey)
    expect(listLocalAccounts()[0].web).toBe('Keep this record')
    expect(decrypt(listLocalAccounts()[0].acc!, activeKey, listLocalAccounts()[0].IVacc)).toBe('legacy user')
    expect(decrypt(listLocalAccounts()[0].pin!, activeKey, listLocalAccounts()[0].IVpin)).toBe('legacy password')
    lockLocalVault()
    // The upgraded vault uses the current AES key even while old settings remain.
    vi.stubGlobal('indexedDB', undefined)
    await openLocalWorkspace()
    expect(securityChallenge.value).toBeNull()
    expect(listLocalAccounts()[0].web).toBe('Keep this record')
  })

  it('preserves a corrupt encrypted key record instead of creating a new key or overwriting data', async () => {
    await getOrCreateDeviceVaultSecret()
    const record = await rawRecord(value => {
      new Uint8Array(value.ciphertext)[0] ^= 1
      return value
    })
    await expect(getOrCreateDeviceVaultSecret()).rejects.toThrow()
    expect((await rawRecord()).id).toBe(record.id)
  })

  it('blocks anonymous access after enrollment cleanup fails, then preserves accounts when verified cleanup retries', async () => {
    const oldSecret = await getOrCreateDeviceVaultSecret()
    await createLocalVault(oldSecret)
    await addLocalAccount({ web: 'Keep through storage failure' })
    const record = await rawRecord()
    lockLocalVault()
    const transaction = FakeIDBDatabase.prototype.transaction
    const failure = vi.spyOn(FakeIDBDatabase.prototype, 'transaction').mockImplementation(function (this: InstanceType<typeof FakeIDBDatabase>, ...args) {
      if (args[1] === 'readwrite') {
        failure.mockRestore()
        throw new DOMException('Simulated storage failure', 'UnknownError')
      }
      return transaction.apply(this, args)
    })
    await expect(setupSecurity({ method: 'password', credential: '2468' })).rejects.toThrow()
    expect(localStorage.getItem('PMS_USER_SECURITY_V1')).not.toBeNull()
    expect(localVaultUnlocked.value).toBe(false)
    expect((await rawRecord()).id).toBe(record.id)
    await expect(loadDeviceVaultSecret()).rejects.toThrow()
    await expect(getOrCreateDeviceVaultSecret()).rejects.toThrow()
    const opening = openLocalWorkspace()
    await vi.waitFor(() => expect(securityChallenge.value?.purpose).toBe('local'))
    await completeUserVerification('password', '2468')
    await opening
    expect(await loadDeviceVaultSecret()).toBeNull()
    expect(hasRecordLocalVault()).toBe(true)
    expect(accountEncryptionKey.value).toBe(activeKey)
    expect(listLocalAccounts()[0].web).toBe('Keep through storage failure')
  })

  it('does not delete an entry under a different secret and fails safely when IndexedDB is unavailable', async () => {
    const secret = await getOrCreateDeviceVaultSecret()
    await expect(removeDeviceVaultSecret('another-secret')).rejects.toThrow()
    expect(await loadDeviceVaultSecret()).toBe(secret)
    vi.stubGlobal('indexedDB', undefined)
    await expect(loadDeviceVaultSecret()).rejects.toThrow()
    await expect(getOrCreateDeviceVaultSecret()).rejects.toThrow()
  })

  it('refuses to replace a missing device key when encrypted local data previously depended on it', async () => {
    const oldSecret = await getOrCreateDeviceVaultSecret()
    await createLocalVault(oldSecret)
    await addLocalAccount({ web: 'Preserve encrypted data' })
    const vault = localStorage.getItem('PMS_LOCAL_VAULT_V1')
    vi.stubGlobal('indexedDB', new IDBFactory())
    await expect(getOrCreateDeviceVaultSecret()).rejects.toThrow()
    await expect(loadDeviceVaultSecret()).rejects.toThrow()
    lockLocalVault()
    await expect(openLocalWorkspace()).rejects.toThrow()
    expect(localVaultUnlocked.value).toBe(false)
    expect(localStorage.getItem('PMS_LOCAL_VAULT_V1')).toBe(vault)
  })
})
