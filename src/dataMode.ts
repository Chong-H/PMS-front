import { computed, ref, watch } from 'vue'
import { restoreAesSettings, store } from '@/stores/storeAuth'
import { t } from '@/preferences'
import { loadLocalVaultWithActiveKey, localVaultReadError, localVaultUnlocked, lockLocalVault } from '@/lib/localVault'
import { verifyDataModeSwitch } from '@/lib/systemVerification'

export type DataMode = 'remote' | 'local'
export const DATA_MODE_KEY = 'PMS_DATA_MODE'
export const dataMode = ref<DataMode>('remote')
export const dataSourceRevision = ref(0)
export const localDataLoading = ref(false)
export const accountEncryptionKey = computed(() => store.aeskey)
export const canReadAccounts = computed(() => dataMode.value === 'local'
  ? localVaultUnlocked.value && !localDataLoading.value : Boolean(store.apiBaseUrl.trim()))

let accessEnabled = false
let readGeneration = 0
let changingMode = false

watch(localVaultUnlocked, () => { dataSourceRevision.value++ }, { flush: 'sync' })

/** Reload with the selected key; failures describe unreadable data, never a separate lock gate. */
export async function refreshLocalWorkspace(): Promise<void> {
  const generation = ++readGeneration
  localDataLoading.value = true
  try {
    await loadLocalVaultWithActiveKey(store.aeskey)
  } catch (error) {
    if (generation === readGeneration) localVaultReadError.value = error instanceof Error
      ? error.message : t('无法读取本地账号库', 'Could not read the local vault.')
  } finally {
    if (generation === readGeneration) {
      localDataLoading.value = false
      dataSourceRevision.value++
    }
  }
}

watch(() => store.aeskey, () => {
  // Discard old plaintext and cancel old-key writes before trying the new key.
  lockLocalVault()
  dataSourceRevision.value++
  if (accessEnabled && dataMode.value === 'local') void refreshLocalWorkspace()
}, { flush: 'sync' })

/** Called only after startup verification; imports alone never read account storage. */
export function restoreDataMode() {
  accessEnabled = true
  dataMode.value = localStorage.getItem(DATA_MODE_KEY) === 'local' ? 'local' : 'remote'
  dataSourceRevision.value++
  if (dataMode.value === 'local') void refreshLocalWorkspace()
}

/** Every actual change, in either direction, needs its own successful identity verification. */
export async function switchDataMode(mode: DataMode): Promise<void> {
  if (mode !== 'local' && mode !== 'remote') throw new Error('Invalid data mode')
  if (dataMode.value === mode) return
  if (changingMode) throw new Error(t('正在验证数据模式切换，请稍候', 'A data mode change is being verified. Please wait.'))
  const source = dataMode.value
  const revision = dataSourceRevision.value
  changingMode = true
  try {
    await verifyDataModeSwitch()
    assertDataSource(revision)
    if (dataMode.value !== source) throw new Error(t('数据模式已更改，请重试', 'The data mode changed. Try again.'))
    // Persist first; failed verification or a failed storage write keeps the old mode and data.
    localStorage.setItem(DATA_MODE_KEY, mode)
    ++readGeneration
    lockLocalVault()
    localDataLoading.value = false
    dataMode.value = mode
    accessEnabled = true
    dataSourceRevision.value++
    if (mode === 'local') await refreshLocalWorkspace()
  } finally {
    changingMode = false
  }
}

/** Compatibility for older callers; it cannot bypass mode verification. */
export async function activateLocalVault() {
  await switchDataMode('local')
}

export function assertDataSource(revision: number) {
  if (revision !== dataSourceRevision.value) {
    throw new Error(t('数据模式或 AES 密钥已切换，请在当前模式重试', 'The data source or AES key changed. Try again in the current mode.'))
  }
}

export function installDataModeStorageListener() {
  const listener = (event: StorageEvent) => {
    if (event.storageArea && event.storageArea !== localStorage) return
    if (event.key === 'PMS_LOCAL_VAULT_V1') {
      if (accessEnabled && dataMode.value === 'local') void refreshLocalWorkspace()
      return
    }
    if (event.key === 'PMS_AESKEY_LIST' || event.key === 'PMS_AESKEY_SELECTED') {
      const previousKey = store.aeskey
      lockLocalVault()
      dataSourceRevision.value++
      restoreAesSettings()
      if (previousKey === store.aeskey && accessEnabled && dataMode.value === 'local') void refreshLocalWorkspace()
      return
    }
    if (event.key === DATA_MODE_KEY) {
      const mode = localStorage.getItem(DATA_MODE_KEY) === 'local' ? 'local' : 'remote'
      void switchDataMode(mode).catch(() => { /* A cancelled prompt leaves this window's mode unchanged. */ })
    } else if (event.key === null) {
      ++readGeneration
      lockLocalVault()
      localDataLoading.value = false
      dataSourceRevision.value++
    }
  }
  window.addEventListener('storage', listener)
  return () => window.removeEventListener('storage', listener)
}
