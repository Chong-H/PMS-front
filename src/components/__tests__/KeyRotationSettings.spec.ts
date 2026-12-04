import { webcrypto } from 'node:crypto'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { NCheckbox, NDialogProvider } from 'naive-ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import KeyRotationSettings from '@/components/KeyRotationSettings.vue'
import { dataMode } from '@/dataMode'
import { store } from '@/stores/storeAuth'
import { setLanguage } from '@/preferences'
import { remoteRotationBusy, remoteRotationPending, remoteRotationScope } from '@/lib/rotationGuard'
import { hashAesKey } from '@/stores/decode'
import { rotationState } from '@/lib/keyRotation'

const calls = vi.hoisted(() => ({
  checkBackup: vi.fn(), lockRotation: vi.fn(), manualBackup: vi.fn(),
  refreshRotationState: vi.fn(), restoreRotation: vi.fn(), resumeRotation: vi.fn(),
  startRotation: vi.fn(), unlockRotation: vi.fn(),
}))
vi.mock('@/lib/keyRotation', async () => {
  const { reactive } = await import('vue')
  return { ...calls, rotationState: reactive({
    phase: 'idle', total: 0, completed: 0, error: '', notice: '', step: '', session: null, available: true,
  }) }
})

const oldKey = '0123456789abcdef'
const newKey = 'fedcba9876543210'
let page: VueWrapper | undefined

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  vi.clearAllMocks()
  localStorage.clear()
  localStorage.setItem('PMS_AESKEY_LIST', JSON.stringify([oldKey]))
  localStorage.setItem('PMS_AESKEY_SELECTED', '0')
  store.aeskey = oldKey
  store.aesKeyList = JSON.stringify([oldKey])
  store.apiBaseUrl = 'https://rotation-ui.invalid'
  dataMode.value = 'remote'
  remoteRotationBusy.value = false
  remoteRotationPending.value = false
  remoteRotationScope.value = null
  Object.assign(rotationState, { phase: 'idle', total: 0, completed: 0, error: '', notice: '', step: '', session: null, available: true })
  calls.checkBackup.mockResolvedValue(true)
  setLanguage('zh-CN')
})

