import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { NMessageProvider } from 'naive-ui'
import { defineComponent, h } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCipheriv } from 'node:crypto'
import * as api from '@/api'
import { dataMode } from '@/dataMode'
import { AccountDto } from '@/pojo/AccountDto'
import { setLanguage } from '@/preferences'
import { useAccDtosStore } from '@/stores/accDtos'
import { store } from '@/stores/storeAuth'
import { decrypt, decryptAccountField, encrypt, generateIV, hashAesKey } from '@/stores/decode'
import AccountDisplay from '@/components/AccountDisplay.vue'
import AddAccount from '@/views/AddAccount.vue'

const key = '0123456789abcdef'
const originalScrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo')
let page: VueWrapper | undefined
let pinia: ReturnType<typeof createPinia>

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
  dataMode.value = 'remote'
  store.aeskey = key
  store.apiBaseUrl = 'https://fixture.invalid'
  pinia = createPinia()
  setActivePinia(pinia)
  vi.spyOn(api, 'getAllAccAPI').mockResolvedValue([])
  vi.spyOn(api, 'addAccountAPI').mockResolvedValue(99)
  vi.spyOn(api, 'updateAccountAPI').mockResolvedValue()
})

afterEach(() => {
  page?.unmount()
  vi.useRealTimers()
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

function input(selector: string) {
  const element = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)
  if (!element) throw new Error('Missing input: ' + selector)
  return new DOMWrapper(element)
}

function accountInput() { return input('input[placeholder="Enter a username or email"]') }
function passwordInput() { return input('input[placeholder="Enter a password or 2FA secret"]') }
function accountIv() { return input('input[aria-label="Account IV"]') }
function passwordIv() { return input('input[aria-label="Password IV"]') }

function button(label: string) {
  const element = [...document.querySelectorAll('button')].find(item => item.textContent?.trim() === label)
  if (!element) throw new Error('Missing button: ' + label)
  return new DOMWrapper(element)
}

async function regenerate(field: 'account' | 'password') {
  const element = document.querySelector<HTMLButtonElement>(`button[aria-label="Regenerate ${field} IV"]`)
  if (!element) throw new Error('Missing regenerate button: ' + field)
  await new DOMWrapper(element).trigger('click')
}

function fixture(legacy = false) {
  if (legacy) return cbcFixture()
  const IVacc = generateIV()
  const IVpin = generateIV()
  return new AccountDto(7, 'Example service', encrypt('original-user', key, IVacc),
    encrypt('original-password', key, IVpin), 'Original note', 'Work', IVacc, IVpin)
}

function cbcFixture(format: 'raw' | 'hex' | 'base64' = 'raw') {
  const accIv = Buffer.from('acc-IV-16-bytes!', 'utf8')
  const pinIv = Buffer.from('pin-IV-16-bytes!', 'utf8')
  const encodeIv = (iv: Buffer) => iv.toString(format === 'raw' ? 'utf8' : format)
  const encryptCbc = (plaintext: string, iv: Buffer) => {
    const cipher = createCipheriv('aes-128-cbc', Buffer.from(key, 'utf8'), iv)
    return Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]).toString('base64')
  }
  return new AccountDto(7, 'Example service', encryptCbc('original-user', accIv),
    encryptCbc('original-password', pinIv), 'Original note', 'Work', encodeIv(accIv), encodeIv(pinIv))
}

function unmarkedGcmFixture() {
  const account = fixture()
  account.acc = account.acc!.replace(/^gcm:/, '')
  account.pin = account.pin!.replace(/^gcm:/, '')
  return account
}

async function visitAdd() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/add-account', component: AddAccount },
      { path: '/Browse', component: defineComponent({ render: () => null }) },
    ],
  })
  await router.push('/add-account')
  page = mount(defineComponent({
    setup: () => () => h(NMessageProvider, null, { default: () => h(RouterView) }),
  }), { global: { plugins: [pinia, router] }, attachTo: document.body })
  await flushPromises()
}

async function mountAccount(account = fixture()) {
  useAccDtosStore().replaceAccounts([account])
  page = mount(defineComponent({
    setup: () => () => h(NMessageProvider, null, { default: () => h(AccountDisplay, { account }) }),
  }), { global: { plugins: [pinia] }, attachTo: document.body })
  await flushPromises()
  return account
}

