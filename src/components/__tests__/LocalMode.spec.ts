import { webcrypto } from 'node:crypto'
import axios from 'axios'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { NDialogProvider, NMessageProvider } from 'naive-ui'
import { defineComponent, h } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { accountEncryptionKey, canReadAccounts, dataMode, dataSourceRevision, localDataLoading, switchDataMode } from '@/dataMode'
import { listLocalAccounts, localVaultFieldKey, localVaultUnlocked, lockLocalVault } from '@/lib/localVault'
import { setLanguage } from '@/preferences'
import { useAccDtosStore } from '@/stores/accDtos'
import { store } from '@/stores/storeAuth'
import AddAccount from '@/views/AddAccount.vue'
import BrowseView from '@/views/BrowseView.vue'
import QueryView from '@/views/Query.vue'
import TwoFactorView from '@/views/TwoFactorView.vue'

const verify = vi.hoisted(() => vi.fn())
vi.mock('@/lib/systemVerification', () => ({ verifyDataModeSwitch: verify }))
const activeKey = '1234567890123456'
const otherKey = '6543210987654321'
const account = {
  web: 'Private local regression service',
  acc: 'local.regression@example.invalid',
  pin: 'Local-only password 928$',
  description: 'Confidential local regression note',
  classify: 'Private regression category',
}
const authenticator = {
  web: 'Private local regression authenticator',
  acc: 'authenticator.regression@example.invalid',
  pin: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
  description: 'Confidential local authentication entry',
  classify: '2FA',
}

let page: VueWrapper | undefined
let pinia: ReturnType<typeof createPinia>
const originalScrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo')

beforeEach(() => {
  verify.mockReset().mockResolvedValue(undefined)
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false, media, onchange: null,
    addListener: vi.fn(), removeListener: vi.fn(),
    addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
  }))
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() })
  lockLocalVault()
  localStorage.clear()
  dataMode.value = 'remote'
  store.aeskey = activeKey
  localStorage.setItem('PMS_AESKEY_LIST', JSON.stringify([activeKey]))
  localStorage.setItem('PMS_AESKEY_SELECTED', '0')
  store.apiBaseUrl = ''
  store.backendAuthKey = ''
  setLanguage('en')
  pinia = createPinia()
  setActivePinia(pinia)
})

afterEach(() => {
  page?.unmount()
  page = undefined
  lockLocalVault()
  disposePinia(pinia)
  localStorage.clear()
  dataMode.value = 'remote'
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  if (originalScrollTo) Object.defineProperty(HTMLElement.prototype, 'scrollTo', originalScrollTo)
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo')
})

async function visitAddAccount() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/add-account', component: AddAccount },
      { path: '/Browse', component: BrowseView },
      { path: '/Queryview', component: QueryView },
      { path: '/2fa', component: TwoFactorView },
    ],
  })
  await router.push('/add-account')
  page = mount(defineComponent({
    setup: () => () => h(NMessageProvider, null, {
      default: () => h(NDialogProvider, null, { default: () => h(RouterView, { key: dataMode.value + ':' + dataSourceRevision.value }) }),
    }),
  }), { global: { plugins: [pinia, router] }, attachTo: document.body })
  await flushPromises()
  return router
}

async function fillAccount(value: typeof account) {
  await page!.get('input[placeholder="Enter a website or app name"]').setValue(value.web)
  await page!.get('input[placeholder="Enter a username or email"]').setValue(value.acc)
  await page!.get('input[placeholder="Enter a password or 2FA secret"]').setValue(value.pin)
  await page!.get('textarea[placeholder="Add a searchable note"]').setValue(value.description)
  await page!.get('input[placeholder="Type a new category or select an existing one"]').setValue(value.classify)
  await page!.get('form').trigger('submit')
}

async function waitForLocal() {
  await vi.waitFor(() => {
    expect(localDataLoading.value).toBe(false)
    expect(canReadAccounts.value).toBe(true)
  }, { timeout: 5000 })
  await flushPromises()
}

function assertEncryptedStorage() {
  const persisted = localStorage.getItem('PMS_LOCAL_VAULT_V1')!
  for (const secret of [activeKey, localVaultFieldKey.value!,
    ...Object.values(account), ...Object.values(authenticator).filter(value => value !== '2FA')]) {
    expect(persisted).not.toContain(secret)
  }
  expect(localStorage.getItem('PMS_CACHED_ACCOUNTS')).toBeNull()
  expect(localStorage.getItem('PMS_LOCAL_VAULT_V1')).toBeTruthy()
}

