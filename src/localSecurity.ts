import { assertDataSource, dataMode, dataSourceRevision, refreshLocalWorkspace, switchDataMode, type DataMode } from '@/dataMode'
import { hasLocalVault, hasRecordLocalVault, loadLocalVaultWithActiveKey, mergeLocalVaultBackup, migrateLocalVaultToRecordVault, unlockLocalVault } from '@/lib/localVault'
import { requestUserVerification, securityProfile, securityProfileError, useUserAuthorization } from '@/security'
import { loadDeviceVaultSecret } from '@/lib/deviceVault'
import { t } from '@/preferences'
import { store } from '@/stores/storeAuth'

export class LegacyVaultPasswordRequiredError extends Error {
  constructor() { super(t('此旧版账号库需要原凭据才能转换。请保留原数据，并输入原主密码或使用原验证方式。', 'This older vault needs its original credential for conversion. Preserve the data and enter its previous master password or use its original verification method.')) }
}

let converting = false

export async function changeDataMode(mode: DataMode) {
  await switchDataMode(mode)
}

export function legacyVaultMigrationNeeded() {
  return hasLocalVault() && !hasRecordLocalVault()
}

/** Normal local reads happen automatically. This entry remains only for older encrypted vaults. */
export async function openLocalWorkspace(options: {
  legacyPassword?: string
  backup?: { contents: string; password?: string }
} = {}) {
  if (options.backup) {
    await importLocalWorkspaceBackup(options.backup)
    return
  }
  if (!legacyVaultMigrationNeeded()) {
    await refreshLocalWorkspace()
    return
  }
  if (!store.aeskey?.trim()) throw new Error(t('请先选择 AES 密钥', 'Select an AES key first.'))
  if (converting) throw new Error(t('正在转换旧版账号库，请稍候', 'The older vault is being converted. Please wait.'))
  const key = store.aeskey
  const revision = dataSourceRevision.value
  const migrate = async (secret: string) => {
    assertDataSource(revision)
    try { await unlockLocalVault(secret) }
    catch { throw new LegacyVaultPasswordRequiredError() }
    await migrateLocalVaultToRecordVault(key)
  }
  converting = true
  try {
    if (options.legacyPassword) await migrate(options.legacyPassword)
    else {
      // v2 uses the selected AES directly; only v1 needs the old device/profile wrapper.
      try { await loadLocalVaultWithActiveKey(key) }
      catch {
        if (securityProfileError.value) throw new Error(securityProfileError.value)
        if (securityProfile.value) {
          const auth = await requestUserVerification('local')
          await useUserAuthorization(auth, 'local', migrate)
        } else {
          const secret = await loadDeviceVaultSecret()
          if (!secret) throw new LegacyVaultPasswordRequiredError()
          await migrate(secret)
        }
      }
    }
    if (dataMode.value === 'local') await refreshLocalWorkspace()
  } finally { converting = false }
}

/** Import merges encrypted records and never changes the selected data mode. */
export async function importLocalWorkspaceBackup(backup: { contents: string; password?: string }) {
  const result = await mergeLocalVaultBackup(backup.contents, backup.password || store.aeskey || undefined, store.aeskey)
  if (dataMode.value === 'local') await refreshLocalWorkspace()
  return { imported: result.added, skipped: result.skipped }
}
