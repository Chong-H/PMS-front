import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAccountCode } from '@/lib/accountCodes'
import {
  addLocalAccount, createActiveKeyVault, exportLocalVaultSnapshot, exportLocalVaultWithPassword,
  importActiveKeyLocalVault, listLocalAccounts, loadLocalVaultWithActiveKey, lockLocalVault,
  mergeLocalVaultBackup,
} from '@/lib/localVault'
import { decryptAccountField, encryptRotationField, generateIV, hashAesKey } from '@/stores/decode'

const key = '0123456789abcdef0123456789abcdef'
const otherKey = 'fedcba9876543210fedcba9876543210'
const totpSecret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'

function rotatedFields(account: string) {
  const IVacc = generateIV()
  const IVpin = generateIV()
  return {
    acc: encryptRotationField(account, key, IVacc), IVacc,
    pin: encryptRotationField(totpSecret, key, IVpin), IVpin,
    keyhash: hashAesKey(key),
  }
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

describe('local backups of rotated remote account fields', () => {
  it('keeps raw GCM, IVs, and keyhash readable through a record backup round trip', async () => {
    await loadLocalVaultWithActiveKey(key)
    const fields = rotatedFields('rotated.portable.user')
    await addLocalAccount({ web: 'Rotated authenticator', classify: '2FA', ...fields })
    const saved = listLocalAccounts()[0]!
    expect(saved).toMatchObject(fields)
    expect(saved.acc).not.toMatch(/^gcm:/)
    expect(saved.pin).not.toMatch(/^gcm:/)
    expect(decryptAccountField(saved.acc!, key, saved.IVacc, saved.keyhash)).toBe('rotated.portable.user')
    expect(getAccountCode(saved, key, 59_000)).toBe('287082')

    const backup = exportLocalVaultSnapshot()
    expect(backup).not.toContain('rotated.portable.user')
    expect(backup).not.toContain(totpSecret)
    expect(backup).not.toContain(key)
    lockLocalVault()
    localStorage.clear()
    expect(await mergeLocalVaultBackup(backup, undefined, key)).toEqual({ added: 1, skipped: 0 })

    const restored = listLocalAccounts()[0]!
    expect(restored).toMatchObject(fields)
    expect(restored.decryptionFailed).not.toBe(true)
    expect(decryptAccountField(restored.acc!, key, restored.IVacc, restored.keyhash)).toBe('rotated.portable.user')
    expect(getAccountCode(restored, key, 59_000)).toBe('287082')
    lockLocalVault()
    await loadLocalVaultWithActiveKey(key)
    expect(listLocalAccounts()[0]).toEqual(restored)
  })

  it('updates the effective keyhash when importing a password backup under a different AES key', async () => {
    await createActiveKeyVault(key)
    const fields = rotatedFields('rotated.key.migration')
    await addLocalAccount({ web: 'Migrating rotated authenticator', classify: '2FA', ...fields })
    const backupPassword = 'Portable rotated record backup password'
    const backup = await exportLocalVaultWithPassword(backupPassword)
    lockLocalVault()
    localStorage.clear()
    await importActiveKeyLocalVault(backup, backupPassword, otherKey)

    const migrated = listLocalAccounts()[0]!
    expect(migrated.keyhash).toBe(hashAesKey(otherKey))
    expect(migrated.keyhash).not.toBe(fields.keyhash)
    expect(migrated.IVacc).not.toBe(fields.IVacc)
    expect(migrated.IVpin).not.toBe(fields.IVpin)
    expect(decryptAccountField(migrated.acc!, otherKey, migrated.IVacc, migrated.keyhash)).toBe('rotated.key.migration')
    expect(getAccountCode(migrated, otherKey, 59_000)).toBe('287082')
    expect(getAccountCode(migrated, key, 59_000)).toBe('')
    lockLocalVault()
    await loadLocalVaultWithActiveKey(otherKey)
    expect(listLocalAccounts()[0]).toEqual(migrated)
  })
})
