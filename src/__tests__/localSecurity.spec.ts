import { encryptedFields } from './helpers/accountFixtures'
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { accountEncryptionKey, DATA_MODE_KEY, dataMode, installDataModeStorageListener, localDataLoading, refreshLocalWorkspace } from '@/dataMode'
import { addLocalAccount, createActiveKeyVault, exportLocalVaultSnapshot, installLocalVaultStorageListener, listLocalAccounts, localVaultReadError, localVaultUnreadableCount, lockLocalVault } from '@/lib/localVault'
import { changeDataMode, importLocalWorkspaceBackup } from '@/localSecurity'
import { verifyDataModeSwitch, SystemVerificationCancelledError } from '@/lib/systemVerification'
import { decrypt } from '@/stores/decode'
import { store } from '@/stores/storeAuth'
import { setLanguage } from '@/preferences'

vi.mock('@/lib/systemVerification', () => ({
  verifyDataModeSwitch: vi.fn(),
  SystemVerificationCancelledError: class extends Error {},
}))
const keyA = '0123456789abcdef'
const keyB = 'fedcba9876543210'
const vaultKey = 'PMS_LOCAL_VAULT_V1'

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  vi.clearAllMocks()
  dataMode.value = 'remote'
  localStorage.clear()
  lockLocalVault()
  store.aeskey = keyA
  localDataLoading.value = false
  setLanguage('en')
  vi.mocked(verifyDataModeSwitch).mockResolvedValue(undefined)
})
afterEach(() => {
  dataMode.value = 'remote'
  lockLocalVault()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function chooseKey(key: string | null) {
  store.aeskey = key
  await vi.waitFor(() => expect(localDataLoading.value).toBe(false))
}

describe('verified data modes with automatic per-record decryption', () => {
  it('does not change mode, read accounts or create a local vault before system verification succeeds', async () => {
    let verified!: () => void
    vi.mocked(verifyDataModeSwitch).mockImplementationOnce(() => new Promise<void>(resolve => { verified = resolve }))
    const changing = changeDataMode('local')
    expect(dataMode.value).toBe('remote')
    expect(localStorage.getItem(DATA_MODE_KEY)).toBeNull()
    expect(localStorage.getItem(vaultKey)).toBeNull()
    verified()
    await changing
    expect(dataMode.value).toBe('local')
    expect(JSON.parse(localStorage.getItem(vaultKey)!).version).toBe(3)
    expect(listLocalAccounts()).toEqual([])
    expect(verifyDataModeSwitch).toHaveBeenCalledOnce()
  })

  it('keeps the old mode and all local ciphertext when either direction is cancelled or unavailable', async () => {
    vi.mocked(verifyDataModeSwitch).mockRejectedValueOnce(new SystemVerificationCancelledError())
    await expect(changeDataMode('local')).rejects.toThrow()
    expect(dataMode.value).toBe('remote')
    expect(localStorage.getItem(vaultKey)).toBeNull()
    await changeDataMode('local')
    await addLocalAccount({ web: 'Keep local account', ...encryptedFields({ pin: 'secret' }, keyA) })
    const ciphertext = exportLocalVaultSnapshot()
    vi.mocked(verifyDataModeSwitch).mockRejectedValueOnce(new Error('System unavailable'))
    await expect(changeDataMode('remote')).rejects.toThrow('System unavailable')
    expect(dataMode.value).toBe('local')
    expect(localStorage.getItem(DATA_MODE_KEY)).toBe('local')
    expect(exportLocalVaultSnapshot()).toBe(ciphertext)
    expect(listLocalAccounts()[0].web).toBe('Keep local account')
  })

  it('does not prompt for the same mode or allow two mode changes to share one proof', async () => {
    await changeDataMode('remote')
    expect(verifyDataModeSwitch).not.toHaveBeenCalled()
    let verified!: () => void
    vi.mocked(verifyDataModeSwitch).mockImplementationOnce(() => new Promise<void>(resolve => { verified = resolve }))
    const first = changeDataMode('local')
    await expect(changeDataMode('local')).rejects.toThrow()
    verified()
    await first
    expect(verifyDataModeSwitch).toHaveBeenCalledOnce()
  })

  it('switches AES keys without extra verification or a vault lock, and preserves records encrypted by other keys', async () => {
    await changeDataMode('local')
    const idA = await addLocalAccount({ web: 'Account A', ...encryptedFields({ pin: 'secret A' }, keyA) })
    const recordA = JSON.parse(exportLocalVaultSnapshot()).records[0]
    await chooseKey(keyB)
    expect(accountEncryptionKey.value).toBe(keyB)
    expect(listLocalAccounts()[0]).toMatchObject({ id: idA, decryptionFailed: true })
    expect(localVaultUnreadableCount.value).toBe(1)
    const idB = await addLocalAccount({ web: 'Account B', ...encryptedFields({ pin: 'secret B' }, keyB) })
    expect(JSON.parse(exportLocalVaultSnapshot()).records[0]).toEqual(recordA)
    expect(decrypt(listLocalAccounts()[1].pin!, keyB, listLocalAccounts()[1].IVpin)).toBe('secret B')
    await chooseKey(keyA)
    expect(decrypt(listLocalAccounts()[0].pin!, keyA, listLocalAccounts()[0].IVpin)).toBe('secret A')
    expect(listLocalAccounts()[1]).toMatchObject({ id: idB, decryptionFailed: true })
    expect(verifyDataModeSwitch).toHaveBeenCalledOnce()
    expect(localVaultReadError.value).toBe('')
  })

  it('can export preserved ciphertext and keep unreadable placeholders when no AES key is selected', async () => {
    await changeDataMode('local')
    await addLocalAccount({ web: 'Preserve secret name', ...encryptedFields({ pin: 'secret' }, keyA) })
    const ciphertext = exportLocalVaultSnapshot()
    await chooseKey(null)
    expect(accountEncryptionKey.value).toBeNull()
    expect(listLocalAccounts()[0].decryptionFailed).toBe(true)
    expect(localVaultReadError.value).toBe('')
    expect(exportLocalVaultSnapshot()).toBe(ciphertext)
  })

  it('imports into an existing vault, preserves other-key records, skips duplicates and never changes modes', async () => {
    await changeDataMode('local')
    await addLocalAccount({ web: 'Imported record', ...encryptedFields({ pin: 'imported secret' }, keyA) })
    const backup = exportLocalVaultSnapshot()
    await changeDataMode('remote')
    lockLocalVault()
    localStorage.removeItem(vaultKey)
    store.aeskey = keyB
    await refreshLocalWorkspace()
    await addLocalAccount({ web: 'Existing record', ...encryptedFields({ pin: 'existing secret' }, keyB) })
    lockLocalVault() // Import is also available before the local mode has loaded.
    const imported = await importLocalWorkspaceBackup({ contents: backup })
    expect(imported).toEqual({ imported: 1, skipped: 0 })
    expect(dataMode.value).toBe('remote')
    expect(verifyDataModeSwitch).toHaveBeenCalledTimes(2)
    expect(await importLocalWorkspaceBackup({ contents: backup })).toEqual({ imported: 0, skipped: 1 })
    await changeDataMode('local')
    expect(listLocalAccounts()).toHaveLength(2)
    expect(listLocalAccounts()[0].web).toBe('Existing record')
    expect(listLocalAccounts()[1].decryptionFailed).toBe(true)
    await chooseKey(keyA)
    expect(listLocalAccounts()[0].decryptionFailed).toBe(true)
    expect(decrypt(listLocalAccounts()[1].pin!, keyA, listLocalAccounts()[1].IVpin)).toBe('imported secret')
  })

  it('preserves existing data and the current mode when an imported file is invalid', async () => {
    await changeDataMode('local')
    await addLocalAccount({ web: 'Existing record' })
    const previous = exportLocalVaultSnapshot()
    await expect(importLocalWorkspaceBackup({ contents: '{"format":"invalid"}' })).rejects.toThrow()
    expect(exportLocalVaultSnapshot()).toBe(previous)
    expect(dataMode.value).toBe('local')
  })

  it('automatically reloads changes from another window without an unlock step or extra verification', async () => {
    await changeDataMode('local')
    await addLocalAccount({ web: 'Original record', ...encryptedFields({ pin: 'original secret' }, keyA) })
    const original = exportLocalVaultSnapshot()
    await addLocalAccount({ web: 'Other window record', ...encryptedFields({ pin: 'shared secret' }, keyA) })
    const updated = exportLocalVaultSnapshot()
    localStorage.setItem(vaultKey, original)
    await refreshLocalWorkspace()
    expect(listLocalAccounts()).toHaveLength(1)
    // Match startup registration order: discard the old session, then reload.
    const stopVault = installLocalVaultStorageListener()
    const stopMode = installDataModeStorageListener()
    try {
      localStorage.setItem(vaultKey, updated)
      window.dispatchEvent(new StorageEvent('storage', { key: vaultKey, storageArea: localStorage }))
      await vi.waitFor(() => {
        expect(localDataLoading.value).toBe(false)
        expect(listLocalAccounts()).toHaveLength(2)
        expect(listLocalAccounts()[1].web).toBe('Other window record')
      })
      expect(localVaultReadError.value).toBe('')
      expect(verifyDataModeSwitch).toHaveBeenCalledOnce()
    } finally { stopMode(); stopVault() }
  })

  it('automatically converts the previous AES-key vault after successful decryption', async () => {
    await createActiveKeyVault(keyA)
    const id = await addLocalAccount({ web: 'Previous version', ...encryptedFields({ pin: 'legacy secret' }, keyA) })
    lockLocalVault()
    await changeDataMode('local')
    expect(JSON.parse(exportLocalVaultSnapshot()).version).toBe(3)
    expect(listLocalAccounts()[0].id).toBe(id)
    expect(decrypt(listLocalAccounts()[0].pin!, keyA, listLocalAccounts()[0].IVpin)).toBe('legacy secret')
  })

  it('rejects a stale mode-switch proof when the selected AES key changes while the prompt is open', async () => {
    let verified!: () => void
    vi.mocked(verifyDataModeSwitch).mockImplementationOnce(() => new Promise<void>(resolve => { verified = resolve }))
    const changing = changeDataMode('local')
    const rejected = expect(changing).rejects.toThrow('data source')
    store.aeskey = keyB
    verified()
    await rejected
    expect(dataMode.value).toBe('remote')
    expect(localStorage.getItem(vaultKey)).toBeNull()
  })
})
