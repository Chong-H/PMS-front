import { invoke } from '@tauri-apps/api/core'
import { ref } from 'vue'
import { restoreAuthSettings, store } from '@/stores/storeAuth'
import { dataSourceRevision, installDataModeStorageListener, restoreDataMode } from '@/dataMode'
import { installLocalVaultStorageListener, lockLocalVault } from '@/lib/localVault'
import { cancelUserVerification, loadUserSecurity, USER_SECURITY_KEY } from '@/security'
import { cancelAppVerification, GESTURE_UNLOCK_KEY, refreshGestureUnlock, requestAppVerification } from '@/lib/appVerification'

type LaunchState = 'splash' | 'verifying' | 'cancelled' | 'unavailable' | 'ready'
export const launchState = ref<LaunchState>('splash')

let allowNavigation: () => void
export const workspaceReady = new Promise<void>((resolve) => { allowNavigation = resolve })
let listenersInstalled = false
let verificationGeneration = 0

function enterWorkspace() {
  // Older local vaults still need their original wrapped key. A damaged wrapper
  // must not be overwritten, but does not change the system startup policy.
  try { loadUserSecurity() } catch { /* Reported when opening the old local vault. */ }
  restoreAuthSettings()
  restoreDataMode()
  if (!listenersInstalled) {
    installLocalVaultStorageListener()
    installDataModeStorageListener()
    window.addEventListener('storage', (event) => {
      if ((event.key === USER_SECURITY_KEY || event.key === GESTURE_UNLOCK_KEY || event.key === null) && (!event.storageArea || event.storageArea === localStorage)) {
        cancelUserVerification()
        cancelAppVerification()
        refreshGestureUnlock()
        lockLocalVault()
        dataSourceRevision.value++
        store.aeskey = null
        store.aesKeyList = ''
        store.backendAuthKey = ''
        store.apiBaseUrl = ''
        launchState.value = 'cancelled'
        void verifyStartup()
      }
    })
    listenersInstalled = true
  }
  launchState.value = 'ready'
  allowNavigation()
}

export async function verifyStartup() {
  if (launchState.value === 'verifying' || launchState.value === 'ready') return
  const generation = ++verificationGeneration
  launchState.value = 'verifying'
  try {
    const result = await requestAppVerification('startup')
    if (generation !== verificationGeneration) return
    if (result !== 'verified' && result !== 'unconfigured') {
      launchState.value = result === 'cancelled' ? 'cancelled' : 'unavailable'
      return
    }
    enterWorkspace()
  } catch {
    if (generation === verificationGeneration) launchState.value = 'unavailable'
  }
}

export async function exitLockedApp() {
  verificationGeneration++
  cancelUserVerification()
  cancelAppVerification()
  try {
    await invoke('exit_locked_app')
  } catch {
    launchState.value = 'unavailable'
  }
}
