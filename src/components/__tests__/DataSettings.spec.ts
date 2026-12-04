import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { NMessageProvider } from 'naive-ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { h } from 'vue'
import DataSettings from '@/components/DataSettings.vue'
import { dataMode } from '@/dataMode'
import { saveEncryptedBackup } from '@/lib/exportBackup'
import { exportLocalVaultSnapshot, localVaultReadError, localVaultUnreadableCount } from '@/lib/localVault'
import { changeDataMode, importLocalWorkspaceBackup, legacyVaultMigrationNeeded, openLocalWorkspace } from '@/localSecurity'
import { store } from '@/stores/storeAuth'
import { setLanguage } from '@/preferences'

vi.mock('@/dataMode', async () => ({ dataMode: (await import('vue')).ref('remote') }))
vi.mock('@/lib/localVault', async () => {
  const { ref } = await import('vue')
  return { exportLocalVaultSnapshot: vi.fn(), localVaultReadError: ref(''), localVaultUnreadableCount: ref(0) }
})
vi.mock('@/localSecurity', () => ({ changeDataMode: vi.fn(), importLocalWorkspaceBackup: vi.fn(), legacyVaultMigrationNeeded: vi.fn(), openLocalWorkspace: vi.fn() }))
vi.mock('@/lib/exportBackup', () => ({ saveEncryptedBackup: vi.fn() }))
let page: VueWrapper | undefined
function mountPage() {
  page = mount(() => h(NMessageProvider, null, { default: () => h(DataSettings) }), {
    global: { stubs: { RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' } } },
  })
  return page
}
async function click(label: string) {
  const button = page!.findAll('button').find(item => item.text() === label)
  if (!button) throw new Error('Missing button: ' + label)
  await button.trigger('click'); await flushPromises()
}
async function chooseBackup(contents = '{"version":3,"records":[]}') {
  const file = new File([contents], 'vault.json', { type: 'application/json' })
  const text = vi.fn().mockResolvedValue(contents)
  Object.defineProperty(file, 'text', { value: text })
  const input = page!.get<HTMLInputElement>('#local-backup-file')
  Object.defineProperty(input.element, 'files', { configurable: true, value: [file] })
  await input.trigger('change')
  return { file, text }
}
beforeEach(() => {
  vi.clearAllMocks()
  setLanguage('en'); dataMode.value = 'remote'; store.aeskey = 'fixture active AES key'
  localVaultReadError.value = ''; localVaultUnreadableCount.value = 0
  vi.mocked(changeDataMode).mockImplementation(async mode => { dataMode.value = mode })
  vi.mocked(importLocalWorkspaceBackup).mockResolvedValue({ imported: 2, skipped: 1 })
  vi.mocked(legacyVaultMigrationNeeded).mockReturnValue(false)
  vi.mocked(openLocalWorkspace).mockResolvedValue()
  vi.mocked(exportLocalVaultSnapshot).mockReturnValue('{"version":3,"records":["ciphertext"]}')
  vi.mocked(saveEncryptedBackup).mockResolvedValue(true)
})
afterEach(() => { page?.unmount(); page = undefined; store.aeskey = null })

describe('data mode verification and mergeable vault backups', () => {
  it('waits for system verification before switching and does not verify the current mode again', async () => {
    let finish!: () => void
    vi.mocked(changeDataMode).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const wrapper = mountPage()
    await wrapper.get('input[type=radio][value=remote]').setValue(true)
    expect(changeDataMode).not.toHaveBeenCalled()
    await wrapper.get('input[type=radio][value=local]').setValue(true)
    expect(changeDataMode).toHaveBeenCalledWith('local')
    expect(dataMode.value).toBe('remote')
    dataMode.value = 'local'; finish(); await flushPromises()
    await wrapper.get('input[type=radio][value=remote]').setValue(true)
    expect(changeDataMode).toHaveBeenLastCalledWith('remote')
  })

  it('keeps the previous mode and shows the system failure', async () => {
    vi.mocked(changeDataMode).mockRejectedValueOnce(new Error('System verification cancelled'))
    const wrapper = mountPage()
    await wrapper.get('input[type=radio][value=local]').setValue(true); await flushPromises()
    expect(dataMode.value).toBe('remote')
    expect(wrapper.text()).toContain('System verification cancelled')
  })

  it('shows unreadable records without a separate vault unlock flow or automatic legacy prompts', () => {
    dataMode.value = 'local'; localVaultUnreadableCount.value = 3
    const wrapper = mountPage()
    expect(wrapper.text()).toContain('3 records cannot be decrypted')
    expect(wrapper.text()).not.toContain('Locked')
    expect(wrapper.findAll('button').map(button => button.text())).not.toContain('Lock vault')
    expect(openLocalWorkspace).not.toHaveBeenCalled()
    expect(wrapper.find('#local-backup-file').exists()).toBe(true)
  })

  it('keeps import visible and exports raw encrypted records without a matching active AES key', async () => {
    store.aeskey = null
    const wrapper = mountPage()
    expect(wrapper.find('#local-backup-file').exists()).toBe(true)
    expect(wrapper.find('a[href="/settings/keys"]').exists()).toBe(true)
    expect(wrapper.find('#local-export-password').exists()).toBe(false)
    await click('Export encrypted backup')
    expect(exportLocalVaultSnapshot).toHaveBeenCalledOnce()
    expect(saveEncryptedBackup).toHaveBeenCalledWith('{"version":3,"records":["ciphertext"]}')
  })

  it('imports and merges current backups without credentials or changing data mode', async () => {
    store.aeskey = null
    const wrapper = mountPage()
    await chooseBackup(); await wrapper.get('form').trigger('submit'); await flushPromises()
    expect(importLocalWorkspaceBackup).toHaveBeenCalledWith({ contents: '{"version":3,"records":[]}', password: undefined })
    expect(dataMode.value).toBe('remote')
    expect(changeDataMode).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('Imported 2 records; skipped 1 duplicates.')
    expect(wrapper.find('#local-backup-file').exists()).toBe(true)
  })

  it('passes an optional legacy key or password and clears it after importing', async () => {
    const wrapper = mountPage()
    await chooseBackup('{"version":2,"ciphertext":"old"}')
    await wrapper.get('#local-backup-password').setValue('original legacy key')
    await wrapper.get('form').trigger('submit'); await flushPromises()
    expect(importLocalWorkspaceBackup).toHaveBeenCalledWith({ contents: '{"version":2,"ciphertext":"old"}', password: 'original legacy key' })
    expect(wrapper.get<HTMLInputElement>('#local-backup-password').element.value).toBe('')
  })

  it('shows current-vault migration only for a detected legacy read failure and runs it on request', async () => {
    dataMode.value = 'local'; localVaultReadError.value = 'Legacy format needs conversion'
    vi.mocked(legacyVaultMigrationNeeded).mockReturnValue(true)
    const wrapper = mountPage()
    expect(openLocalWorkspace).not.toHaveBeenCalled()
    await wrapper.get('#legacy-vault-password').setValue('original master password')
    await wrapper.findAll('form')[0].trigger('submit'); await flushPromises()
    expect(openLocalWorkspace).toHaveBeenCalledWith({ legacyPassword: 'original master password' })
    expect(wrapper.get<HTMLInputElement>('#legacy-vault-password').element.value).toBe('')
  })

  it('does not present a legacy conversion action for a current-format read error', () => {
    dataMode.value = 'local'; localVaultReadError.value = 'Damaged record'
    const wrapper = mountPage()
    expect(wrapper.text()).toContain('Damaged record')
    expect(wrapper.find('#legacy-vault-password').exists()).toBe(false)
  })

  it('preserves the selected backup on import failure so it can be retried', async () => {
    vi.mocked(importLocalWorkspaceBackup).mockRejectedValueOnce(new Error('Backup could not be decrypted'))
    const wrapper = mountPage(); await chooseBackup()
    await wrapper.get('form').trigger('submit'); await flushPromises()
    expect(wrapper.text()).toContain('Backup could not be decrypted')
    await wrapper.get('form').trigger('submit'); await flushPromises()
    expect(importLocalWorkspaceBackup).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('Imported 2 records')
  })

  it('rejects oversized backups before reading or importing them', async () => {
    const wrapper = mountPage(); const { file, text } = await chooseBackup()
    Object.defineProperty(file, 'size', { value: 21 * 1024 * 1024 })
    await wrapper.get('#local-backup-file').trigger('change')
    expect(wrapper.text()).toContain('20 MB or smaller')
    await wrapper.get('form').trigger('submit'); await flushPromises()
    expect(text).not.toHaveBeenCalled(); expect(importLocalWorkspaceBackup).not.toHaveBeenCalled()
  })
})