describe('local account workflows with real encrypted storage', () => {
  it('adds, browses, searches and generates 2FA codes with the selected AES key offline, then clears visible data on switching', async () => {
    const network = vi.spyOn(axios, 'request')
    await switchDataMode('local')
    expect(accountEncryptionKey.value).toBe(activeKey)
    expect(store.aeskey).toBe(activeKey)
    expect(store.apiBaseUrl).toBe('')
    const accounts = useAccDtosStore()
    const router = await visitAddAccount()

    await fillAccount(account)
    await vi.waitFor(() => {
      expect(router.currentRoute.value.path).toBe('/Browse')
      expect(page!.findAll('.account-entry')).toHaveLength(1)
      expect(page!.get('.account-entry').text()).toContain(account.web)
    }, { timeout: 5000 })
    expect(listLocalAccounts()[0]).toMatchObject({ web: account.web, description: account.description })
    expect(accounts.accDtos[0]?.acc).not.toBe(account.acc)
    expect(accounts.accDtos[0]?.pin).not.toBe(account.pin)
    assertEncryptedStorage()

    await router.push('/Queryview')
    await flushPromises()
    await page!.get('#account-query').setValue(account.description)
    await page!.get('form').trigger('submit')
    expect(page!.findAll('.account-entry')).toHaveLength(1)
    expect(page!.get('.account-entry').text()).toContain(account.web)

    await router.push('/add-account')
    await flushPromises()
    await fillAccount(authenticator)
    await vi.waitFor(() => {
      expect(router.currentRoute.value.path).toBe('/Browse')
      expect(accounts.accDtos).toHaveLength(2)
    }, { timeout: 5000 })
    assertEncryptedStorage()

    await router.push('/2fa')
    await flushPromises()
    expect(page!.findAll('.code-row')).toHaveLength(1)
    expect(page!.get('.code-row').text()).toContain(authenticator.web)
    expect(page!.get('.digits').text()).toMatch(/^\d{3} \d{3}$/)
    expect(page!.html()).not.toContain(authenticator.pin)
    expect(page!.text()).not.toContain('Select an AES key')
    expect(network).not.toHaveBeenCalled()

    const originalVault = localStorage.getItem('PMS_LOCAL_VAULT_V1')
    store.aeskey = otherKey
    expect(accountEncryptionKey.value).toBe(otherKey)
    expect(accounts.accDtos).toEqual([])
    await waitForLocal()
    expect(page!.find('.code-row').exists()).toBe(false)
    expect(page!.text()).not.toContain(authenticator.web)
    expect(listLocalAccounts()).toHaveLength(2)
    expect(listLocalAccounts().every(row => row.decryptionFailed)).toBe(true)
    await router.push('/Browse')
    await flushPromises()
    expect(page!.findAll('.account-entry')).toHaveLength(2)
    expect(page!.text()).not.toContain(account.web)
    expect(page!.text()).not.toContain('Unlock local vault')
    expect(localStorage.getItem('PMS_LOCAL_VAULT_V1')).toBe(originalVault)
    store.aeskey = activeKey
    await waitForLocal()
    await router.push('/2fa')
    await flushPromises()
    expect(page!.get('.code-row').text()).toContain(authenticator.web)
    expect(page!.get('.digits').text()).toMatch(/^\d{3} \d{3}$/)

    await switchDataMode('remote')
    expect(localVaultUnlocked.value).toBe(false)
    expect(localVaultFieldKey.value).toBeNull()
    expect(accounts.accDtos).toEqual([])
    await flushPromises()
    expect(page!.find('.code-row').exists()).toBe(false)
    expect(page!.text()).not.toContain(authenticator.web)
    expect(localStorage.getItem('PMS_CACHED_ACCOUNTS')).toBeNull()

    await switchDataMode('local')
    expect(accounts.restoreCache()).toBe(true)
    expect(accounts.accDtos).toHaveLength(2)
    expect(verify).toHaveBeenCalledTimes(3)
    expect(network).not.toHaveBeenCalled()
    assertEncryptedStorage()
  }, 15000)
})
