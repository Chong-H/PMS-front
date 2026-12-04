import { createCipheriv, randomBytes, webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  addLocalAccount, createActiveKeyVault, createLocalVault, deleteLocalAccount, exportLocalVault, exportLocalVaultWithPassword, hasActiveKeyLocalVault, hasLocalVault,
  importActiveKeyLocalVault, importLocalVault, installLocalVaultStorageListener, listLocalAccounts, localVaultFieldKey, migrateLocalVaultToActiveKey,
  localVaultUnlocked, lockLocalVault, rekeyLocalVaultSession, rotateLocalAccounts, unlockActiveKeyVault, unlockLocalVault, updateLocalAccount,
  exportLocalVaultSnapshot, hasRecordLocalVault, loadLocalVaultWithActiveKey, localVaultReadError,
  localVaultUnreadableCount, mergeLocalVaultBackup, migrateLocalVaultToRecordVault,
} from '@/lib/localVault'
import { decrypt } from '@/stores/decode'
import { encryptedFields } from './helpers/accountFixtures'
import type { AccountDto } from '@/pojo/AccountDto'

const password = 'local master password with spaces'
const storageKey = 'PMS_LOCAL_VAULT_V1'
const activeAesKey = '0123456789abcdef0123456789abcdef'
const otherAesKey = 'fedcba9876543210fedcba9876543210'

function readField(account: Partial<AccountDto>, field: 'acc' | 'pin', key: string) {
  return decrypt(account[field]!, key, account[field === 'acc' ? 'IVacc' : 'IVpin'])
}

function legacyCbcFields(fields: Partial<Record<'acc' | 'pin', string>>, key: string): Partial<AccountDto> {
  const result: Partial<AccountDto> = {}
  for (const field of ['acc', 'pin'] as const) {
    if (fields[field] === undefined) continue
    const iv = randomBytes(16)
    const cipher = createCipheriv(`aes-${Buffer.byteLength(key, 'utf8') * 8}-cbc`, Buffer.from(key, 'utf8'), iv)
    result[field] = Buffer.concat([cipher.update(fields[field]!, 'utf8'), cipher.final()]).toString('base64')
    result[field === 'acc' ? 'IVacc' : 'IVpin'] = iv.toString('base64')
  }
  return result
}

async function inspectPayload(serialized: string, secret: string) {
  const { iv, ciphertext, ...metadata } = JSON.parse(serialized)
  const bytes = (value: string) => Uint8Array.from(atob(value), char => char.charCodeAt(0))
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), 'PBKDF2', false, ['deriveKey'])
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', iterations: 600000, salt: bytes(metadata.salt) },
    material, { name: 'AES-GCM', length: 256 }, false, ['decrypt'])
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(iv),
    additionalData: new TextEncoder().encode(JSON.stringify(metadata)), tagLength: 128 }, key, bytes(ciphertext))
  return JSON.parse(new TextDecoder().decode(plaintext))
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  lockLocalVault()
  localStorage.clear()
})

