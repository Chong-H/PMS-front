import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { h, nextTick } from 'vue'
import { NMessageProvider } from 'naive-ui'
import { createPinia } from 'pinia'
import * as api from '@/api'
import { AccountDto } from '@/pojo/AccountDto'
import { setLanguage } from '@/preferences'
import { encrypt, generateIV } from '@/stores/decode'
import { store } from '@/stores/storeAuth'
import TwoFactorView from '@/views/TwoFactorView.vue'

const key = '0123456789abcdef'
const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
const pinIv = generateIV()
const account = new AccountDto(1, 'Example service', null, encrypt(secret, key, pinIv), null, ' 2Fa ', null, pinIv)

function mountPage() {
  return mount(() => h(NMessageProvider, null, { default: () => h(TwoFactorView) }), {
    global: { plugins: [createPinia()] },
  })
}

describe('read-only verification codes', () => {
  beforeEach(() => {
    localStorage.clear()
    setLanguage('en')
    store.aeskey = key
    store.apiBaseUrl = ''
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it('only lists 2FA records, copies the new code at rollover, and never exposes the secret or management actions', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(59_900)
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    api.saveAccountsToCache([account, new AccountDto(2, 'Regular password', null, null, null, 'Work')])
    const refresh = vi.spyOn(api, 'getAllAccAPI')
    const page = mountPage()
    try {
      expect(page.text()).toContain('287 082')
      expect(page.text()).not.toContain('Regular password')
      expect(page.html()).not.toContain(secret)
      expect(page.html()).not.toContain(account.pin)
      expect(page.findAll('button').map(button => button.text())).toEqual(['Refresh', 'Copy'])
      expect(refresh).not.toHaveBeenCalled()
      vi.setSystemTime(60_010)
      await page.get('li button').trigger('click')
      expect(writeText).toHaveBeenCalledWith('359152')
      await vi.advanceTimersByTimeAsync(500)
      expect(page.text()).toContain('359 152')
      store.aeskey = null
      await nextTick()
      expect(page.findAll('li')).toHaveLength(0)
      expect(page.text()).not.toContain('Example service')
      expect(page.text()).not.toContain('359 152')
    } finally {
      page.unmount()
      Reflect.deleteProperty(navigator, 'clipboard')
    }
  })

  it('loads from the configured server on first use and keeps codes available after a failed refresh', async () => {
    store.apiBaseUrl = 'https://example.invalid'
    const refresh = vi.spyOn(api, 'getAllAccAPI').mockResolvedValueOnce([account]).mockRejectedValueOnce(new Error())
    const page = mountPage()
    try {
      await flushPromises()
      expect(refresh).toHaveBeenCalledOnce()
      expect(page.text()).toContain('Example service')
      await page.get('header button').trigger('click')
      await flushPromises()
      expect(page.text()).toContain('Refresh failed')
      expect(page.get('li button').attributes()).not.toHaveProperty('disabled')
    } finally {
      page.unmount()
    }
  })
})
