import { useMessage } from 'naive-ui'
import { t } from '@/preferences'

export function useCopyValue() {
  const message = useMessage()
  return async (value: string, label: string, container = document.body) => {
    try {
      await navigator.clipboard.writeText(value)
    } catch {
      if (!container.isConnected) return
      const field = document.createElement('textarea')
      const previousFocus = document.activeElement
      field.value = value
      field.readOnly = true
      field.tabIndex = -1
      field.style.position = 'fixed'
      field.style.opacity = '0'
      container.appendChild(field)
      try {
        field.select()
        if (!document.execCommand('copy')) throw new Error('Copy failed')
      } catch {
        message.error(t(`无法复制${label}`, `Could not copy ${label}`))
        return
      } finally {
        field.remove()
        if (previousFocus instanceof HTMLElement) previousFocus.focus({ preventScroll: true })
      }
    }
    message.success(t(`${label}已复制`, `Copied ${label}`))
  }
}