afterEach(() => {
  lockLocalVault()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('encrypted local vault', () => {
  it('stores all fields and field keys inside authenticated ciphertext, requiring the password after locking', async () => {
    await createLocalVault(password)
    const fieldKey = localVaultFieldKey.value!
    const id = await addLocalAccount({ web: 'Private bank website', ...encryptedFields({acc: 'private login'}, fieldKey),
      ...encryptedFields({pin: 'private pin'}, fieldKey), description: 'Confidential note', classify: 'Private category' })
    const backup = exportLocalVault()
    expect(hasLocalVault()).toBe(true)
    for (const secret of [password, fieldKey, 'Private bank website', 'private login', 'private pin', 'Confidential note', 'Private category']) {
      expect(backup).not.toContain(secret)
    }
    expect(JSON.parse(backup)).toMatchObject({ format: 'PassEPEE.local-vault', version: 1,
      kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: 600000 } })
    expect(localStorage.length).toBe(1)
    lockLocalVault()
    expect(localVaultUnlocked.value).toBe(false)
    expect(localVaultFieldKey.value).toBeNull()
    expect(() => listLocalAccounts()).toThrow()
    expect(() => exportLocalVault()).toThrow()
    await unlockLocalVault(password)
    expect(localVaultFieldKey.value).toBe(fieldKey)
    const account = listLocalAccounts()[0]!
    expect(account.id).toBe(id)
    expect(readField(account, 'acc', fieldKey)).toBe('private login')
    expect(readField(account, 'pin', fieldKey)).toBe('private pin')
    const changed = listLocalAccounts()
    changed[0]!.web = 'Mutated outside the vault'
    expect(listLocalAccounts()[0]!.web).toBe('Private bank website')
  })

  it('never overwrites an existing, corrupt, or wrong-password vault', async () => {
    await expect(createLocalVault('short')).rejects.toThrow()
    expect(hasLocalVault()).toBe(false)
    await createLocalVault(password)
    const backup = exportLocalVault()
    await expect(createLocalVault('another long password')).rejects.toThrow()
    await expect(unlockLocalVault('incorrect password')).rejects.toThrow()
    expect(localVaultUnlocked.value).toBe(false)
    expect(localStorage.getItem(storageKey)).toBe(backup)
    localStorage.setItem(storageKey, '{damaged')
    await expect(unlockLocalVault(password)).rejects.toThrow()
    await expect(createLocalVault(password)).rejects.toThrow()
    expect(localStorage.getItem(storageKey)).toBe('{damaged')
  })

  it('rejects authenticated ciphertext and metadata tampering', async () => {
    await createLocalVault(password)
    const original = exportLocalVault()
    const ciphertextChanged = JSON.parse(original)
    const binary = atob(ciphertextChanged.ciphertext)
    ciphertextChanged.ciphertext = btoa(String.fromCharCode(binary.charCodeAt(0) ^ 1) + binary.slice(1))
    localStorage.setItem(storageKey, JSON.stringify(ciphertextChanged))
    await expect(unlockLocalVault(password)).rejects.toThrow()
    expect(localVaultFieldKey.value).toBeNull()
    const metadataChanged = JSON.parse(original)
    metadataChanged.kdf.iterations = 1
    localStorage.setItem(storageKey, JSON.stringify(metadataChanged))
    await expect(unlockLocalVault(password)).rejects.toThrow()
    expect(localVaultUnlocked.value).toBe(false)
  })

  it('persists CRUD and rotation atomically, with monotonic IDs and fresh IVs', async () => {
    await createLocalVault(password)
    const firstIv = JSON.parse(exportLocalVault()).iv
    const fieldKey = localVaultFieldKey.value!
    const first = await addLocalAccount({ web: 'First', ...encryptedFields({ acc: 'account', pin: 'pin' }, fieldKey) })
    const second = await addLocalAccount({ web: 'Second', classify: 'Work' })
    await updateLocalAccount({ id: first, description: 'Updated note' })
    const rotated = encryptedFields({ acc: 'rotated account', pin: 'rotated pin' }, fieldKey)
    await rotateLocalAccounts([{ id: first, ...rotated }])
    const beforeFailure = exportLocalVault()
    await expect(rotateLocalAccounts([{ id: first, ...encryptedFields({ acc: 'should not persist', pin: 'x' }, fieldKey) },
      { id: 999, ...encryptedFields({ acc: 'missing', pin: 'x' }, fieldKey) }])).rejects.toThrow()
    expect(exportLocalVault()).toBe(beforeFailure)
    await deleteLocalAccount(second)
    const third = await addLocalAccount({ web: 'Third' })
    expect(third).toBeGreaterThan(second)
    expect(JSON.parse(exportLocalVault()).iv).not.toBe(firstIv)
    lockLocalVault()
    await unlockLocalVault(password)
    expect(listLocalAccounts()).toEqual([
      { id: first, web: 'First', ...rotated, description: 'Updated note', classify: null },
      { id: third, web: 'Third', acc: null, pin: null, description: null, classify: null },
    ])
  })

  it('serializes simultaneous writes without losing accounts', async () => {
    await createLocalVault(password)
    const ids = await Promise.all(Array.from({ length: 12 }, (_, index) => addLocalAccount({ web: `Account ${index}` })))
    expect(new Set(ids).size).toBe(12)
    lockLocalVault()
    await unlockLocalVault(password)
    expect(listLocalAccounts().map(account => account.web)).toEqual(Array.from({ length: 12 }, (_, index) => `Account ${index}`))
  })

  it('keeps the previous in-memory and persisted data if disk storage fails, and allows a retry', async () => {
    await createLocalVault(password)
    const first = await addLocalAccount({ web: 'Saved account' })
    const backup = exportLocalVault()
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError') })
    await expect(updateLocalAccount({ id: first, web: 'Lost update' })).rejects.toThrow()
    expect(listLocalAccounts()[0]!.web).toBe('Saved account')
    expect(exportLocalVault()).toBe(backup)
    set.mockRestore()
    await updateLocalAccount({ id: first, web: 'Retry saved' })
    expect(listLocalAccounts()[0]!.web).toBe('Retry saved')
  })

  it('does not resurrect keys or create files when locked during a pending unlock or creation', async () => {
    const creating = createLocalVault(password)
    lockLocalVault()
    await expect(creating).rejects.toThrow()
    expect(hasLocalVault()).toBe(false)
    await createLocalVault(password)
    lockLocalVault()
    const unlocking = unlockLocalVault(password)
    lockLocalVault()
    await expect(unlocking).rejects.toThrow()
    expect(localVaultUnlocked.value).toBe(false)
    expect(localVaultFieldKey.value).toBeNull()
  })

  it('does not save queued writes after locking', async () => {
    await createLocalVault(password)
    const backup = exportLocalVault()
    const adding = addLocalAccount({ web: 'Must not be saved' })
    lockLocalVault()
    await expect(adding).rejects.toThrow()
    expect(localStorage.getItem(storageKey)).toBe(backup)
  })

  it('does not save or resurrect keys if locked while encryption is in flight', async () => {
    await createLocalVault(password)
    const backup = exportLocalVault()
    const realEncrypt = webcrypto.subtle.encrypt.bind(webcrypto.subtle)
    let continueWrite: (() => void) | undefined
    vi.spyOn(webcrypto.subtle, 'encrypt').mockImplementationOnce(async (...args) => {
      const result = await realEncrypt(...args)
      await new Promise<void>(resolve => { continueWrite = resolve })
      return result
    })
    const adding = addLocalAccount({ web: 'Must not be saved' })
    await vi.waitFor(() => expect(continueWrite).toBeTypeOf('function'))
    lockLocalVault()
    continueWrite!()
    await expect(adding).rejects.toThrow()
    expect(localVaultFieldKey.value).toBeNull()
    expect(localStorage.getItem(storageKey)).toBe(backup)
  })

  it('rejects stale writes rather than overwriting another tab’s newly saved vault', async () => {
    await createLocalVault(password)
    const backup = exportLocalVault()
    const realEncrypt = webcrypto.subtle.encrypt.bind(webcrypto.subtle)
    let continueWrite: (() => void) | undefined
    vi.spyOn(webcrypto.subtle, 'encrypt').mockImplementationOnce(async (...args) => {
      const result = await realEncrypt(...args)
      await new Promise<void>(resolve => { continueWrite = resolve })
      return result
    })
    const adding = addLocalAccount({ web: 'Stale addition' })
    await vi.waitFor(() => expect(continueWrite).toBeTypeOf('function'))
    const external = JSON.stringify({ ...JSON.parse(backup), externalChange: true })
    localStorage.setItem(storageKey, external)
    continueWrite!()
    await expect(adding).rejects.toThrow()
    expect(localStorage.getItem(storageKey)).toBe(external)
    expect(localVaultUnlocked.value).toBe(false)
  })

  it('restores an encrypted export only on an empty device and validates before saving', async () => {
    await createLocalVault(password)
    await addLocalAccount({ web: 'Backup account' })
    const backup = exportLocalVault()
    await expect(importLocalVault(backup, password)).rejects.toThrow()
    expect(exportLocalVault()).toBe(backup)
    lockLocalVault()
    localStorage.clear()
    await expect(importLocalVault(backup, 'incorrect password')).rejects.toThrow()
    expect(hasLocalVault()).toBe(false)
    await importLocalVault(backup, password)
    expect(localVaultUnlocked.value).toBe(true)
    expect(listLocalAccounts()[0]!.web).toBe('Backup account')
    expect(exportLocalVault()).toBe(backup)
  })

  it('locks if another tab edits or clears the persisted vault', async () => {
    await createLocalVault(password)
    const dispose = installLocalVaultStorageListener()
    try {
      window.dispatchEvent(new StorageEvent('storage', { key: storageKey, storageArea: localStorage }))
      expect(localVaultUnlocked.value).toBe(false)
      await unlockLocalVault(password)
      localStorage.setItem(storageKey, 'unexpected replacement')
      expect(() => listLocalAccounts()).toThrow()
      expect(localVaultUnlocked.value).toBe(false)
    } finally {
      dispose()
    }
  })

  it('rekeys a legacy v1 vault without changing accounts, field keys, or the ID sequence', async () => {
    await createLocalVault(password)
    const fieldKey = localVaultFieldKey.value!
    const first = await addLocalAccount({ web: 'Before rekey', ...encryptedFields({acc: 'username'}, fieldKey), ...encryptedFields({pin: 'pin'}, fieldKey) })
    const legacy = exportLocalVault()
    const newSecret = 'profile_secret_that_is_random_in_production'
    const before = listLocalAccounts()
    await rekeyLocalVaultSession(newSecret)
    const rekeyed = exportLocalVault()
    expect(rekeyed).not.toBe(legacy)
    expect(JSON.parse(rekeyed).version).toBe(1)
    expect(JSON.parse(rekeyed).salt).not.toBe(JSON.parse(legacy).salt)
    expect(localVaultFieldKey.value).toBe(fieldKey)
    expect(listLocalAccounts()).toEqual(before)
    expect(localVaultUnlocked.value).toBe(true)
    lockLocalVault()
    await expect(unlockLocalVault(password)).rejects.toThrow()
    await unlockLocalVault(newSecret)
    expect(listLocalAccounts()).toEqual(before)
    expect(readField(listLocalAccounts()[0]!, 'acc', fieldKey)).toBe('username')
    expect(await addLocalAccount({ web: 'After rekey' })).toBe(first + 1)
  })

  it('serializes rekey and backup with CRUD, producing a portable backup without changing the device vault', async () => {
    await createLocalVault(password)
    const fieldKey = localVaultFieldKey.value
    const newSecret = 'random-profile-secret-for-device'
    const backupPassword = 'a memorable backup password'
    const first = addLocalAccount({ web: 'Before queued rekey' })
    const rekey = rekeyLocalVaultSession(newSecret)
    const second = addLocalAccount({ web: 'After queued rekey' })
    const backup = exportLocalVaultWithPassword(backupPassword)
    await Promise.all([first, rekey, second])
    const serializedBackup = await backup
    const deviceVault = exportLocalVault()
    const data = listLocalAccounts()
    expect(exportLocalVault()).toBe(deviceVault)
    expect(localVaultFieldKey.value).toBe(fieldKey)
    expect(data.map(account => account.web)).toEqual(['Before queued rekey', 'After queued rekey'])
    expect(serializedBackup).not.toBe(deviceVault)
    expect(serializedBackup).not.toContain(backupPassword)
    expect(JSON.parse(serializedBackup)).toMatchObject({ format: 'PassEPEE.local-vault', version: 1 })
    lockLocalVault()
    await unlockLocalVault(newSecret)
    expect(exportLocalVault()).toBe(deviceVault)
    lockLocalVault()
    localStorage.clear()
    await expect(importLocalVault(serializedBackup, newSecret)).rejects.toThrow()
    await importLocalVault(serializedBackup, backupPassword)
    expect(listLocalAccounts()).toEqual(data)
    expect(localVaultFieldKey.value).toBe(fieldKey)
  })

  it('leaves the previous device key and payload intact on failed rekey writes', async () => {
    await createLocalVault(password)
    await addLocalAccount({ web: 'Must survive failed rekey' })
    const original = exportLocalVault()
    const fieldKey = localVaultFieldKey.value
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError') })
    await expect(rekeyLocalVaultSession('new secret that must not persist')).rejects.toThrow()
    expect(exportLocalVault()).toBe(original)
    expect(localVaultFieldKey.value).toBe(fieldKey)
    set.mockRestore()
    lockLocalVault()
    await unlockLocalVault(password)
    expect(listLocalAccounts()[0]!.web).toBe('Must survive failed rekey')
  })

  it.each(['rekey', 'backup'] as const)('rejects %s if locked while deriving the replacement key', async operation => {
    await createLocalVault(password)
    const original = exportLocalVault()
    const realDerive = webcrypto.subtle.deriveKey.bind(webcrypto.subtle)
    let continueDerivation: (() => void) | undefined
    vi.spyOn(webcrypto.subtle, 'deriveKey').mockImplementationOnce(async (...args) => {
      const result = await realDerive(...args)
      await new Promise<void>(resolve => { continueDerivation = resolve })
      return result
    })
    const pending = operation === 'rekey'
      ? rekeyLocalVaultSession('new local profile secret')
      : exportLocalVaultWithPassword('new portable backup password')
    await vi.waitFor(() => expect(continueDerivation).toBeTypeOf('function'))
    lockLocalVault()
    continueDerivation!()
    await expect(pending).rejects.toThrow()
    expect(localStorage.getItem(storageKey)).toBe(original)
    expect(localVaultUnlocked.value).toBe(false)
    expect(localVaultFieldKey.value).toBeNull()
  })

  it('rejects rekey when another window changes the vault during key derivation', async () => {
    await createLocalVault(password)
    const original = exportLocalVault()
    const realDerive = webcrypto.subtle.deriveKey.bind(webcrypto.subtle)
    let continueDerivation: (() => void) | undefined
    vi.spyOn(webcrypto.subtle, 'deriveKey').mockImplementationOnce(async (...args) => {
      const result = await realDerive(...args)
      await new Promise<void>(resolve => { continueDerivation = resolve })
      return result
    })
    const pending = rekeyLocalVaultSession('new local profile secret')
    await vi.waitFor(() => expect(continueDerivation).toBeTypeOf('function'))
    const changed = JSON.stringify({ ...JSON.parse(original), externalChange: true })
    localStorage.setItem(storageKey, changed)
    continueDerivation!()
    await expect(pending).rejects.toThrow()
    expect(localStorage.getItem(storageKey)).toBe(changed)
    expect(localVaultUnlocked.value).toBe(false)
  })

  it('rejects short replacement secrets and backup passwords without changing the active session', async () => {
    await createLocalVault(password)
    const original = exportLocalVault()
    await expect(rekeyLocalVaultSession('short')).rejects.toThrow()
    await expect(exportLocalVaultWithPassword('short')).rejects.toThrow()
    expect(exportLocalVault()).toBe(original)
    expect(localVaultUnlocked.value).toBe(true)
    lockLocalVault()
    await expect(rekeyLocalVaultSession('a long enough new secret')).rejects.toThrow()
    await expect(exportLocalVaultWithPassword('a long enough backup password')).rejects.toThrow()
  })
})

describe('local vault using the active AES key', () => {
  it('rejects an unusable target key before empty creation, migration or restore can persist anything', async () => {
    const unusableKey = '123456789012345'
    await expect(createActiveKeyVault(unusableKey)).rejects.toThrow()
    expect(hasLocalVault()).toBe(false)
    await createLocalVault(password)
    const original = exportLocalVault()
    const fieldKey = localVaultFieldKey.value
    await expect(migrateLocalVaultToActiveKey(unusableKey)).rejects.toThrow()
    expect(exportLocalVault()).toBe(original)
    expect(localVaultFieldKey.value).toBe(fieldKey)
    lockLocalVault()
    localStorage.clear()
    await expect(importActiveKeyLocalVault(original, password, unusableKey)).rejects.toThrow()
    expect(hasLocalVault()).toBe(false)
  })

  it('retains the selected standard-length AES key and rejects unsupported key lengths', async () => {
    await expect(createActiveKeyVault('legacy-key-value1234')).rejects.toThrow()
    expect(hasLocalVault()).toBe(false)
    const existingKey = 'ABCDEFGHIJKLMNOPQRSTUVWX'
    await createActiveKeyVault(existingKey)
    await addLocalAccount({ ...encryptedFields({acc: 'Existing field'}, existingKey) })
    lockLocalVault()
    await unlockActiveKeyVault(existingKey)
    expect(readField(listLocalAccounts()[0], 'acc', existingKey)).toBe('Existing field')
    expect(localVaultFieldKey.value).toBe(existingKey)
  })

  it('encrypts the whole vault and account fields with the active key without persisting a separate field key', async () => {
    await createActiveKeyVault(activeAesKey)
    expect(localVaultFieldKey.value).toBe(activeAesKey)
    const id = await addLocalAccount({ web: 'Private website', ...encryptedFields({acc: 'current-key login'}, activeAesKey),
      ...encryptedFields({pin: '秘密 password'}, activeAesKey), description: 'Private note', classify: 'Private group' })
    const serialized = exportLocalVault()
    expect(JSON.parse(serialized)).toMatchObject({ version: 2, keySource: 'active-aes' })
    expect(hasActiveKeyLocalVault()).toBe(true)
    for (const secret of [activeAesKey, 'Private website', 'current-key login', '秘密 password', 'Private note', 'Private group']) {
      expect(serialized).not.toContain(secret)
    }
    const payload = await inspectPayload(serialized, activeAesKey)
    expect(payload).toEqual({ version: 2, nextId: id + 1, accounts: listLocalAccounts() })
    expect(payload).not.toHaveProperty('fieldKey')
    expect(JSON.stringify(payload)).not.toContain(activeAesKey)
    lockLocalVault()
    await expect(unlockLocalVault(activeAesKey)).rejects.toThrow()
    await expect(unlockActiveKeyVault(otherAesKey)).rejects.toThrow()
    expect(localVaultUnlocked.value).toBe(false)
    expect(localStorage.getItem(storageKey)).toBe(serialized)
    await unlockActiveKeyVault(activeAesKey)
    expect(readField(listLocalAccounts()[0], 'acc', activeAesKey)).toBe('current-key login')
    expect(listLocalAccounts()[0].id).toBe(id)
    expect(localVaultFieldKey.value).toBe(activeAesKey)
    await expect(rekeyLocalVaultSession(password)).rejects.toThrow()
    expect(exportLocalVault()).toBe(serialized)
  })

  it('migrates legacy fields atomically while preserving IDs, empty values, nulls, metadata and the ID sequence', async () => {
    await createLocalVault(password)
    const oldKey = localVaultFieldKey.value!
    const first = await addLocalAccount({ web: 'Legacy bank', ...legacyCbcFields({acc: '', pin: '旧密码'}, oldKey),
      description: 'Keep notes', classify: 'Keep category' })
    const removed = await addLocalAccount({ web: 'Deleted record' })
    await deleteLocalAccount(removed)
    const third = await addLocalAccount({ web: 'Third', acc: null, pin: null })
    const before = listLocalAccounts()
    const original = exportLocalVault()
    await migrateLocalVaultToActiveKey(activeAesKey)
    const after = listLocalAccounts()
    expect(after.map(account => account.id)).toEqual([first, third])
    expect(after[0]).toMatchObject({ id: first, web: 'Legacy bank', description: 'Keep notes', classify: 'Keep category' })
    expect(after[0].acc).toMatch(/^gcm:/)
    expect(after[0].pin).toMatch(/^gcm:/)
    expect(after[0].IVacc).not.toBe(before[0].IVacc)
    expect(after[0].IVpin).not.toBe(before[0].IVpin)
    expect(readField(after[0], 'acc', activeAesKey)).toBe('')
    expect(readField(after[0], 'pin', activeAesKey)).toBe('旧密码')
    expect(after[1]).toEqual(before[1])
    expect(localVaultFieldKey.value).toBe(activeAesKey)
    expect(hasActiveKeyLocalVault()).toBe(true)
    expect(exportLocalVault()).not.toBe(original)
    const data = await inspectPayload(exportLocalVault(), activeAesKey)
    expect(data).not.toHaveProperty('fieldKey')
    expect(JSON.stringify(data)).not.toContain(oldKey)
    lockLocalVault()
    await unlockActiveKeyVault(activeAesKey)
    expect(readField(listLocalAccounts()[0], 'pin', activeAesKey)).toBe('旧密码')
    expect(await addLocalAccount({ web: 'After migration' })).toBe(third + 1)
  })

  it.each(['malformed', 'wrong-key'] as const)('preserves the legacy vault when %s field ciphertext cannot be migrated', async mode => {
    await createLocalVault(password)
    const oldKey = localVaultFieldKey.value!
    const brokenPin = mode === 'malformed'
      ? { ...legacyCbcFields({ pin: 'valid before corruption' }, oldKey), pin: 'broken ciphertext' }
      : legacyCbcFields({ pin: 'different key' }, otherAesKey)
    await addLocalAccount({ ...legacyCbcFields({acc: 'valid account'}, oldKey), ...brokenPin })
    const original = exportLocalVault()
    const accounts = listLocalAccounts()
    await expect(migrateLocalVaultToActiveKey(activeAesKey)).rejects.toThrow()
    expect(exportLocalVault()).toBe(original)
    expect(listLocalAccounts()).toEqual(accounts)
    expect(localVaultFieldKey.value).toBe(oldKey)
    expect(hasActiveKeyLocalVault()).toBe(false)
  })

  it('retains the previous session and storage when a migration save fails', async () => {
    await createLocalVault(password)
    const oldKey = localVaultFieldKey.value!
    await addLocalAccount({ ...encryptedFields({acc: 'keep me'}, oldKey) })
    const original = exportLocalVault()
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError') })
    await expect(migrateLocalVaultToActiveKey(activeAesKey)).rejects.toThrow()
    expect(exportLocalVault()).toBe(original)
    expect(localVaultFieldKey.value).toBe(oldKey)
    set.mockRestore()
    await migrateLocalVaultToActiveKey(activeAesKey)
    expect(readField(listLocalAccounts()[0], 'acc', activeAesKey)).toBe('keep me')
  })

  it('does not save a migration or resurrect its key after locking during derivation', async () => {
    await createLocalVault(password)
    const original = exportLocalVault()
    const realDerive = webcrypto.subtle.deriveKey.bind(webcrypto.subtle)
    let resume: (() => void) | undefined
    vi.spyOn(webcrypto.subtle, 'deriveKey').mockImplementationOnce(async (...args) => {
      const result = await realDerive(...args)
      await new Promise<void>(resolve => { resume = resolve })
      return result
    })
    const migration = migrateLocalVaultToActiveKey(activeAesKey)
    await vi.waitFor(() => expect(resume).toBeTypeOf('function'))
    lockLocalVault()
    resume!()
    await expect(migration).rejects.toThrow()
    expect(localStorage.getItem(storageKey)).toBe(original)
    expect(localVaultFieldKey.value).toBeNull()
    expect(localVaultUnlocked.value).toBe(false)
  })

  it('makes a portable password backup without preserving the active key, then restores directly under another active key', async () => {
    await createActiveKeyVault(activeAesKey)
    const id = await addLocalAccount({ web: 'Portable record', ...encryptedFields({acc: 'portable login'}, activeAesKey), ...encryptedFields({pin: 'portable pin'}, activeAesKey) })
    const original = exportLocalVault()
    const backup = await exportLocalVaultWithPassword(password)
    const payload = await inspectPayload(backup, password)
    expect(payload.version).toBe(1)
    expect(payload.fieldKey).not.toBe(activeAesKey)
    expect(JSON.stringify(payload)).not.toContain(activeAesKey)
    expect(readField(payload.accounts[0], 'acc', payload.fieldKey)).toBe('portable login')
    expect(exportLocalVault()).toBe(original)
    expect(localVaultFieldKey.value).toBe(activeAesKey)
    lockLocalVault()
    localStorage.clear()
    await expect(importActiveKeyLocalVault(backup, 'wrong password', otherAesKey)).rejects.toThrow()
    expect(hasLocalVault()).toBe(false)
    await importActiveKeyLocalVault(backup, password, otherAesKey)
    expect(hasActiveKeyLocalVault()).toBe(true)
    expect(listLocalAccounts()[0].id).toBe(id)
    expect(readField(listLocalAccounts()[0], 'acc', otherAesKey)).toBe('portable login')
    expect(readField(listLocalAccounts()[0], 'pin', otherAesKey)).toBe('portable pin')
    expect(localVaultFieldKey.value).toBe(otherAesKey)
    lockLocalVault()
    await unlockActiveKeyVault(otherAesKey)
  })

  it('restores a raw v2 export using its original AES key and rejects overwrite or a damaged file', async () => {
    await createActiveKeyVault(activeAesKey)
    const id = await addLocalAccount({ ...encryptedFields({acc: 'raw backup login'}, activeAesKey) })
    const backup = exportLocalVault()
    await expect(importActiveKeyLocalVault(backup, activeAesKey, otherAesKey)).rejects.toThrow()
    expect(exportLocalVault()).toBe(backup)
    lockLocalVault()
    localStorage.clear()
    const damaged = JSON.parse(backup)
    damaged.keySource = 'device-secret'
    await expect(importActiveKeyLocalVault(JSON.stringify(damaged), activeAesKey, otherAesKey)).rejects.toThrow()
    expect(hasLocalVault()).toBe(false)
    await importActiveKeyLocalVault(backup, activeAesKey, otherAesKey)
    expect(listLocalAccounts()[0].id).toBe(id)
    expect(readField(listLocalAccounts()[0], 'acc', otherAesKey)).toBe('raw backup login')
    expect(localVaultFieldKey.value).toBe(otherAesKey)
  })

  it('does not persist a partially restored v1 backup when its field ciphertext is invalid', async () => {
    await createLocalVault(password)
    await addLocalAccount({ acc: 'damaged legacy account field', IVacc: randomBytes(16).toString('base64') })
    const backup = exportLocalVault()
    lockLocalVault()
    localStorage.clear()
    await expect(importActiveKeyLocalVault(backup, password, activeAesKey)).rejects.toThrow()
    expect(hasLocalVault()).toBe(false)
    expect(localVaultUnlocked.value).toBe(false)
    expect(localVaultFieldKey.value).toBeNull()
  })

  it('does not persist an active-key creation or restore interrupted by locking', async () => {
    const creating = createActiveKeyVault(activeAesKey)
    lockLocalVault()
    await expect(creating).rejects.toThrow()
    expect(hasLocalVault()).toBe(false)
    await createActiveKeyVault(activeAesKey)
    const backup = exportLocalVault()
    lockLocalVault()
    localStorage.clear()
    const restoring = importActiveKeyLocalVault(backup, activeAesKey, otherAesKey)
    lockLocalVault()
    await expect(restoring).rejects.toThrow()
    expect(hasLocalVault()).toBe(false)
    expect(localVaultFieldKey.value).toBeNull()
  })

  it('rejects field writes encrypted with an unrelated key without modifying the active-key vault', async () => {
    await createActiveKeyVault(activeAesKey)
    const id = await addLocalAccount({ ...encryptedFields({acc: 'correct account'}, activeAesKey) })
    const original = exportLocalVault()
    await expect(updateLocalAccount({ id, ...encryptedFields({acc: 'wrong-key update'}, otherAesKey) })).rejects.toThrow()
    expect(exportLocalVault()).toBe(original)
    expect(readField(listLocalAccounts()[0], 'acc', activeAesKey)).toBe('correct account')
    lockLocalVault()
    await unlockActiveKeyVault(activeAesKey)
  })
})

describe('local records read directly with the current AES key', () => {
  it('imports from outside the local workspace without creating a vault for an invalid backup', async () => {
    await expect(mergeLocalVaultBackup('{invalid backup', undefined, activeAesKey)).rejects.toThrow()
    expect(hasLocalVault()).toBe(false)
    expect(localVaultUnlocked.value).toBe(false)
    await loadLocalVaultWithActiveKey(otherAesKey)
    await addLocalAccount({ web: 'B portable record', ...encryptedFields({acc: 'B portable login'}, otherAesKey) })
    const backup = exportLocalVaultSnapshot()
    lockLocalVault(); localStorage.clear()
    const save = vi.spyOn(Storage.prototype, 'setItem')
    expect(await mergeLocalVaultBackup(backup, undefined, activeAesKey)).toEqual({ added: 1, skipped: 0 })
    expect(save).toHaveBeenCalledTimes(1)
    expect(localVaultUnreadableCount.value).toBe(1)
    const imported = exportLocalVaultSnapshot()
    lockLocalVault()
    expect(await mergeLocalVaultBackup(backup, undefined, activeAesKey)).toEqual({ added: 0, skipped: 1 })
    expect(exportLocalVaultSnapshot()).toBe(imported)
    await loadLocalVaultWithActiveKey(otherAesKey)
    expect(readField(listLocalAccounts()[0], 'acc', otherAesKey)).toBe('B portable login')
  })

  it('merges into an unopened v2 target with one save and preserves its records if the target key is wrong', async () => {
    await loadLocalVaultWithActiveKey(otherAesKey)
    await addLocalAccount({ web: 'Source B', ...encryptedFields({acc: 'B login'}, otherAesKey) })
    const backup = exportLocalVaultSnapshot()
    lockLocalVault(); localStorage.clear()
    await createActiveKeyVault(activeAesKey)
    await addLocalAccount({ web: 'Target A', ...encryptedFields({acc: 'A login'}, activeAesKey) })
    const legacy = exportLocalVaultSnapshot()
    lockLocalVault()
    await expect(mergeLocalVaultBackup(backup, undefined, otherAesKey)).rejects.toThrow()
    expect(exportLocalVaultSnapshot()).toBe(legacy)
    const save = vi.spyOn(Storage.prototype, 'setItem')
    expect(await mergeLocalVaultBackup(backup, undefined, activeAesKey)).toEqual({ added: 1, skipped: 0 })
    expect(save).toHaveBeenCalledTimes(1)
    expect(readField(listLocalAccounts()[0], 'acc', activeAesKey)).toBe('A login')
    expect(listLocalAccounts()[1]).toMatchObject({ id: 2, decryptionFailed: true })
  })

  it('keeps ciphertext from different keys intact and shows unreadable placeholders when switching keys', async () => {
    await loadLocalVaultWithActiveKey(activeAesKey)
    expect(hasRecordLocalVault()).toBe(true)
    const first = await addLocalAccount({ web: 'Private A bank', ...encryptedFields({acc: 'Alice'}, activeAesKey),
      ...encryptedFields({pin: 'A password'}, activeAesKey), description: 'A private note', classify: 'A group' })
    const recordA = JSON.parse(exportLocalVault()).records[0]
    const original = exportLocalVaultSnapshot()
    for (const secret of [activeAesKey, 'Private A bank', 'Alice', 'A password', 'A private note', 'A group']) expect(original).not.toContain(secret)
    await loadLocalVaultWithActiveKey(otherAesKey)
    expect(exportLocalVaultSnapshot()).toBe(original)
    expect(localVaultUnreadableCount.value).toBe(1)
    expect(listLocalAccounts()).toEqual([{ id: first, web: null, acc: null, pin: null, description: null, classify: null, decryptionFailed: true }])
    await expect(updateLocalAccount({ id: first, web: 'Must not overwrite A' })).rejects.toThrow()
    await expect(deleteLocalAccount(first)).rejects.toThrow()
    expect(exportLocalVaultSnapshot()).toBe(original)
    const second = await addLocalAccount({ web: 'Private B bank', ...encryptedFields({acc: 'Bob'}, otherAesKey), ...encryptedFields({pin: 'B password'}, otherAesKey) })
    expect(JSON.parse(exportLocalVault()).records[0]).toEqual(recordA)
    const mixed = exportLocalVaultSnapshot()
    await loadLocalVaultWithActiveKey(activeAesKey)
    expect(exportLocalVaultSnapshot()).toBe(mixed)
    expect(readField(listLocalAccounts()[0], 'acc', activeAesKey)).toBe('Alice')
    expect(listLocalAccounts()[1]).toMatchObject({ id: second, decryptionFailed: true })
    await updateLocalAccount({ id: first, description: 'Updated A note' })
    await loadLocalVaultWithActiveKey(otherAesKey)
    expect(readField(listLocalAccounts()[1], 'acc', otherAesKey)).toBe('Bob')
    expect(listLocalAccounts()[0]).toMatchObject({ id: first, decryptionFailed: true })
  })

  it('allows raw backup and ciphertext-only viewing without a selected key', async () => {
    await loadLocalVaultWithActiveKey(activeAesKey)
    await addLocalAccount({ ...encryptedFields({acc: 'Keep offline'}, activeAesKey) })
    const original = exportLocalVaultSnapshot()
    lockLocalVault()
    expect(exportLocalVaultSnapshot()).toBe(original)
    await loadLocalVaultWithActiveKey(null)
    expect(localVaultUnlocked.value).toBe(true)
    expect(localVaultFieldKey.value).toBeNull()
    expect(localVaultUnreadableCount.value).toBe(1)
    await expect(addLocalAccount({ web: 'No key must not save' })).rejects.toThrow()
    expect(exportLocalVaultSnapshot()).toBe(original)
    await loadLocalVaultWithActiveKey(activeAesKey)
    expect(readField(listLocalAccounts()[0], 'acc', activeAesKey)).toBe('Keep offline')
  })

  it('reuses the first-record salt across edits, additions and reloads and derives only once per salt group', async () => {
    await loadLocalVaultWithActiveKey(activeAesKey)
    const derive = vi.spyOn(webcrypto.subtle, 'deriveKey')
    const first = await addLocalAccount({ web: 'First' })
    await addLocalAccount({ web: 'Second' })
    await updateLocalAccount({ id: first, description: 'Edit without another derivation' })
    expect(derive).toHaveBeenCalledTimes(1)
    const salt = JSON.parse(exportLocalVault()).records[0].salt
    derive.mockClear()
    await loadLocalVaultWithActiveKey(activeAesKey)
    expect(derive).toHaveBeenCalledTimes(1)
    await addLocalAccount({ web: 'Third after reload' })
    expect(derive).toHaveBeenCalledTimes(1)
    expect(new Set(JSON.parse(exportLocalVault()).records.map((item: { salt: string }) => item.salt))).toEqual(new Set([salt]))
  })

  it('atomically upgrades v2 only after its AES key succeeds, preserving IDs and all fields', async () => {
    await createActiveKeyVault(activeAesKey)
    const first = await addLocalAccount({ web: 'Legacy A', ...encryptedFields({acc: 'A login'}, activeAesKey), ...encryptedFields({pin: ''}, activeAesKey) })
    const second = await addLocalAccount({ web: 'Deleted old record' })
    await deleteLocalAccount(second)
    const before = listLocalAccounts()
    const legacy = exportLocalVaultSnapshot()
    await expect(loadLocalVaultWithActiveKey(otherAesKey)).rejects.toThrow()
    expect(localVaultReadError.value).not.toBe('')
    expect(exportLocalVaultSnapshot()).toBe(legacy)
    await loadLocalVaultWithActiveKey(activeAesKey)
    expect(localVaultReadError.value).toBe('')
    expect(hasRecordLocalVault()).toBe(true)
    expect(listLocalAccounts()).toEqual(before)
    expect(await addLocalAccount({ web: 'After v2 migration' })).toBe(second + 1)
    expect(first).toBe(1)
  })

  it('converts a manually opened v1 vault and merges password backups into an existing v3 library', async () => {
    await createLocalVault(password)
    const oldFieldKey = localVaultFieldKey.value!
    const id = await addLocalAccount({ web: 'Old bank', ...legacyCbcFields({acc: 'Old login', pin: 'Old pin'}, oldFieldKey) })
    const backup = exportLocalVaultSnapshot()
    await migrateLocalVaultToRecordVault(activeAesKey)
    expect(hasRecordLocalVault()).toBe(true)
    expect(listLocalAccounts()[0].id).toBe(id)
    expect(readField(listLocalAccounts()[0], 'acc', activeAesKey)).toBe('Old login')
    const converted = exportLocalVaultSnapshot()
    await expect(mergeLocalVaultBackup(backup, 'incorrect password')).rejects.toThrow()
    expect(exportLocalVaultSnapshot()).toBe(converted)
    await mergeLocalVaultBackup(backup, password)
    expect(listLocalAccounts().map(account => account.id)).toEqual([id, id + 1])
    expect(readField(listLocalAccounts()[1], 'pin', activeAesKey)).toBe('Old pin')
  })

  it('merges opaque v3 entries using new local IDs, deduplicates stable entry IDs and rejects conflicting versions atomically', async () => {
    await loadLocalVaultWithActiveKey(activeAesKey)
    await addLocalAccount({ web: 'From A device', ...encryptedFields({acc: 'A imported login'}, activeAesKey) })
    const backup = exportLocalVaultSnapshot()
    const sourceRecord = JSON.parse(backup).records[0]
    lockLocalVault(); localStorage.clear()
    await loadLocalVaultWithActiveKey(otherAesKey)
    await addLocalAccount({ web: 'B existing', ...encryptedFields({acc: 'B existing login'}, otherAesKey) })
    expect(await mergeLocalVaultBackup(backup)).toEqual({ added: 1, skipped: 0 })
    expect(listLocalAccounts()[1]).toMatchObject({ id: 2, decryptionFailed: true })
    const imported = JSON.parse(exportLocalVaultSnapshot()).records[1]
    expect(imported).toEqual({ ...sourceRecord, id: 2 })
    const merged = exportLocalVaultSnapshot()
    expect(await mergeLocalVaultBackup(backup)).toEqual({ added: 0, skipped: 1 })
    expect(exportLocalVaultSnapshot()).toBe(merged)
    const conflict = JSON.parse(backup)
    const raw = atob(conflict.records[0].ciphertext)
    conflict.records[0].ciphertext = btoa(String.fromCharCode(raw.charCodeAt(0) ^ 1) + raw.slice(1))
    await expect(mergeLocalVaultBackup(JSON.stringify(conflict))).rejects.toThrow()
    expect(exportLocalVaultSnapshot()).toBe(merged)
    await loadLocalVaultWithActiveKey(activeAesKey)
    expect(listLocalAccounts()[0]).toMatchObject({ id: 1, decryptionFailed: true })
    expect(readField(listLocalAccounts()[1], 'acc', activeAesKey)).toBe('A imported login')
  })

  it('preserves the previous records when a disk write fails or an external window changes the vault', async () => {
    await loadLocalVaultWithActiveKey(activeAesKey)
    const id = await addLocalAccount({ web: 'Must survive' })
    const original = exportLocalVaultSnapshot()
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError') })
    await expect(updateLocalAccount({ id, web: 'Not saved' })).rejects.toThrow()
    expect(listLocalAccounts()[0].web).toBe('Must survive')
    expect(exportLocalVaultSnapshot()).toBe(original)
    set.mockRestore()
    const external = JSON.stringify({ ...JSON.parse(original), externalChange: true })
    localStorage.setItem(storageKey, external)
    await expect(deleteLocalAccount(id)).rejects.toThrow()
    expect(localStorage.getItem(storageKey)).toBe(external)
  })

  it('rejects an old-key write when the key changes while record encryption is in flight', async () => {
    await loadLocalVaultWithActiveKey(activeAesKey)
    const original = exportLocalVaultSnapshot()
    const realEncrypt = webcrypto.subtle.encrypt.bind(webcrypto.subtle)
    let resume: (() => void) | undefined
    vi.spyOn(webcrypto.subtle, 'encrypt').mockImplementationOnce(async (...args) => {
      const encrypted = await realEncrypt(...args)
      await new Promise<void>(resolve => { resume = resolve })
      return encrypted
    })
    const writing = addLocalAccount({ web: 'Obsolete key write', ...encryptedFields({acc: 'A'}, activeAesKey) })
    await vi.waitFor(() => expect(resume).toBeTypeOf('function'))
    await loadLocalVaultWithActiveKey(otherAesKey)
    resume!()
    await expect(writing).rejects.toThrow()
    expect(exportLocalVaultSnapshot()).toBe(original)
    expect(localVaultFieldKey.value).toBe(otherAesKey)
    expect(listLocalAccounts()).toEqual([])
  })
})
