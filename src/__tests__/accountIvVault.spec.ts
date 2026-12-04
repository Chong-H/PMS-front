import { createCipheriv, randomBytes, webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAccountCode } from '@/lib/accountCodes'
import {
  addLocalAccount, createActiveKeyVault, exportLocalVaultSnapshot, exportLocalVaultWithPassword,
  importActiveKeyLocalVault, listLocalAccounts, loadLocalVaultWithActiveKey, lockLocalVault,
  mergeLocalVaultBackup, migrateLocalVaultToActiveKey, rotateLocalAccounts, updateLocalAccount,
} from '@/lib/localVault'
import { decrypt, encrypt, generateIV } from '@/stores/decode'

const key = '0123456789abcdef0123456789abcdef'
const otherKey = 'fedcba9876543210fedcba9876543210'
const totpSecret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'

function encryptedFields(account = 'alice') {
  const IVacc = generateIV()
  const IVpin = generateIV()
  return { acc: encrypt(account, key, IVacc), pin: encrypt(totpSecret, key, IVpin), IVacc, IVpin }
}

function cbcFields(account: string) {
  const seal = (plaintext: string) => {
    const iv = randomBytes(16)
    const cipher = createCipheriv('aes-256-cbc', Buffer.from(key, 'utf8'), iv)
    return { ciphertext: Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]).toString('base64'), iv: iv.toString('base64') }
  }
  const acc = seal(account)
  const pin = seal(totpSecret)
  return { acc: acc.ciphertext, pin: pin.ciphertext, IVacc: acc.iv, IVpin: pin.iv }
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  lockLocalVault()
  localStorage.clear()
})

