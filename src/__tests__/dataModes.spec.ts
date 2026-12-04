import { encryptedFields } from './helpers/accountFixtures'
import { webcrypto } from 'node:crypto'
import axios from 'axios'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  addAccountAPI, deleteAccountAPI, getAllAccAPI, healthCheck,
  loadAccountsFromCache, rotateAccountsAPI, saveAccountsToCache, updateAccountAPI,
} from '@/api'
import {
  accountEncryptionKey, canReadAccounts, dataMode, dataSourceRevision, localDataLoading,
  installDataModeStorageListener, refreshLocalWorkspace, restoreDataMode, switchDataMode,
} from '@/dataMode'
import { listLocalAccounts, localVaultUnlocked, lockLocalVault } from '@/lib/localVault'
import { getAccountCode } from '@/lib/accountCodes'
import { useAccDtosStore } from '@/stores/accDtos'
import { decrypt } from '@/stores/decode'
import { store } from '@/stores/storeAuth'

const verify = vi.hoisted(() => vi.fn())
vi.mock('@/lib/systemVerification', () => ({ verifyDataModeSwitch: verify }))
const activeKey = '1234567890123456'
const otherKey = '6543210987654321'
const storageKey = 'PMS_LOCAL_VAULT_V1'
const remoteAccount = { id: 55, web: 'Remote only', acc: null, pin: null, description: null, classify: 'Remote' }
let pinia: ReturnType<typeof createPinia>

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  verify.mockReset().mockResolvedValue(undefined)
  dataMode.value = 'remote'
  localStorage.clear()
  lockLocalVault()
  dataSourceRevision.value++
  store.apiBaseUrl = 'https://fixture.invalid'
  store.aeskey = activeKey
  pinia = createPinia()
  setActivePinia(pinia)
})

afterEach(() => {
  dataMode.value = 'remote'
  lockLocalVault()
  disposePinia(pinia)
  vi.restoreAllMocks()
  localStorage.clear()
  vi.unstubAllGlobals()
})

async function waitForLocal() {
  await vi.waitFor(() => {
    expect(localDataLoading.value).toBe(false)
    expect(canReadAccounts.value).toBe(true)
  })
}