afterEach(() => {
  page?.unmount(); page = undefined
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

function render() {
  page = mount(defineComponent({ setup: () => () => h(NDialogProvider, null, { default: () => h(KeyRotationSettings) }) }), { attachTo: document.body })
  return page
}
function button(label: string) {
  const value = page!.findAll('button').find(node => node.text() === label)
  if (!value) throw new Error('Missing button: ' + label)
  return value
}

describe('remote rotation controls', () => {
  it('never creates a backup on mount or key generation and saves a generated key without activating it', async () => {
    render()
    expect(calls.manualBackup).not.toHaveBeenCalled()
    await button('生成轮转新密钥').trigger('click')
    const generated = page!.get<HTMLInputElement>('#rotation-target-key').element.value
    expect(new TextEncoder().encode(generated)).toHaveLength(32)
    expect(generated).not.toBe(oldKey)
    expect(store.aeskey).toBe(oldKey)
    await button('保存新密钥（不激活）').trigger('click')
    expect(JSON.parse(localStorage.getItem('PMS_AESKEY_LIST')!)).toEqual([oldKey, generated])
    expect(localStorage.getItem('PMS_AESKEY_SELECTED')).toBe('0')
    expect(store.aeskey).toBe(oldKey)
    expect(calls.manualBackup).not.toHaveBeenCalled()
    expect(calls.startRotation).not.toHaveBeenCalled()
  })

  it('requires saved keys and explicit retention confirmation before starting', async () => {
    render()
    await page!.get('#rotation-target-key').setValue(newKey)
    expect(button('开始密钥轮转').attributes('disabled')).toBeDefined()
    await page!.findComponent(NCheckbox).vm.$emit('update:checked', true)
    await button('开始密钥轮转').trigger('click')
    await flushPromises()
    expect(calls.startRotation).not.toHaveBeenCalled()
    expect(page!.text()).toContain('请先保存新密钥')
    await button('保存新密钥（不激活）').trigger('click')
    await button('开始密钥轮转').trigger('click')
    await flushPromises()
    expect(calls.startRotation).toHaveBeenCalledWith(oldKey, newKey)
    expect(calls.manualBackup).not.toHaveBeenCalled()
    expect(calls.restoreRotation).not.toHaveBeenCalled()
  })

  it('provides separate backup and comparison controls and requires confirmation before restoring', async () => {
    render()
    await button('手动备份完整数据').trigger('click')
    await flushPromises()
    expect(calls.manualBackup).toHaveBeenCalledOnce()
    await button('检查完整备份').trigger('click')
    await flushPromises()
    expect(calls.checkBackup).toHaveBeenCalledOnce()
    expect(page!.text()).toContain('当前数据与备份的全部内容一致')
    await button('手动恢复完整备份').trigger('click')
    await flushPromises()
    expect(calls.restoreRotation).not.toHaveBeenCalled()
    const confirm = [...document.querySelectorAll('button')].find(node => node.textContent?.trim() === '恢复完整备份')
    expect(confirm).toBeDefined()
    confirm!.click()
    await flushPromises()
    expect(calls.restoreRotation).toHaveBeenCalledWith(oldKey)
  })

  it('shows local mode guidance without remote management controls', () => {
    dataMode.value = 'local'
    render()
    expect(page!.text()).toContain('请先切换到远端模式')
    expect(page!.findAll('button')).toHaveLength(0)
    expect(calls.manualBackup).not.toHaveBeenCalled()
  })

  it('does not apply a restore confirmation to a different server', async () => {
    render()
    await button('手动恢复完整备份').trigger('click')
    await flushPromises()
    store.apiBaseUrl = 'https://another-server.invalid'
    await flushPromises()
    const confirm = [...document.querySelectorAll('button')].find(node => node.textContent?.trim() === '恢复完整备份')
    confirm!.click()
    await flushPromises()
    expect(calls.restoreRotation).not.toHaveBeenCalled()
    expect(page!.text()).toContain('服务器或数据模式已改变')
  })

  it('imports a retained old key without activating it when pending progress and the device key list were lost', async () => {
    localStorage.removeItem('PMS_AESKEY_LIST')
    localStorage.removeItem('PMS_AESKEY_SELECTED')
    store.aeskey = null
    store.aesKeyList = ''
    remoteRotationPending.value = true
    remoteRotationScope.value = store.apiBaseUrl
    Object.assign(rotationState, { phase: 'paused', session: null, error: '无法读取轮转进度' })
    render()
    page!.get<HTMLDetailsElement>('details').element.open = true
    await page!.get('#rotation-retained-key').setValue(oldKey)
    await button('保存旧密钥（不激活）').trigger('click')
    expect(JSON.parse(localStorage.getItem('PMS_AESKEY_LIST')!)).toEqual([oldKey])
    expect(localStorage.getItem('PMS_AESKEY_SELECTED')).toBeNull()
    expect(store.aeskey).toBeNull()
    expect(remoteRotationPending.value).toBe(true)
    expect(calls.restoreRotation).not.toHaveBeenCalled()
    expect(calls.unlockRotation).not.toHaveBeenCalled()
    await button('手动恢复完整备份').trigger('click')
    await flushPromises()
    const confirm = [...document.querySelectorAll('button')].find(node => node.textContent?.trim() === '恢复完整备份')
    expect(confirm).toBeDefined()
    confirm!.click()
    await flushPromises()
    expect(calls.restoreRotation).toHaveBeenCalledWith(oldKey)
  })

  it('shows the failed preparation step and retries preparation without claiming target ciphertext was saved', async () => {
    localStorage.setItem('PMS_AESKEY_LIST', JSON.stringify([oldKey, newKey]))
    store.aesKeyList = JSON.stringify([oldKey, newKey])
    Object.assign(rotationState, { phase: 'paused', step: '锁定普通接口', session: {
      version: 1, scope: store.apiBaseUrl, oldKeyhash: '', targetKeyhash: '',
      snapshot: [], snapshotCaptured: false, table1: [], sent: false, lock: 'unknown', stage: 'locked',
    } })
    render()
    expect(page!.text()).toContain('当前步骤：锁定普通接口')
    expect(page!.text()).toContain('锁定结果尚未确认')
    expect(page!.text()).toContain('尚未保存账号快照或生成目标密文')
    expect(page!.text()).not.toContain('本次已生成')
    expect(button('重试轮转准备')).toBeDefined()
    await page!.get('#rotation-target-key').setValue(newKey)
    await page!.findComponent(NCheckbox).vm.$emit('update:checked', true)
    calls.startRotation.mockRejectedValueOnce(new Error('Preparation request failed'))
    await button('重试轮转准备').trigger('click')
    await flushPromises()
    expect(calls.startRotation).toHaveBeenCalledWith(oldKey, newKey)
    expect(calls.resumeRotation).not.toHaveBeenCalled()
    expect(calls.manualBackup).not.toHaveBeenCalled()
    rotationState.session!.lock = 'locked'
    await flushPromises()
    expect(page!.text()).toContain('普通接口已确认锁定，尚未取得完整账号快照')
    rotationState.session!.snapshotCaptured = true
    rotationState.session!.snapshot = [{ id: 1, web: null, acc: 'old', pin: 'old', IVacc: null, IVpin: null, keyhash: null, description: null, classify: null }]
    await flushPromises()
    expect(page!.text()).toContain('1 条原始密文快照，尚未生成目标密文')
    expect(page!.text()).not.toContain('本次已生成')
  })

  it('preserves the empty-vault result when the separate lock action finishes without rotating', async () => {
    calls.lockRotation.mockImplementationOnce(async () => {
      Object.assign(rotationState, { phase: 'completed', notice: '账号库为空，无需轮换；已解除锁定。' })
    })
    render()
    await button('锁定普通接口').trigger('click')
    await flushPromises()
    expect(page!.text()).toContain('账号库为空，无需轮换；已解除锁定。')
    expect(page!.text()).not.toContain('普通接口已锁定，准备轮转。')
  })

  it('resumes saved ciphertext with the target key and blocks rotation after restoration starts', async () => {
    store.aeskey = null
    localStorage.setItem('PMS_AESKEY_LIST', JSON.stringify([oldKey, newKey]))
    store.aesKeyList = JSON.stringify([oldKey, newKey])
    const session = {
      version: 1 as const, scope: store.apiBaseUrl, oldKeyhash: hashAesKey(oldKey), targetKeyhash: hashAesKey(newKey),
      snapshot: [{ id: 1, web: null, acc: 'old', pin: 'old', IVacc: null, IVpin: null, keyhash: null, description: null, classify: null }],
      snapshotCaptured: true, table1: [{ id: 1, acc: 'saved', pin: 'saved', IVacc: 'iv', IVpin: 'iv', keyhash: hashAesKey(newKey) }],
      sent: true, lock: 'locked' as const, stage: 'ready' as const, restorationRequested: false,
    }
    Object.assign(rotationState, { phase: 'paused', session, total: 1 })
    render()
    expect(button('生成轮转新密钥').attributes('disabled')).toBeDefined()
    await page!.get('#rotation-target-key').setValue(newKey)
    await page!.findComponent(NCheckbox).vm.$emit('update:checked', true)
    await button('核对并继续轮转').trigger('click')
    await flushPromises()
    expect(calls.resumeRotation).toHaveBeenCalledWith(newKey)
    expect(calls.startRotation).not.toHaveBeenCalled()
    rotationState.session!.restorationRequested = true
    await flushPromises()
    expect(page!.text()).toContain('本次已发起恢复')
    expect(button('开始密钥轮转').attributes('disabled')).toBeDefined()
  })
})
