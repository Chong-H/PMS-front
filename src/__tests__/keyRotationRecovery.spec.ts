import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  backupAccountsAPI: vi.fn(), checkAccountBackupAPI: vi.fn(), getAllAccAPI: vi.fn(),
  restoreAccountBackupAPI: vi.fn(), rotateAccountsAPI: vi.fn(), setRotationLockAPI: vi.fn(),
}))
vi.mock('@/api', () => api)
import { dataMode } from '@/dataMode'
import {
  lockRotation, manualBackup, refreshRotationState, restoreRotation,
  rotationState, startRotation, unlockRotation,
} from '@/lib/keyRotation'
import { remoteRotationBusy, remoteRotationPending, remoteRotationScope } from '@/lib/rotationGuard'
import { encrypt, generateIV } from '@/stores/decode'
import { store } from '@/stores/storeAuth'

const oldKey = '0123456789abcdef'
const newKey = 'fedcba9876543210'
const server = 'https://recovery.fixture.invalid'
const journal = 'PMS_KEY_ROTATION_V1:' + encodeURIComponent(server)
function encryptedRow() {
  const IVacc = generateIV(); const IVpin = generateIV()
  return { id: 1, web: 'Website', acc: encrypt('account', oldKey, IVacc), IVacc,
    pin: encrypt('password', oldKey, IVpin), IVpin, description: null, classify: null, keyhash: null }
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  for (const action of Object.values(api)) action.mockReset()
  localStorage.clear()
  dataMode.value = 'remote'; store.apiBaseUrl = server; store.aeskey = oldKey
  store.aesKeyList = JSON.stringify([oldKey, newKey])
  localStorage.setItem('PMS_AESKEY_LIST', store.aesKeyList)
  localStorage.setItem('PMS_AESKEY_SELECTED', '0')
  remoteRotationBusy.value = false; remoteRotationPending.value = false; remoteRotationScope.value = null
  refreshRotationState()
  api.checkAccountBackupAPI.mockResolvedValue(true)
  api.setRotationLockAPI.mockImplementation(async (locked: boolean) => locked)
  api.getAllAccAPI.mockImplementation(async () => [encryptedRow()])
  api.rotateAccountsAPI.mockRejectedValue(new Error('Interrupted batch response'))
  api.restoreAccountBackupAPI.mockResolvedValue(undefined)
  api.backupAccountsAPI.mockResolvedValue(undefined)
})
afterEach(() => {
  remoteRotationBusy.value = false; localStorage.clear(); refreshRotationState()
  vi.restoreAllMocks(); vi.unstubAllGlobals()
})

