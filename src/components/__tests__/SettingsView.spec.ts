import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { NDialogProvider, NMessageProvider } from 'naive-ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { setLanguage, setTheme } from '@/preferences'
import { store } from '@/stores/storeAuth'
import { decrypt, encrypt, generateIV } from '@/stores/decode'
import HomeView from '@/views/HomeView.vue'
import NoticeView from '@/views/NoticeView.vue'
import SettingsView from '@/views/SettingsView.vue'

let mounted: VueWrapper | undefined
const listKey = 'PMS_AESKEY_LIST'
const selectedKey = 'PMS_AESKEY_SELECTED'
const urlKey = 'PMS_API_BASE_URL'
const authKey = 'PMS_BACKEND_AUTH_KEY'

beforeEach(() => {
  localStorage.clear()
  store.aeskey = null
  store.aesKeyList = ''
  store.apiBaseUrl = ''
  store.backendAuthKey = ''
  setLanguage('zh-CN')
  setTheme('dark')
})

afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function visit(path: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: HomeView },
      { path: '/notice', component: NoticeView },
      { path: '/settings', component: SettingsView },
      { path: '/settings/:section(security|language|theme|data|server|keys)', component: SettingsView },
      { path: '/Browse', component: HomeView },
      { path: '/Queryview', component: HomeView },
      { path: '/add-account', component: HomeView },
      { path: '/splash-settings', component: HomeView },
    ],
  })
  await router.push(path)
  mounted = mount(defineComponent({
    setup: () => () => h(NMessageProvider, null, {
      default: () => h(NDialogProvider, null, { default: () => h(RouterView) }),
    }),
  }), { global: { plugins: [router] } })
  return { router, page: mounted }
}

async function clickButton(page: VueWrapper, label: string) {
  const button = page.findAll('button').find((item) => item.text() === label)
  if (!button) throw new Error('Missing button: ' + label)
  await button.trigger('click')
}

