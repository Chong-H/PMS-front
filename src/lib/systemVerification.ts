import { t } from '@/preferences'
import { requestAppVerification } from '@/lib/appVerification'

let verifying = false

export class SystemVerificationCancelledError extends Error {
  constructor() {
    super(t('身份验证已取消', 'Identity verification was cancelled.'))
    this.name = 'SystemVerificationCancelledError'
  }
}

function unavailableError() {
  return new Error(t('验证暂不可用。请重试手势，或检查设备指纹、Windows Hello 设置。', 'Verification is unavailable. Retry your pattern, or check fingerprint and Windows Hello settings.'))
}

/** Each mode change needs its own successful pattern or system verification. */
export async function verifyDataModeSwitch(): Promise<void> {
  if (verifying) throw new Error(t('请先完成当前身份验证', 'Complete the current identity verification first.'))
  verifying = true
  try {
    let result
    try {
      result = await requestAppVerification('data-mode')
    } catch {
      throw unavailableError()
    }
    if (result === 'cancelled') throw new SystemVerificationCancelledError()
    if (result !== 'verified') throw unavailableError()
  } finally {
    verifying = false
  }
}
