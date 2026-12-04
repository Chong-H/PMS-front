import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { NDialogProvider, NMessageProvider } from 'naive-ui'
import { defineComponent, h, type Component } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from '@/api'
import { AccountDto } from '@/pojo/AccountDto'
import { setLanguage } from '@/preferences'
import { useAccDtosStore } from '@/stores/accDtos'
import { store } from '@/stores/storeAuth'
import AddAccount from '@/views/AddAccount.vue'
import BrowseView from '@/views/BrowseView.vue'

let page: VueWrapper | undefined
let pinia: ReturnType<typeof createPinia>
const fixtures = [
  new AccountDto(1, 'Work mail', null, null, null, 'Work'),
  new AccountDto(2, 'Work calendar', null, null, null, 'Work'),
  new AccountDto(3, 'Personal mail', null, null, null, 'Personal'),
  new AccountDto(4, 'No category'),
  new AccountDto(5, 'Empty category', null, null, null, '  '),
]
const originalScrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo')

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() })
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false, media, onchange: null,
    addListener: vi.fn(), removeListener: vi.fn(),
    addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
  }))
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  localStorage.clear()
  setLanguage('en')
  store.aeskey = '0123456789abcdef'
  store.apiBaseUrl = 'https://fixture.invalid'
  pinia = createPinia()
  setActivePinia(pinia)
  vi.spyOn(api, 'getAllAccAPI').mockResolvedValue(fixtures)
  vi.spyOn(api, 'addAccountAPI').mockResolvedValue(99)
})

afterEach(() => {
  page?.unmount()
  page = undefined
  document.body.innerHTML = ''
  localStorage.clear()
  store.aeskey = null
  store.apiBaseUrl = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  if (originalScrollTo) Object.defineProperty(HTMLElement.prototype, 'scrollTo', originalScrollTo)
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo')
})

async function visit(component: Component, path: '/add-account' | '/Browse') {
  const stub = defineComponent({ render: () => null })
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/add-account', component: path === '/add-account' ? component : stub },
      { path: '/Browse', component: path === '/Browse' ? component : stub },
    ],
  })
  await router.push(path)
  page = mount(defineComponent({
    setup: () => () => h(NMessageProvider, null, {
      default: () => h(NDialogProvider, null, { default: () => h(RouterView) }),
    }),
  }), { global: { plugins: [pinia, router] }, attachTo: document.body })
  await flushPromises()
  return page
}

function button(label: string) {
  const match = page!.findAll('button').find(item => item.text() === label)
  if (!match) throw new Error('Missing button: ' + label)
  return match
}

describe('account category input', () => {
  it('shows an unreadable record without edit or delete actions when its AES key does not match', async () => {
    useAccDtosStore().replaceAccounts([{
      id: 8, web: null, acc: null, pin: null, description: null, classify: null, decryptionFailed: true,
    }])
    const wrapper = await visit(BrowseView, '/Browse')
    expect(wrapper.text()).toContain('Unreadable record')
    expect(wrapper.text()).toContain('original ciphertext is preserved')
    expect(wrapper.find('.entry-actions').exists()).toBe(false)
  })

  it('selects a deduplicated existing category, then saves new typed text without requiring Enter', async () => {
    useAccDtosStore().replaceAccounts(fixtures)
    await visit(AddAccount, '/add-account')
    expect(api.getAllAccAPI).not.toHaveBeenCalled()
    await page!.get('.category-picker').trigger('click')
    await flushPromises()
    const input = page!.get<HTMLInputElement>('input[placeholder="Type a new category or select an existing one"]')
    expect(useAccDtosStore().categories).toEqual(['Personal', 'Work'])
    await input.trigger('keydown', { key: 'ArrowDown' })
    await input.trigger('keydown', { key: 'Enter' })
    expect(['Personal', 'Work']).toContain(input.element.value)
    await input.setValue('My new category')
    await page!.get('form').trigger('submit')
    await flushPromises()
    expect(api.addAccountAPI).toHaveBeenCalledWith(expect.objectContaining({ classify: 'My new category' }))
  })

  it('restores cached categories when opening Add account directly', async () => {
    api.saveAccountsToCache(fixtures)
    await visit(AddAccount, '/add-account')
    expect(useAccDtosStore().categories).toEqual(['Personal', 'Work'])
    expect(api.getAllAccAPI).not.toHaveBeenCalled()
    expect(page!.find('.category-picker').exists()).toBe(true)
  })

  it('loads existing categories once when there is no cache', async () => {
    await visit(AddAccount, '/add-account')
    expect(api.getAllAccAPI).toHaveBeenCalledOnce()
    expect(useAccDtosStore().categories).toEqual(['Personal', 'Work'])
    expect(page!.find('.category-picker').exists()).toBe(true)
  })

  it('keeps manual entry usable after existing categories fail to load', async () => {
    vi.mocked(api.getAllAccAPI).mockRejectedValueOnce(new Error('offline'))
    await visit(AddAccount, '/add-account')
    await page!.get('input[placeholder="Type a new category or select an existing one"]').setValue('Offline category')
    await page!.get('form').trigger('submit')
    await flushPromises()
    expect(api.addAccountAPI).toHaveBeenCalledWith(expect.objectContaining({ classify: 'Offline category' }))
  })
})

describe('collapsible browse categories', () => {
  it('expands and collapses without losing the selected category or matching accounts', async () => {
    useAccDtosStore().replaceAccounts(fixtures)
    await visit(BrowseView, '/Browse')
    expect(page!.get('.filter-toggle').attributes('aria-expanded')).toBe('false')
    await page!.get('.filter-toggle').trigger('click')
    expect(page!.get('.filter-toggle').attributes('aria-expanded')).toBe('true')
    await button('Work').trigger('click')
    expect(page!.findAll('.account-entry')).toHaveLength(2)
    await page!.get('.filter-toggle').trigger('click')
    expect(button('Work').attributes('aria-pressed')).toBe('true')
    expect(page!.get('.filter-toggle').attributes('aria-expanded')).toBe('false')
    expect(page!.findAll('.account-entry')).toHaveLength(2)
    await button('All').trigger('click')
    expect(page!.findAll('.account-entry')).toHaveLength(5)
  })

  it('still refreshes from the list toolbar and replaces stale categories', async () => {
    useAccDtosStore().replaceAccounts(fixtures)
    await visit(BrowseView, '/Browse')
    vi.mocked(api.getAllAccAPI).mockResolvedValueOnce([new AccountDto(6, 'New service', null, null, null, 'New')])
    await button('Refresh accounts').trigger('click')
    await flushPromises()
    expect(api.getAllAccAPI).toHaveBeenCalledOnce()
    expect(useAccDtosStore().categories).toEqual(['New'])
    expect(page!.get('.account-entry').text()).toContain('New service')
    expect(button('New').attributes('aria-pressed')).toBe('true')
  })
})
