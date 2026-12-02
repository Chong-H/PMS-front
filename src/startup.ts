import { invoke, isTauri } from '@tauri-apps/api/core'
import { ref } from 'vue'
import { language } from '@/preferences'
import { restoreAuthSettings } from '@/stores/storeAuth'

type VerificationResult = 'verified' | 'unconfigured' | 'cancelled' | 'unavailable'
type LaunchState = 'splash' | 'verifying' | 'cancelled' | 'unavailable' | 'ready'
export const launchState = ref<LaunchState>('splash')

let allowNavigation: () => void
export const workspaceReady = new Promise<void>((resolve) => { allowNavigation = resolve })

function isNativeLaunch() {
  return isTauri() || '__TAURI_INTERNALS__' in window ||
    location.protocol === 'tauri:' || location.hostname === 'tauri.localhost'
}

export async function verifyStartup() {
  if (launchState.value === 'verifying' || launchState.value === 'ready') return
  launchState.value = 'verifying'
  try {
    const result = isNativeLaunch()
      ? await invoke<VerificationResult>('verify_startup', { language: language.value })
      : 'unconfigured'
    if (result !== 'verified' && result !== 'unconfigured') {
      launchState.value = result === 'cancelled' ? 'cancelled' : 'unavailable'
      return
    }
    restoreAuthSettings()
    launchState.value = 'ready'
    allowNavigation()
  } catch {
    launchState.value = 'unavailable'
  }
}

export async function exitLockedApp() {
  try {
    await invoke('exit_locked_app')
  } catch {
    launchState.value = 'unavailable'
  }
}
