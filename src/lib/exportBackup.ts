import { invoke, isTauri } from '@tauri-apps/api/core'

function backupFileName() {
  const now = new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  return `PassEPEE-local-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.json`
}

/** Save an already encrypted backup. Native builds use the system file picker. */
export async function saveEncryptedBackup(contents: string): Promise<boolean> {
  const fileName = backupFileName()
  if (isTauri()) return invoke<boolean>('export_local_backup', { contents, fileName })

  const url = URL.createObjectURL(new Blob([contents], { type: 'application/json;charset=utf-8' }))
  const anchor = document.createElement('a')
  try {
    anchor.href = url
    anchor.download = fileName
    document.body.appendChild(anchor)
    anchor.click()
  } finally {
    anchor.remove()
    // Keep the URL alive until the browser has started consuming the download.
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
  return true
}
