import type { Router } from 'vue-router'
import { launchState } from './startup'

declare global {
  interface Window {
    pmsHandleAndroidBack?: () => boolean
  }
}

function dismissOverlay(): boolean {
  const overlays = document.querySelectorAll<HTMLElement>('[role="dialog"], [role="menu"]')
  const hasVisibleOverlay = Array.from(overlays).some((overlay) =>
    overlay.getClientRects().length > 0 && getComputedStyle(overlay).visibility === 'visible',
  )
  if (!hasVisibleOverlay) return false

  // Naive UI handles Escape on its topmost overlay, including non-dismissible dialogs.
  const target = document.activeElement ?? document.body
  target.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Escape',
    code: 'Escape',
    bubbles: true,
    cancelable: true,
  }))
  return true
}

export function installAndroidBackHandler(router: Router) {
  let returningHome = false

  window.pmsHandleAndroidBack = () => {
    if (launchState.value !== 'ready') return false
    if (returningHome || dismissOverlay()) return true
    if (router.currentRoute.value.path === '/') return false

    returningHome = true
    void router.replace({ name: 'home' })
      .catch((error: unknown) => console.error('无法返回首页', error))
      .finally(() => { returningHome = false })
    return true
  }
}