describe('split settings and notice', () => {
  it('offers optional pattern enrollment alongside the existing system verification policy', async () => {
    const { page } = await visit('/settings/security')
    expect(page.text()).toContain('安卓：指纹验证')
    expect(page.text()).toContain('Windows：系统解锁')
    expect(page.text()).toContain('手势解锁')
    expect(page.findAll('input, select, .gesture-pad')).toHaveLength(0)
    expect(page.findAll('button').map(button => button.text())).toEqual(['添加手势'])
    await clickButton(page, '添加手势')
    expect(page.findAll('.gesture-pad')).toHaveLength(2)
    expect(page.text()).toContain('第一步：绘制新手势')
    expect(page.get('a[href="/settings"]').text()).toBe('返回设置')
  })

  it('updates and persists language and theme and keeps the notice available in English', async () => {
    const { router, page } = await visit('/settings')
    expect(page.findAll('.settings-link')).toHaveLength(7)
    await router.push('/settings/language')
    await flushPromises()
    await page.findAll('input[type=radio]')[1].setValue(true)
    expect(localStorage.getItem('pms-language')).toBe('en')
    expect(document.documentElement.lang).toBe('en')
    expect(page.text()).toContain('Back to settings')

    await router.push('/settings/theme')
    await flushPromises()
    await page.findAll('input[type=radio]')[1].setValue(true)
    expect(localStorage.getItem('pms-theme')).toBe('light')
    expect(document.documentElement.dataset.pmsTheme).toBe('light')

    await router.push('/')
    await flushPromises()
    expect(page.findAll('a[href="/notice"]')).toHaveLength(1)
    expect(page.text()).toContain('Read full notice')
    expect(page.text()).not.toContain('Use it at your own risk.')

    await router.push('/notice')
    await flushPromises()
    expect(page.text()).toContain('If your phone is rooted')
    expect(page.text()).toContain('Use it at your own risk.')
  })

  it('keeps the suggested server separate from the active configuration until submission', async () => {
    localStorage.setItem(listKey, '["fixture AES key"]')
    const { page } = await visit('/settings/server')
    expect(page.get<HTMLInputElement>('input#server-url').element.value).toContain('https://')
    expect(store.apiBaseUrl).toBe('')
    expect(localStorage.getItem(urlKey)).toBeNull()

    await page.get('input#server-url').setValue(' https://fixture.invalid/backend/ ')
    await page.get('input#server-key').setValue('fixture token')
    await page.get('form').trigger('submit')
    expect(localStorage.getItem(urlKey)).toBe('https://fixture.invalid/backend')
    expect(localStorage.getItem(authKey)).toBe('fixture token')
    expect(localStorage.getItem(listKey)).toBe('["fixture AES key"]')
    expect(store.apiBaseUrl).toBe('https://fixture.invalid/backend')
  })

  it('keeps the old authentication key paired with the old address when saving a new key fails', async () => {
    const originalUrl = 'https://original.invalid/backend'
    const originalToken = 'original fixture token'
    localStorage.setItem(urlKey, originalUrl)
    localStorage.setItem(authKey, originalToken)
    store.apiBaseUrl = originalUrl
    store.backendAuthKey = originalToken
    const { page } = await visit('/settings/server')
    await page.get('input#server-url').setValue('https://replacement.invalid')
    await page.get('input#server-key').setValue('replacement fixture token')

    const originalSetItem = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key === authKey && value === 'replacement fixture token') {
        throw new DOMException('Fixture storage limit', 'QuotaExceededError')
      }
      originalSetItem.call(this, key, value)
    })
    await page.get('form').trigger('submit')
    expect(localStorage.getItem(urlKey)).toBe(originalUrl)
    expect(localStorage.getItem(authKey)).toBe(originalToken)
    expect(store.apiBaseUrl).toBe(originalUrl)
    expect(store.backendAuthKey).toBe(originalToken)
  })

  it('persists existing selections at saved indices and only activates new keys after saving', async () => {
    localStorage.setItem(listKey, '["fixture key A","fixture key B"]')
    localStorage.setItem(selectedKey, '0')
    store.aeskey = 'fixture key A'
    const { page } = await visit('/settings/keys')
    await page.get('button[aria-label="移除密钥 1"]').trigger('click')
    await page.get('input[aria-label="新 AES 密钥"]').setValue('fixture key C')
    await clickButton(page, '添加')
    await page.findAll('input[type=radio]')[1].setValue(true)
    expect(localStorage.getItem(selectedKey)).toBe('0')
    expect(store.aeskey).toBe('fixture key A')

    await page.findAll('input[type=radio]')[0].setValue(true)
    expect(localStorage.getItem(selectedKey)).toBe('1')
    expect(store.aeskey).toBe('fixture key B')

    await page.findAll('input[type=radio]')[1].setValue(true)
    await clickButton(page, '保存密钥')
    expect(localStorage.getItem(listKey)).toBe('["fixture key B","fixture key C"]')
    expect(localStorage.getItem(selectedKey)).toBe('1')
    expect(store.aeskey).toBe('fixture key C')
  })

  it('generates a compatible random key as a draft and activates it only after adding, selecting and saving', async () => {
    const originalKey = '0123456789abcdef'
    localStorage.setItem(listKey, JSON.stringify([originalKey]))
    localStorage.setItem(selectedKey, '0')
    store.aeskey = originalKey
    const { page } = await visit('/settings/keys')
    await clickButton(page, '随机生成')
    const generated = page.get<HTMLInputElement>('input[aria-label="新 AES 密钥"]').element.value
    expect(generated).toHaveLength(32)
    expect(generated).toMatch(/^[A-Za-z0-9_-]+$/)
    const iv = generateIV()
    expect(decrypt(encrypt('随机密钥 round trip', generated, iv), generated, iv)).toBe('随机密钥 round trip')
    expect(store.aeskey).toBe(originalKey)
    expect(localStorage.getItem(listKey)).toBe(JSON.stringify([originalKey]))
    expect(page.findAll('input[type=radio]')).toHaveLength(1)

    await clickButton(page, '添加')
    await page.findAll('input[type=radio]')[1].setValue(true)
    expect(store.aeskey).toBe(originalKey)
    expect(localStorage.getItem(selectedKey)).toBe('0')
    await clickButton(page, '保存密钥')
    expect(store.aeskey).toBe(generated)
    expect(JSON.parse(localStorage.getItem(listKey)!)).toEqual([originalKey, generated])
    expect(localStorage.getItem(selectedKey)).toBe('1')
  })

  it('keeps the draft unchanged and reports an error when secure randomness is unavailable', async () => {
    const { page } = await visit('/settings/keys')
    await page.get('input[aria-label="新 AES 密钥"]').setValue('keep this manual draft')
    vi.stubGlobal('crypto', undefined)
    await clickButton(page, '随机生成'); await flushPromises()
    expect(page.get<HTMLInputElement>('input[aria-label="新 AES 密钥"]').element.value).toBe('keep this manual draft')
    expect(document.body.textContent).toContain('当前环境无法安全生成随机密钥')
    expect(localStorage.getItem(listKey)).toBeNull()
    expect(store.aeskey).toBeNull()
  })
})