describe('manual key rotation recovery', () => {
  it('only creates a backup on explicit request and refuses to replace it while pending', async () => {
    await manualBackup()
    expect(api.backupAccountsAPI).toHaveBeenCalledOnce()
    await lockRotation()
    await expect(manualBackup()).rejects.toThrow()
    expect(api.backupAccountsAPI).toHaveBeenCalledOnce()
    expect(api.restoreAccountBackupAPI).not.toHaveBeenCalled()
  })

  it('restores legacy null-IV data, checks complete backup equality, selects the old key, then unlocks', async () => {
    localStorage.setItem('PMS_CACHED_ACCOUNTS', 'stale ciphertext')
    store.aeskey = newKey
    api.getAllAccAPI.mockResolvedValue([{ id: 1, acc: 'historical', pin: 'historical', IVacc: null, IVpin: null, keyhash: null }])
    const events: string[] = []
    api.restoreAccountBackupAPI.mockImplementation(async () => { events.push('restore') })
    api.checkAccountBackupAPI.mockImplementation(async () => { events.push('check-full-backup'); return true })
    api.setRotationLockAPI.mockImplementation(async (locked: boolean) => {
      expect(locked).toBe(false)
      expect(store.aeskey).toBe(oldKey)
      expect(localStorage.getItem('PMS_AESKEY_SELECTED')).toBe('0')
      events.push('unlock'); return false
    })
    await restoreRotation(oldKey)
    expect(events).toEqual(['restore', 'check-full-backup', 'unlock'])
    expect(api.rotateAccountsAPI).not.toHaveBeenCalled()
    expect(api.backupAccountsAPI).not.toHaveBeenCalled()
    expect(api.getAllAccAPI).not.toHaveBeenCalled()
    expect(localStorage.getItem('PMS_CACHED_ACCOUNTS')).toBeNull()
    expect(localStorage.getItem(journal)).toBeNull()
    expect(remoteRotationPending.value).toBe(false)
    expect(rotationState.phase).toBe('completed')
  })

  it('retains restoration progress after a lost unlock response and verifies without restoring again', async () => {
    api.setRotationLockAPI.mockRejectedValueOnce(new Error('Unlock response lost'))
    await expect(restoreRotation(oldKey)).rejects.toThrow()
    expect(JSON.parse(localStorage.getItem(journal)!).stage).toBe('restored')
    expect(remoteRotationPending.value).toBe(true)
    refreshRotationState()
    expect(rotationState.session?.stage).toBe('restored')
    api.setRotationLockAPI.mockImplementation(async (locked: boolean) => locked)
    await restoreRotation(oldKey)
    expect(api.restoreAccountBackupAPI).toHaveBeenCalledOnce()
    expect(api.checkAccountBackupAPI).toHaveBeenCalledTimes(2)
    expect(localStorage.getItem(journal)).toBeNull()
  })

  it('keeps edits blocked on unconfirmed restore, and never uses plain unlock to bypass verification', async () => {
    api.restoreAccountBackupAPI.mockRejectedValue(new Error('Restore result unknown'))
    await expect(restoreRotation(oldKey)).rejects.toThrow()
    refreshRotationState()
    expect(remoteRotationPending.value).toBe(true)
    await expect(unlockRotation()).rejects.toThrow()
    expect(api.setRotationLockAPI).not.toHaveBeenCalled()
    expect(api.backupAccountsAPI).not.toHaveBeenCalled()
  })

  it('does not unlock or select a key if restored contents differ from the backup', async () => {
    store.aeskey = newKey
    api.checkAccountBackupAPI.mockResolvedValue(false)
    await expect(restoreRotation(oldKey)).rejects.toThrow()
    expect(api.setRotationLockAPI).not.toHaveBeenCalled()
    expect(store.aeskey).toBe(newKey)
    expect(remoteRotationPending.value).toBe(true)
    expect(JSON.parse(localStorage.getItem(journal)!).stage).toBe('restored')
  })

  it('preserves an uncertain lock across restart, and allows ending preparation before any batch', async () => {
    api.setRotationLockAPI.mockRejectedValueOnce(new Error('Lock response lost'))
    await expect(lockRotation()).rejects.toThrow()
    expect(JSON.parse(localStorage.getItem(journal)!).lock).toBe('unknown')
    refreshRotationState()
    expect(remoteRotationPending.value).toBe(true)
    await unlockRotation()
    expect(api.setRotationLockAPI.mock.calls).toEqual([[true], [false]])
    expect(api.rotateAccountsAPI).not.toHaveBeenCalled()
    expect(api.restoreAccountBackupAPI).not.toHaveBeenCalled()
    expect(localStorage.getItem(journal)).toBeNull()
  })

  it('does not unlock partially submitted target data without reconciliation', async () => {
    await expect(startRotation(oldKey, newKey)).rejects.toThrow()
    await expect(unlockRotation()).rejects.toThrow()
    expect(api.setRotationLockAPI.mock.calls).toEqual([[true]])
    expect(api.getAllAccAPI).toHaveBeenCalledTimes(3)
    expect(remoteRotationPending.value).toBe(true)
  })

  it('loads server-specific journals without automatically sending or restoring on mount', async () => {
    await expect(startRotation(oldKey, newKey)).rejects.toThrow()
    const calls = api.rotateAccountsAPI.mock.calls.length
    store.apiBaseUrl = 'https://other.fixture.invalid'
    refreshRotationState()
    expect(remoteRotationPending.value).toBe(false)
    expect(rotationState.session).toBeNull()
    store.apiBaseUrl = server + '/'
    refreshRotationState()
    expect(remoteRotationPending.value).toBe(true)
    expect(rotationState.session?.scope).toBe(server)
    expect(api.rotateAccountsAPI).toHaveBeenCalledTimes(calls)
    expect(api.restoreAccountBackupAPI).not.toHaveBeenCalled()
  })

  it('recovers a damaged journal only through explicit manual restore', async () => {
    localStorage.setItem(journal, '{broken')
    refreshRotationState()
    expect(remoteRotationPending.value).toBe(true)
    expect(rotationState.session).toBeNull()
    await expect(unlockRotation()).rejects.toThrow()
    expect(api.restoreAccountBackupAPI).not.toHaveBeenCalled()
    await restoreRotation(oldKey)
    expect(api.restoreAccountBackupAPI).toHaveBeenCalledOnce()
    expect(remoteRotationPending.value).toBe(false)
  })
})