afterEach(() => {
  lockLocalVault()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('per-field AES-GCM IVs in local accounts', () => {
  it('preserves legacy CBC fields with their explicitly stored IVs across metadata edits and reopening', async () => {
    await loadLocalVaultWithActiveKey(key)
    const fields = cbcFields('historical.user')
    const id = await addLocalAccount({ web: 'Historical authenticator', classify: '2FA', ...fields })
    await updateLocalAccount({ id, web: 'Renamed historical authenticator', description: 'Metadata only' })
    expect(listLocalAccounts()[0]).toMatchObject(fields)
    lockLocalVault()
    await loadLocalVaultWithActiveKey(key)
    const saved = listLocalAccounts()[0]!
    expect(saved).toMatchObject({ ...fields, description: 'Metadata only' })
    expect(saved.decryptionFailed).not.toBe(true)
    expect(decrypt(saved.acc!, key, saved.IVacc)).toBe('historical.user')
    expect(getAccountCode(saved, key, 59_000)).toBe('287082')
    const snapshot = exportLocalVaultSnapshot()
    const IVacc = generateIV()
    await expect(updateLocalAccount({ id, acc: encrypt('wrong key', otherKey, IVacc), IVacc })).rejects.toThrow()
    expect(exportLocalVaultSnapshot()).toBe(snapshot)
  })

  it('migrates legacy CBC fields with explicit IVs to fresh GCM IVs when changing field keys', async () => {
    await createActiveKeyVault(key)
    const fields = cbcFields('historical.migration')
    const id = await addLocalAccount({ web: 'Historical migration', classify: '2FA', ...fields })
    await migrateLocalVaultToActiveKey(otherKey)
    const migrated = listLocalAccounts()[0]!
    expect(migrated.id).toBe(id)
    expect(migrated.acc).not.toBe(fields.acc)
    expect(migrated.pin).not.toBe(fields.pin)
    expect(migrated.acc).toMatch(/^gcm:/)
    expect(migrated.pin).toMatch(/^gcm:/)
    expect(migrated.IVacc).not.toBe(fields.IVacc)
    expect(migrated.IVpin).not.toBe(fields.IVpin)
    expect(atob(migrated.IVacc!).length).toBe(12)
    expect(atob(migrated.IVpin!).length).toBe(12)
    expect(migrated.IVacc).not.toBe(migrated.IVpin)
    expect(decrypt(migrated.acc!, otherKey, migrated.IVacc)).toBe('historical.migration')
    expect(getAccountCode(migrated, otherKey, 59_000)).toBe('287082')
    lockLocalVault()
    await loadLocalVaultWithActiveKey(otherKey)
    expect(listLocalAccounts()[0]).toEqual(migrated)
  })

  it('preserves the untouched IV and ciphertext across metadata and account-only edits, then reopens', async () => {
    await loadLocalVaultWithActiveKey(key)
    const original = encryptedFields()
    expect(original.acc).toMatch(/^gcm:/)
    expect(original.pin).toMatch(/^gcm:/)
    // GCM fields are not padded to CBC block boundaries.
    expect(atob(original.acc.slice('gcm:'.length)).length % 16).not.toBe(0)
    const id = await addLocalAccount({ web: 'Authenticator', classify: '2FA', ...original })
    await updateLocalAccount({ id, web: 'Renamed authenticator', description: 'Only a note' })
    expect(listLocalAccounts()[0]).toMatchObject(original)
    const IVacc = generateIV()
    const acc = encrypt('alice.updated', key, IVacc)
    await updateLocalAccount({ id, acc, IVacc })
    lockLocalVault()
    await loadLocalVaultWithActiveKey(key)
    const saved = listLocalAccounts()[0]!
    expect(saved).toMatchObject({ id, acc, IVacc, pin: original.pin, IVpin: original.IVpin, description: 'Only a note' })
    expect(saved.acc).toMatch(/^gcm:/)
    expect(saved.pin).toMatch(/^gcm:/)
    expect(decrypt(saved.acc!, key, saved.IVacc)).toBe('alice.updated')
    expect(getAccountCode(saved, key, 59_000)).toBe('287082')
    const snapshot = exportLocalVaultSnapshot()
    await expect(updateLocalAccount({ id, IVpin: generateIV() })).rejects.toThrow()
    expect(exportLocalVaultSnapshot()).toBe(snapshot)
    expect(listLocalAccounts()[0]).toEqual(saved)
  })

  it('round-trips both IVs through a portable record backup and keeps 2FA working', async () => {
    await loadLocalVaultWithActiveKey(key)
    const fields = encryptedFields('portable.user')
    await addLocalAccount({ web: 'Portable authenticator', classify: '2FA', ...fields })
    const backup = exportLocalVaultSnapshot()
    lockLocalVault()
    localStorage.clear()
    expect(await mergeLocalVaultBackup(backup, undefined, key)).toEqual({ added: 1, skipped: 0 })
    const restored = listLocalAccounts()[0]!
    expect(restored).toMatchObject(fields)
    expect(decrypt(restored.acc!, key, restored.IVacc)).toBe('portable.user')
    expect(getAccountCode(restored, key, 59_000)).toBe('287082')
    expect(getAccountCode({ ...restored, IVpin: generateIV() }, key, 59_000)).toBe('')
  })

  it('rejects GCM ciphertext without its required prefix instead of trying another algorithm', async () => {
    await loadLocalVaultWithActiveKey(key)
    const generated = encryptedFields('early.gcm.user')
    const fields = {
      ...generated,
      acc: generated.acc.replace(/^gcm:/, ''), pin: generated.pin.replace(/^gcm:/, ''),
    }
    expect(fields.acc).not.toMatch(/^gcm:/)
    expect(fields.pin).not.toMatch(/^gcm:/)
    const snapshot = exportLocalVaultSnapshot()
    await expect(addLocalAccount({ web: 'Unmarked GCM account', ...fields })).rejects.toThrow()
    expect(exportLocalVaultSnapshot()).toBe(snapshot)
    expect(listLocalAccounts()).toEqual([])
  })

  it('rejects prefixed GCM fields without their IVs before writing or replacing local records', async () => {
    await loadLocalVaultWithActiveKey(key)
    const fields = encryptedFields('must.survive')
    const id = await addLocalAccount({ web: 'Preserved GCM account', ...fields })
    const saved = listLocalAccounts()[0]!
    const snapshot = exportLocalVaultSnapshot()
    const invalid = encryptedFields('must.not.persist')
    expect(invalid.acc).toMatch(/^gcm:/)
    await expect(addLocalAccount({ acc: invalid.acc })).rejects.toThrow()
    await expect(updateLocalAccount({ id, acc: invalid.acc, IVacc: null })).rejects.toThrow()
    await expect(rotateLocalAccounts([{ id, pin: invalid.pin, IVpin: null }])).rejects.toThrow()
    await expect(updateLocalAccount({ id, acc: invalid.acc, IVacc: generateIV() })).rejects.toThrow()
    expect(exportLocalVaultSnapshot()).toBe(snapshot)
    expect(listLocalAccounts()).toEqual([saved])
    lockLocalVault()
    await loadLocalVaultWithActiveKey(key)
    expect(listLocalAccounts()).toEqual([saved])
  })

  it('generates fresh GCM IVs while converting a password backup to a different field key', async () => {
    await createActiveKeyVault(key)
    const fields = encryptedFields('key.migration')
    await addLocalAccount({ web: 'Migrated authenticator', classify: '2FA', ...fields })
    const backupPassword = 'Portable backup password with spaces'
    const backup = await exportLocalVaultWithPassword(backupPassword)
    lockLocalVault()
    localStorage.clear()
    await importActiveKeyLocalVault(backup, backupPassword, otherKey)
    const restored = listLocalAccounts()[0]!
    expect(restored.IVacc).toBeTruthy()
    expect(restored.IVpin).toBeTruthy()
    expect(restored.IVacc).not.toBe(fields.IVacc)
    expect(restored.IVpin).not.toBe(fields.IVpin)
    expect(decrypt(restored.acc!, otherKey, restored.IVacc)).toBe('key.migration')
    expect(getAccountCode(restored, otherKey, 59_000)).toBe('287082')
    await loadLocalVaultWithActiveKey(otherKey)
    expect(listLocalAccounts()[0]).toEqual(restored)
  })

  it('rotates only explicit ciphertext and IV pairs while preserving untouched fields', async () => {
    await loadLocalVaultWithActiveKey(key)
    const id = await addLocalAccount(encryptedFields())
    const rotated = encryptedFields('rotated.user')
    await rotateLocalAccounts([{ id, ...rotated }])
    expect(listLocalAccounts()[0]).toMatchObject(rotated)
    const IVpin = generateIV()
    const changedPin = encrypt('changed password only', key, IVpin)
    await rotateLocalAccounts([{ id, pin: changedPin, IVpin }])
    expect(listLocalAccounts()[0]).toMatchObject({ acc: rotated.acc, IVacc: rotated.IVacc, pin: changedPin, IVpin })
    const snapshot = exportLocalVaultSnapshot()
    const missingIv = encryptedFields('missing.iv')
    await expect(rotateLocalAccounts([{ id, acc: missingIv.acc, IVacc: null }])).rejects.toThrow()
    expect(exportLocalVaultSnapshot()).toBe(snapshot)
    const legacy = cbcFields('legacy.user')
    await rotateLocalAccounts([{ id, ...legacy }])
    lockLocalVault()
    await loadLocalVaultWithActiveKey(key)
    const restored = listLocalAccounts()[0]!
    expect(restored).toMatchObject(legacy)
    expect(decrypt(restored.acc!, key, restored.IVacc)).toBe('legacy.user')
  })
})