async function visitEditor(account = fixture()) {
  await mountAccount(account)
  await openEditor()
  return account
}

async function openEditor() {
  await selectAction('Edit account')
}

async function selectAction(label: 'Edit account' | 'Delete account') {
  const actions = document.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')
  if (!actions) throw new Error('Missing account actions')
  await new DOMWrapper(actions).trigger('click')
  await flushPromises()
  const edit = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(item => item.textContent?.trim() === label)
  if (!edit) throw new Error('Missing account action: ' + label)
  await new DOMWrapper(edit.querySelector<HTMLElement>('.n-dropdown-option-body') ?? edit).trigger('click')
  await flushPromises()
}

async function saveEdit() {
  await button('Save changes').trigger('click')
  await flushPromises()
  expect(api.updateAccountAPI).toHaveBeenCalledOnce()
  return vi.mocked(api.updateAccountAPI).mock.calls[0]![0]
}

describe('independent credential IVs in account forms', () => {
  it('shows the account ID in the details header and hides it in editing and deletion', async () => {
    const account = fixture()
    account.id = 987654321
    await mountAccount(account)
    expect(document.querySelector('[aria-label="Account ID"]')).toBeNull()
    vi.useFakeTimers()
    await button('View').trigger('click')
    await vi.advanceTimersByTimeAsync(1100)
    await flushPromises()
    const identifier = document.querySelector('[aria-label="Account ID"]')
    expect(identifier?.textContent).toBe('ID: 987654321')
    expect(identifier?.closest('.n-drawer-header')?.textContent).toContain('Account details')
    expect(document.querySelector('.detail-heading h2')?.textContent).toBe('Example service')
    expect(document.querySelector('.detail-fields')?.textContent).toContain('original-user')
    expect(document.querySelector('.detail-fields')?.textContent).toContain('original-password')
    expect(document.querySelector('.n-drawer')?.textContent).not.toContain(account.IVacc)
    expect(document.querySelector('.n-drawer')?.textContent).not.toContain(account.IVpin)

    await button('Edit account').trigger('click')
    expect(document.querySelector('[aria-label="Account ID"]')).toBeNull()
    await button('Cancel').trigger('click')
    await vi.advanceTimersByTimeAsync(350)
    await selectAction('Delete account')
    expect(document.querySelector('.n-drawer-header')?.textContent).toContain('Delete account')
    expect(document.querySelector('[aria-label="Account ID"]')).toBeNull()
    expect(api.updateAccountAPI).not.toHaveBeenCalled()
  })

  it('shows two read-only random IVs, regenerates each independently and saves matching GCM ciphertext', async () => {
    await visitAdd()
    expect(accountIv().attributes()).toHaveProperty('readonly')
    expect(passwordIv().attributes()).toHaveProperty('readonly')
    const firstAccountIv = accountIv().element.value
    const firstPasswordIv = passwordIv().element.value
    expect(atob(firstAccountIv)).toHaveLength(12)
    expect(atob(firstPasswordIv)).toHaveLength(12)
    expect(firstAccountIv).not.toBe(firstPasswordIv)

    await accountInput().setValue('new-user')
    await passwordInput().setValue('new-password')
    const changedAccountIv = accountIv().element.value
    const changedPasswordIv = passwordIv().element.value
    expect(changedAccountIv).not.toBe(firstAccountIv)
    expect(changedPasswordIv).not.toBe(firstPasswordIv)
    await regenerate('account')
    expect(accountIv().element.value).not.toBe(changedAccountIv)
    expect(passwordIv().element.value).toBe(changedPasswordIv)
    const chosenAccountIv = accountIv().element.value
    await regenerate('password')
    expect(accountIv().element.value).toBe(chosenAccountIv)
    expect(passwordIv().element.value).not.toBe(changedPasswordIv)
    const chosenPasswordIv = passwordIv().element.value
    await page!.get('form').trigger('submit')
    await flushPromises()

    expect(api.addAccountAPI).toHaveBeenCalledOnce()
    const payload = vi.mocked(api.addAccountAPI).mock.calls[0]![0]
    expect(payload).toMatchObject({ IVacc: chosenAccountIv, IVpin: chosenPasswordIv })
    expect(payload.keyhash).toBe(hashAesKey(key))
    expect(payload.acc).not.toMatch(/^gcm:/)
    expect(payload.pin).not.toMatch(/^gcm:/)
    expect(decryptAccountField(payload.acc!, key, payload.IVacc, payload.keyhash)).toBe('new-user')
    expect(decryptAccountField(payload.pin!, key, payload.IVpin, payload.keyhash)).toBe('new-password')
  })

  it('encrypts empty credentials with both IVs when adding an account', async () => {
    await visitAdd()
    await page!.get('form').trigger('submit')
    await flushPromises()
    expect(api.addAccountAPI).toHaveBeenCalledOnce()
    const payload = vi.mocked(api.addAccountAPI).mock.calls[0]![0]
    expect(payload.IVacc).toBeTruthy()
    expect(payload.IVpin).toBeTruthy()
    expect(payload.keyhash).toBe(hashAesKey(key))
    expect(payload.acc).not.toMatch(/^gcm:/)
    expect(payload.pin).not.toMatch(/^gcm:/)
    expect(atob(payload.acc!)).toHaveLength(16)
    expect(atob(payload.pin!)).toHaveLength(16)
    expect(decryptAccountField(payload.acc!, key, payload.IVacc, payload.keyhash)).toBe('')
    expect(decryptAccountField(payload.pin!, key, payload.IVpin, payload.keyhash)).toBe('')
  })

  it('keeps the add form usable but prevents saving when its initial IV generation fails', async () => {
    vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementationOnce(() => {
      throw new Error('Random source unavailable')
    })
    await visitAdd()
    expect(accountIv().element.value).toBe('')
    expect(passwordIv().element.value).toBeTruthy()
    await page!.get('form').trigger('submit')
    await flushPromises()
    expect(api.addAccountAPI).not.toHaveBeenCalled()
    await regenerate('account')
    expect(atob(accountIv().element.value)).toHaveLength(12)
    await page!.get('form').trigger('submit')
    await flushPromises()
    expect(api.addAccountAPI).toHaveBeenCalledOnce()
  })

  it('refreshes only the edited account IV and sends only the account pair', async () => {
    const original = await visitEditor()
    expect(accountInput().element.value).toBe('original-user')
    expect(passwordInput().element.value).toBe('original-password')
    expect(accountIv().element.value).toBe(original.IVacc)
    expect(passwordIv().element.value).toBe(original.IVpin)
    await accountInput().setValue('changed-user')
    expect(accountIv().element.value).not.toBe(original.IVacc)
    expect(passwordIv().element.value).toBe(original.IVpin)
    const displayedIv = accountIv().element.value
    const patch = await saveEdit()
    expect(Object.keys(patch).sort()).toEqual(['IVacc', 'acc', 'id'])
    expect(patch.IVacc).toBe(displayedIv)
    expect(patch.acc).toMatch(/^gcm:/)
    expect(decrypt(patch.acc!, key, patch.IVacc)).toBe('changed-user')
    expect(useAccDtosStore().accDtos[0]).toMatchObject({ ...original, ...patch })
  })

  it('refreshes only the edited password IV and sends only the password pair', async () => {
    const original = await visitEditor()
    await passwordInput().setValue('changed-password')
    expect(passwordIv().element.value).not.toBe(original.IVpin)
    expect(accountIv().element.value).toBe(original.IVacc)
    const patch = await saveEdit()
    expect(Object.keys(patch).sort()).toEqual(['IVpin', 'id', 'pin'])
    expect(patch.pin).toMatch(/^gcm:/)
    expect(decrypt(patch.pin!, key, patch.IVpin)).toBe('changed-password')
  })

  it('sends both credential pairs after both plaintext fields change', async () => {
    const original = await visitEditor()
    await accountInput().setValue('both-user')
    await passwordInput().setValue('both-password')
    const patch = await saveEdit()
    expect(Object.keys(patch).sort()).toEqual(['IVacc', 'IVpin', 'acc', 'id', 'pin'])
    expect(patch.IVacc).not.toBe(original.IVacc)
    expect(patch.IVpin).not.toBe(original.IVpin)
    expect(patch.acc).toMatch(/^gcm:/)
    expect(patch.pin).toMatch(/^gcm:/)
    expect(decrypt(patch.acc!, key, patch.IVacc)).toBe('both-user')
    expect(decrypt(patch.pin!, key, patch.IVpin)).toBe('both-password')
  })

  it('sends authenticated empty ciphertext and a new IV when clearing a credential', async () => {
    const original = await visitEditor()
    await accountInput().setValue('')
    const patch = await saveEdit()
    expect(Object.keys(patch).sort()).toEqual(['IVacc', 'acc', 'id'])
    expect(patch.IVacc).not.toBe(original.IVacc)
    expect(patch.acc).toMatch(/^gcm:/)
    expect(atob(patch.acc!.slice('gcm:'.length))).toHaveLength(16)
    expect(decrypt(patch.acc!, key, patch.IVacc)).toBe('')
  })

  it('blocks credential submission after random IV generation fails, then recovers with a fresh IV', async () => {
    const original = await visitEditor()
    vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementationOnce(() => {
      throw new Error('Random source unavailable')
    })
    await accountInput().setValue('needs-fresh-IV')
    expect(accountIv().element.value).toBe('')
    await button('Save changes').trigger('click')
    await flushPromises()
    expect(api.updateAccountAPI).not.toHaveBeenCalled()
    await regenerate('account')
    expect(accountIv().element.value).not.toBe(original.IVacc)
    expect(atob(accountIv().element.value)).toHaveLength(12)
    const patch = await saveEdit()
    expect(patch.acc).toMatch(/^gcm:/)
    expect(decrypt(patch.acc!, key, patch.IVacc)).toBe('needs-fresh-IV')
  })

  it('sends an exact metadata-only patch and preserves both ciphertexts and IVs', async () => {
    const original = await visitEditor()
    await input('input[placeholder="Enter a website or app name"]').setValue('Renamed service')
    await input('input[placeholder="Type a new category or select an existing one"]').setValue('Personal')
    await input('textarea[placeholder="Add a searchable note"]').setValue('Changed note')
    expect(accountIv().element.value).toBe(original.IVacc)
    expect(passwordIv().element.value).toBe(original.IVpin)
    const patch = await saveEdit()
    expect(patch).toEqual({ id: 7, web: 'Renamed service', classify: 'Personal', description: 'Changed note' })
    expect(useAccDtosStore().accDtos[0]).toMatchObject({
      acc: original.acc, pin: original.pin, IVacc: original.IVacc, IVpin: original.IVpin,
    })
  })

  it.each(['account', 'password'] as const)('re-encrypts just the %s pair when its IV is manually regenerated', async field => {
    const original = await visitEditor()
    await regenerate(field)
    const patch = await saveEdit()
    if (field === 'account') {
      expect(Object.keys(patch).sort()).toEqual(['IVacc', 'acc', 'id'])
      expect(patch.IVacc).not.toBe(original.IVacc)
      expect(patch.acc).not.toBe(original.acc)
      expect(patch.acc).toMatch(/^gcm:/)
      expect(decrypt(patch.acc!, key, patch.IVacc)).toBe('original-user')
    } else {
      expect(Object.keys(patch).sort()).toEqual(['IVpin', 'id', 'pin'])
      expect(patch.IVpin).not.toBe(original.IVpin)
      expect(patch.pin).not.toBe(original.pin)
      expect(patch.pin).toMatch(/^gcm:/)
      expect(decrypt(patch.pin!, key, patch.IVpin)).toBe('original-password')
    }
  })

  it('keeps legacy CBC credentials unchanged for a metadata-only edit', async () => {
    const original = await visitEditor(fixture(true))
    expect(original.acc).not.toMatch(/^gcm:/)
    expect(original.pin).not.toMatch(/^gcm:/)
    expect(accountInput().element.value).toBe('original-user')
    expect(passwordInput().element.value).toBe('original-password')
    expect(accountIv().element.value).toBe(original.IVacc)
    expect(passwordIv().element.value).toBe(original.IVpin)
    await input('textarea[placeholder="Add a searchable note"]').setValue('Legacy note')
    expect(await saveEdit()).toEqual({ id: 7, description: 'Legacy note' })
    expect(useAccDtosStore().accDtos[0]).toMatchObject({ acc: original.acc, pin: original.pin })
    expect(useAccDtosStore().accDtos[0]!.acc).not.toMatch(/^gcm:/)
    expect(useAccDtosStore().accDtos[0]!.pin).not.toMatch(/^gcm:/)
  })

  it('migrates only the changed legacy CBC account field to GCM', async () => {
    const original = await visitEditor(fixture(true))
    await accountInput().setValue('migrated-user')
    expect(accountIv().element.value).not.toBe(original.IVacc)
    expect(passwordIv().element.value).toBe(original.IVpin)
    const patch = await saveEdit()
    expect(Object.keys(patch).sort()).toEqual(['IVacc', 'acc', 'id'])
    expect(patch.acc).toMatch(/^gcm:/)
    expect(decrypt(patch.acc!, key, patch.IVacc)).toBe('migrated-user')
    expect(useAccDtosStore().accDtos[0]).toMatchObject({ pin: original.pin, IVpin: original.IVpin })
    expect(useAccDtosStore().accDtos[0]!.pin).not.toMatch(/^gcm:/)
  })

  it.each(['hex', 'base64'] as const)('reads CBC using the stored %s IVs and sends only metadata when no credential changes', async format => {
    const original = await visitEditor(cbcFixture(format))
    expect(original.acc).not.toMatch(/^gcm:/)
    expect(original.pin).not.toMatch(/^gcm:/)
    expect(accountInput().element.value).toBe('original-user')
    expect(passwordInput().element.value).toBe('original-password')
    expect(accountInput().attributes()).not.toHaveProperty('disabled')
    expect(passwordInput().attributes()).not.toHaveProperty('disabled')
    expect(accountIv().element.value).toBe(original.IVacc)
    expect(passwordIv().element.value).toBe(original.IVpin)

    await input('textarea[placeholder="Add a searchable note"]').setValue('Stored-IV CBC note')
    expect(await saveEdit()).toEqual({ id: 7, description: 'Stored-IV CBC note' })
    expect(useAccDtosStore().accDtos[0]).toMatchObject({
      acc: original.acc, pin: original.pin, IVacc: original.IVacc, IVpin: original.IVpin,
    })
  })

  it('migrates one CBC field while retaining and reopening the other field with its stored IV', async () => {
    const original = await visitEditor(cbcFixture())
    expect(accountInput().element.value).toBe('original-user')
    expect(passwordInput().element.value).toBe('original-password')
    await accountInput().setValue('CBC-migrated-user')
    const newAccountIv = accountIv().element.value
    expect(newAccountIv).not.toBe(original.IVacc)
    expect(atob(newAccountIv)).toHaveLength(12)
    expect(passwordIv().element.value).toBe(original.IVpin)

    const patch = await saveEdit()
    expect(Object.keys(patch).sort()).toEqual(['IVacc', 'acc', 'id'])
    expect(patch.IVacc).toBe(newAccountIv)
    expect(patch.acc).toMatch(/^gcm:/)
    expect(decrypt(patch.acc!, key, patch.IVacc)).toBe('CBC-migrated-user')
    const saved = useAccDtosStore().accDtos[0]!
    expect(saved).toMatchObject({ pin: original.pin, IVpin: original.IVpin })
    expect(saved.pin).not.toMatch(/^gcm:/)

    page!.unmount()
    page = undefined
    document.body.innerHTML = ''
    await visitEditor(saved)
    expect(accountInput().element.value).toBe('CBC-migrated-user')
    expect(passwordInput().element.value).toBe('original-password')
    expect(accountIv().element.value).toBe(newAccountIv)
    expect(passwordIv().element.value).toBe(original.IVpin)
    expect(accountInput().attributes()).not.toHaveProperty('disabled')
    expect(passwordInput().attributes()).not.toHaveProperty('disabled')
    expect(api.updateAccountAPI).toHaveBeenCalledOnce()
  })

  it('rejects GCM fields without their algorithm prefix and preserves them during metadata edits', async () => {
    const original = await visitEditor(unmarkedGcmFixture())
    expect(original.acc).not.toMatch(/^gcm:/)
    expect(original.pin).not.toMatch(/^gcm:/)
    expect(accountInput().element.value).toBe('')
    expect(passwordInput().element.value).toBe('')
    expect(accountInput().attributes()).toHaveProperty('disabled')
    expect(passwordInput().attributes()).toHaveProperty('disabled')
    expect(document.querySelector('button[aria-label="Regenerate account IV"]')?.hasAttribute('disabled')).toBe(true)
    expect(document.querySelector('button[aria-label="Regenerate password IV"]')?.hasAttribute('disabled')).toBe(true)

    await input('textarea[placeholder="Add a searchable note"]').setValue('Early GCM note')
    expect(await saveEdit()).toEqual({ id: 7, description: 'Early GCM note' })
    expect(useAccDtosStore().accDtos[0]).toMatchObject({
      acc: original.acc, pin: original.pin, IVacc: original.IVacc, IVpin: original.IVpin,
    })
  })

  it('reads rotated standard Base64 GCM and preserves keyhash on an exact metadata-only edit', async () => {
    const original = unmarkedGcmFixture()
    original.keyhash = hashAesKey(key)
    await visitEditor(original)
    expect(accountInput().element.value).toBe('original-user')
    expect(passwordInput().element.value).toBe('original-password')
    await input('textarea[placeholder="Add a searchable note"]').setValue('Rotated note')
    expect(await saveEdit()).toEqual({ id: 7, description: 'Rotated note' })
    expect(useAccDtosStore().accDtos[0]).toMatchObject({
      acc: original.acc, pin: original.pin, IVacc: original.IVacc, IVpin: original.IVpin, keyhash: original.keyhash,
    })
  })

  it('keeps hash and the other rotated field when a single credential is edited', async () => {
    const original = unmarkedGcmFixture()
    original.keyhash = hashAesKey(key)
    await visitEditor(original)
    await accountInput().setValue('updated rotated user')
    const patch = await saveEdit()
    expect(Object.keys(patch).sort()).toEqual(['IVacc', 'acc', 'id'])
    expect(patch.acc).not.toMatch(/^gcm:/)
    expect(decryptAccountField(patch.acc!, key, patch.IVacc, original.keyhash)).toBe('updated rotated user')
    const saved = useAccDtosStore().accDtos[0]!
    expect(saved).toMatchObject({ pin: original.pin, IVpin: original.IVpin, keyhash: original.keyhash })
    page!.unmount()
    page = undefined
    document.body.innerHTML = ''
    await visitEditor(saved)
    expect(accountInput().element.value).toBe('updated rotated user')
    expect(passwordInput().element.value).toBe('original-password')
  })

  it('does not guess a missing stored CBC IV or overwrite the unreadable fields', async () => {
    const original = cbcFixture()
    original.IVacc = null
    original.IVpin = null
    await visitEditor(original)
    expect(accountInput().element.value).toBe('')
    expect(passwordInput().element.value).toBe('')
    expect(accountInput().attributes()).toHaveProperty('disabled')
    expect(passwordInput().attributes()).toHaveProperty('disabled')
    await input('textarea[placeholder="Add a searchable note"]').setValue('Missing IV note')
    expect(await saveEdit()).toEqual({ id: 7, description: 'Missing IV note' })
    expect(useAccDtosStore().accDtos[0]).toMatchObject({
      acc: original.acc, pin: original.pin, IVacc: null, IVpin: null,
    })
  })

  it('discards cancelled credential changes and restores original plaintext and IVs when reopened', async () => {
    const original = await visitEditor()
    await accountInput().setValue('cancelled-user')
    await regenerate('password')
    await button('Cancel').trigger('click')
    await flushPromises()
    expect(api.updateAccountAPI).not.toHaveBeenCalled()
    await openEditor()
    expect(accountInput().element.value).toBe('original-user')
    expect(passwordInput().element.value).toBe('original-password')
    expect(accountIv().element.value).toBe(original.IVacc)
    expect(passwordIv().element.value).toBe(original.IVpin)
  })

  it('does not overwrite an unreadable credential while allowing metadata changes', async () => {
    const original = fixture()
    original.acc = encrypt('other-key-user', 'fedcba9876543210', original.IVacc)
    await visitEditor(original)
    expect(accountInput().attributes()).toHaveProperty('disabled')
    expect(document.querySelector('button[aria-label="Regenerate account IV"]')?.hasAttribute('disabled')).toBe(true)
    expect(passwordInput().attributes()).not.toHaveProperty('disabled')
    await input('textarea[placeholder="Add a searchable note"]').setValue('Safe metadata edit')
    expect(await saveEdit()).toEqual({ id: 7, description: 'Safe metadata edit' })
    expect(useAccDtosStore().accDtos[0]).toMatchObject({ acc: original.acc, IVacc: original.IVacc })
  })
})