describe('local and remote data isolation', () => {
  it('performs offline CRUD, rotation and 2FA with the current AES key and verifies each mode change', async () => {
    const network = vi.spyOn(axios, 'request').mockRejectedValue(new Error('Unexpected HTTP'))
    await switchDataMode('local')
    store.apiBaseUrl = ''
    expect(JSON.parse(localStorage.getItem(storageKey)!).version).toBe(3)
    expect(accountEncryptionKey.value).toBe(activeKey)
    const id = await addAccountAPI({ web: 'Offline service', ...encryptedFields({ acc: 'local-user' }, activeKey), ...encryptedFields({ pin: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ' }, activeKey), classify: '2FA', description: 'local note' })
    const initial = await getAllAccAPI()
    expect(initial).toHaveLength(1)
    expect(decrypt(initial[0].acc!, activeKey, initial[0].IVacc)).toBe('local-user')
    expect(getAccountCode(initial[0], activeKey, 59_000)).toBe('287082')
    await updateAccountAPI({ ...initial[0], web: 'Edited offline' })
    expect((await getAllAccAPI())[0].web).toBe('Edited offline')
    await rotateAccountsAPI([{ id, ...encryptedFields({ acc: 'rotated-user' }, activeKey), ...encryptedFields({ pin: 'new-password' }, activeKey) }])
    expect(decrypt((await getAllAccAPI())[0].acc!, activeKey, (await getAllAccAPI())[0].IVacc)).toBe('rotated-user')
    saveAccountsToCache(await getAllAccAPI())
    expect(localStorage.getItem('PMS_CACHED_ACCOUNTS')).toBeNull()
    await expect(healthCheck()).rejects.toThrow()
    await deleteAccountAPI(id)
    expect(await getAllAccAPI()).toEqual([])
    await switchDataMode('remote')
    expect(verify).toHaveBeenCalledTimes(2)
    expect(network).not.toHaveBeenCalled()
  })

  it('clears visible records across mode changes and restores only the selected source', async () => {
    saveAccountsToCache([remoteAccount])
    const accounts = useAccDtosStore()
    expect(accounts.restoreCache()).toBe(true)
    await switchDataMode('local')
    expect(accounts.accDtos).toEqual([])
    expect(loadAccountsFromCache()).toEqual([])
    await addAccountAPI({ web: 'Private local name' })
    expect(accounts.restoreCache()).toBe(true)
    expect(accounts.accDtos[0].web).toBe('Private local name')
    await switchDataMode('remote')
    expect(localVaultUnlocked.value).toBe(false)
    expect(accounts.accDtos).toEqual([])
    expect(accounts.restoreCache()).toBe(true)
    expect(accounts.accDtos).toEqual([remoteAccount])
    expect(accountEncryptionKey.value).toBe(activeKey)
    await switchDataMode('local')
    expect(listLocalAccounts()[0].web).toBe('Private local name')
    expect(localStorage.getItem('PMS_CACHED_ACCOUNTS')).not.toContain('Private local name')
    expect(verify).toHaveBeenCalledTimes(3)
  })

  it('discards a remote response that arrives after verified mode changes, even after switching back', async () => {
    let resolve!: (value: unknown) => void
    const network = vi.spyOn(axios, 'request').mockImplementation(() => new Promise(done => { resolve = done }) as never)
    const pending = getAllAccAPI().catch(error => error)
    await switchDataMode('local')
    expect(network.mock.calls[0][0].signal?.aborted).toBe(true)
    await switchDataMode('remote')
    resolve({ data: { success: true, data: [remoteAccount] } })
    expect(await pending).toBeInstanceOf(Error)
    expect(network).toHaveBeenCalledOnce()
    expect(loadAccountsFromCache()).toBeNull()
  })

  it('keeps ciphertext visible as unreadable rows with no selected key and restores it when a key is selected', async () => {
    await switchDataMode('local')
    await addAccountAPI({ web: 'No-key opaque fixture', ...encryptedFields({ pin: 'kept password' }, activeKey) })
    const original = localStorage.getItem(storageKey)
    store.aeskey = null
    await waitForLocal()
    expect(accountEncryptionKey.value).toBeNull()
    expect(listLocalAccounts()).toMatchObject([{ web: null, pin: null, decryptionFailed: true }])
    await expect(addAccountAPI({ web: 'Cannot write without a key' })).rejects.toThrow()
    expect(localStorage.getItem(storageKey)).toBe(original)
    store.aeskey = activeKey
    await waitForLocal()
    expect(listLocalAccounts()[0].web).toBe('No-key opaque fixture')
  })

  it('keeps the active source if persisting its change fails and automatically reads a saved local mode', async () => {
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('full') })
    await expect(switchDataMode('local')).rejects.toThrow('full')
    expect(dataMode.value).toBe('remote')
    write.mockRestore()
    localStorage.setItem('PMS_DATA_MODE', 'local')
    restoreDataMode()
    await waitForLocal()
    expect(dataMode.value).toBe('local')
    expect(listLocalAccounts()).toEqual([])
  })

  it('verifies and clears a local view when another window changes the saved data mode', async () => {
    await switchDataMode('local')
    const accounts = useAccDtosStore()
    await addAccountAPI({ web: 'Local window' })
    accounts.restoreCache()
    const dispose = installDataModeStorageListener()
    try {
      localStorage.setItem('PMS_DATA_MODE', 'remote')
      window.dispatchEvent(new StorageEvent('storage', { key: 'PMS_DATA_MODE' }))
      await vi.waitFor(() => expect(dataMode.value).toBe('remote'))
      expect(localVaultUnlocked.value).toBe(false)
      expect(accounts.accDtos).toEqual([])
      expect(verify).toHaveBeenCalledTimes(2)
    } finally { dispose() }
  })

  it('cancels old-key writes, preserves unreadable records, and allows A/B records to coexist without changing A ciphertext', async () => {
    const network = vi.spyOn(axios, 'request').mockRejectedValue(new Error('Unexpected HTTP'))
    await switchDataMode('local')
    const idA = await addAccountAPI({ web: 'Key A record', ...encryptedFields({ acc: 'A user' }, activeKey) })
    const accounts = useAccDtosStore()
    accounts.restoreCache()
    const original = localStorage.getItem(storageKey)!
    const encryptedA = JSON.parse(original).records[0]
    const pendingWrite = addAccountAPI({ web: 'Must not commit after key selection' }).catch(error => error)
    store.aeskey = otherKey
    expect(accounts.accDtos).toEqual([])
    expect(accountEncryptionKey.value).toBe(otherKey)
    expect(await pendingWrite).toBeInstanceOf(Error)
    await waitForLocal()
    expect(localVaultUnlocked.value).toBe(true)
    expect(listLocalAccounts()).toMatchObject([{ id: idA, web: null, acc: null, decryptionFailed: true }])
    expect(localStorage.getItem(storageKey)).toBe(original)
    await expect(updateAccountAPI({ id: idA, web: 'Do not overwrite A' })).rejects.toThrow()
    await expect(deleteAccountAPI(idA)).rejects.toThrow()
    const idB = await addAccountAPI({ web: 'Key B record', ...encryptedFields({ acc: 'B user' }, otherKey) })
    expect(JSON.parse(localStorage.getItem(storageKey)!).records[0]).toEqual(encryptedA)
    expect(decrypt(listLocalAccounts().find(row => row.id === idB)!.acc!, otherKey, listLocalAccounts().find(row => row.id === idB)!.IVacc)).toBe('B user')
    store.aeskey = activeKey
    await waitForLocal()
    expect(listLocalAccounts().find(row => row.id === idA)).toMatchObject({ web: 'Key A record' })
    expect(listLocalAccounts().find(row => row.id === idA)?.decryptionFailed).not.toBe(true)
    expect(decrypt(listLocalAccounts().find(row => row.id === idA)!.acc!, activeKey, listLocalAccounts().find(row => row.id === idA)!.IVacc)).toBe('A user')
    expect(listLocalAccounts().find(row => row.id === idB)).toMatchObject({ web: null, decryptionFailed: true })
    expect(network).not.toHaveBeenCalled()
  })

  it('reloads unreadable rows after another window selects an AES key, preserving the original ciphertext', async () => {
    localStorage.setItem('PMS_AESKEY_LIST', JSON.stringify([activeKey, otherKey]))
    localStorage.setItem('PMS_AESKEY_SELECTED', '0')
    await switchDataMode('local')
    await addAccountAPI({ web: 'Other-window key fixture' })
    const accounts = useAccDtosStore()
    accounts.restoreCache()
    const original = localStorage.getItem(storageKey)
    const dispose = installDataModeStorageListener()
    try {
      localStorage.setItem('PMS_AESKEY_SELECTED', '1')
      window.dispatchEvent(new StorageEvent('storage', { key: 'PMS_AESKEY_SELECTED', storageArea: localStorage }))
      expect(accounts.accDtos).toEqual([])
      await waitForLocal()
      expect(store.aeskey).toBe(otherKey)
      expect(accountEncryptionKey.value).toBe(otherKey)
      expect(listLocalAccounts()[0]).toMatchObject({ web: null, decryptionFailed: true })
      expect(localStorage.getItem(storageKey)).toBe(original)
      localStorage.setItem('PMS_AESKEY_SELECTED', '0')
      window.dispatchEvent(new StorageEvent('storage', { key: 'PMS_AESKEY_SELECTED', storageArea: localStorage }))
      await waitForLocal()
      expect(listLocalAccounts()[0].web).toBe('Other-window key fixture')
      expect(verify).toHaveBeenCalledTimes(1)
    } finally { dispose() }
  })
})
