import { computed, ref, toValue, watch, type MaybeRefOrGetter } from 'vue'
import type { AccountDto } from '@/pojo/AccountDto'
import { decryptAccountField } from '@/stores/decode'
import { generateTOTP } from './totp'

const period = 30
const now = ref(Date.now())
let readers = 0
let timer: number

function tick() {
  now.value = Date.now()
}

export function useCodeClock(enabled: MaybeRefOrGetter<boolean> = true) {
  watch(() => toValue(enabled), (active, _, onCleanup) => {
    if (!active) return
    if (++readers === 1) {
      tick()
      timer = window.setInterval(tick, 500)
      document.addEventListener('visibilitychange', tick)
    }
    onCleanup(() => {
      if (--readers === 0) {
        window.clearInterval(timer)
        document.removeEventListener('visibilitychange', tick)
      }
    })
  }, { immediate: true })
  return {
    windowStart: computed(() => Math.floor(now.value / (period * 1000)) * period * 1000),
    secondsLeft: computed(() => period - Math.floor(now.value / 1000) % period),
  }
}

export function isTwoFactorAccount(account: AccountDto) {
  return account.classify?.trim().toLowerCase() === '2fa'
}

export function getAccountCode(account: AccountDto, key: string | null, timestamp = Date.now()): string {
  if (!key || !account.pin || !isTwoFactorAccount(account)) return ''
  try {
    const secret = decryptAccountField(account.pin, key, account.IVpin, account.keyhash)?.replace(/[\s-]/g, '')
    if (!secret || !/^[A-Z2-7]+=*$/i.test(secret)) return ''
    return generateTOTP(secret, period, 6, timestamp)
  } catch {
    return ''
  }
}
