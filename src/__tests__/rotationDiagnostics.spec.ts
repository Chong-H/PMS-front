import { webcrypto } from 'node:crypto'
import axios, { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dataMode } from '@/dataMode'
import { checkBackup, lockRotation, refreshRotationState, rotationState, startRotation } from '@/lib/keyRotation'
import { remoteRotationBusy, remoteRotationPending, remoteRotationScope } from '@/lib/rotationGuard'
import { setLanguage } from '@/preferences'
import { encrypt, generateIV } from '@/stores/decode'
import { store } from '@/stores/storeAuth'

const server = 'https://diagnostic.fixture.invalid'
const endpoint = '/controller/rotatelock'
const journalKey = 'PMS_KEY_ROTATION_V1:' + encodeURIComponent(server)
const oldKey = '0123456789abcdef'
const newKey = 'fedcba9876543210fedcba9876543210'
const deploymentReason = '轮转锁仅支持明确配置 PMS_ROTATION_LOCK_MODE=single-process 的单进程常驻部署；Vercel 多实例不支持此锁'

type Failure = { status?: number; code: string; reason: string; fragments: string[]; messageOnly?: boolean }
const failures: [string, Failure][] = [
  ['unsupported deployment', { status: 503, code: AxiosError.ERR_BAD_RESPONSE, reason: deploymentReason,
    fragments: ['HTTP 503', endpoint, 'single-process', '单进程常驻部署', 'Vercel 多实例不支持此锁'] }],
  ['unauthorized', { status: 401, code: AxiosError.ERR_BAD_REQUEST, reason: '未经授权的访问：API Key 无效或未提供',
    fragments: ['HTTP 401', endpoint, 'API Key 无效或未提供'], messageOnly: true }],
  ['backup changed before lock', { status: 409, code: AxiosError.ERR_BAD_REQUEST, reason: '备份与当前数据不一致，请先手动重新备份再开始轮转',
    fragments: ['HTTP 409', endpoint, '备份与当前数据不一致'] }],
  ['timeout', { code: AxiosError.ECONNABORTED, reason: '', fragments: [endpoint, '请求超时', '请求中断不表示回滚'] }],
  ['network error', { code: AxiosError.ERR_NETWORK, reason: '', fragments: [endpoint, '未收到可读取的服务器响应', '请求中断不表示回滚'] }],
]

function axiosFailure(config: InternalAxiosRequestConfig, failure: Failure) {
  return new AxiosError(
    'Internal transport fixture text should never replace the displayable backend reason',
    failure.code,
    config,
    undefined,
    failure.status === undefined ? undefined : {
      status: failure.status, statusText: 'Fixture failure', headers: new AxiosHeaders(), config,
      data: failure.messageOnly
        ? { success: false, message: failure.reason }
        : { success: false, message: '轮转锁设置失败', error: failure.reason },
    },
  )
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  setLanguage('zh-CN')
  localStorage.clear()
  dataMode.value = 'remote'
  store.apiBaseUrl = server
  store.backendAuthKey = 'fixture-auth-token'
  store.aeskey = oldKey
  store.aesKeyList = JSON.stringify([oldKey, newKey])
  localStorage.setItem('PMS_AESKEY_LIST', store.aesKeyList)
  localStorage.setItem('PMS_AESKEY_SELECTED', '0')
  remoteRotationBusy.value = false
  remoteRotationPending.value = false
  remoteRotationScope.value = null
  refreshRotationState()
})

afterEach(() => {
  vi.restoreAllMocks()
  remoteRotationBusy.value = false
  remoteRotationPending.value = false
  remoteRotationScope.value = null
  localStorage.clear()
  refreshRotationState()
  store.backendAuthKey = ''
  vi.unstubAllGlobals()
})

describe('rotation diagnostics through the real API adapter', () => {
  it.each(failures)('preserves %s diagnostics at the lock step and retries preparation without sending or unlocking', async (_label, failure) => {
    const IVacc = generateIV()
    const IVpin = generateIV()
    const row = { id: 1, web: 'Fixture', acc: encrypt('fixture-account', oldKey, IVacc), IVacc,
      pin: encrypt('fixture-password', oldKey, IVpin), IVpin, keyhash: null, description: null, classify: 'Work' }
    let lockAvailable = false
    const request = vi.spyOn(axios, 'request').mockImplementation(async config => {
      if (config.url === server + '/controller/checkbackup' && config.method === 'post') {
        expect(config.data).toEqual({})
        return { data: { success: true, message: '备份检查完成', data: { same: true } } } as never
      }
      if (config.url === server + endpoint && config.method === 'post' && (config.data as { locked?: boolean } | undefined)?.locked === true) {
        if (!lockAvailable) throw axiosFailure(config as InternalAxiosRequestConfig, failure)
        return { data: { success: true, message: '普通业务接口已锁定', data: { locked: true } } } as never
      }
      if (config.url === server + '/controller/list' && config.method === 'get') {
        return { data: { success: true, data: [row] } } as never
      }
      throw new Error('Unexpected HTTP fixture request: ' + config.method + ' ' + config.url)
    })

    // This reproduces the screenshot: the independent backup check is successful.
    expect(await checkBackup()).toBe(true)
    expect(rotationState.notice).toContain('全部内容一致')
    let rejection: unknown
    try { await startRotation(oldKey, newKey) } catch (error) { rejection = error }
    expect(rejection).toBeInstanceOf(Error)
    for (const fragment of failure.fragments) {
      expect((rejection as Error).message).toContain(fragment)
      expect(rotationState.error).toContain(fragment)
    }
    expect(rotationState.error).not.toContain('Internal transport fixture text')
    expect(rotationState.error).not.toContain('fixture-auth-token')
    expect(rotationState.error).not.toContain(oldKey)
    expect(rotationState.error).not.toContain(newKey)
    expect(rotationState.step).toBe('锁定普通接口')
    expect(rotationState.phase).toBe('paused')
    expect(rotationState.total).toBe(0)
    expect(rotationState.session).toMatchObject({ snapshotCaptured: false, snapshot: [], table1: [], sent: false, lock: 'unknown' })
    expect(localStorage.getItem(journalKey)).not.toBeNull()
    expect(remoteRotationPending.value).toBe(true)
    expect(store.aeskey).toBe(oldKey)
    expect(localStorage.getItem('PMS_AESKEY_SELECTED')).toBe('0')
    expect(request.mock.calls.map(([config]) => config.url)).toEqual([
      server + '/controller/checkbackup', server + '/controller/checkbackup', server + endpoint,
    ])

    const callsBeforeRefresh = request.mock.calls.length
    refreshRotationState()
    expect(request.mock.calls).toHaveLength(callsBeforeRefresh)
    expect(rotationState.phase).toBe('paused')
    expect(rotationState.session?.snapshotCaptured).toBe(false)
    // After correcting the server/network cause, an explicit preparation retry is allowed.
    lockAvailable = true
    await lockRotation()
    expect(rotationState.session).toMatchObject({ snapshotCaptured: true, table1: [], sent: false, lock: 'locked' })
    expect(rotationState.total).toBe(1)
    expect(rotationState.phase).toBe('paused')
    expect(store.aeskey).toBe(oldKey)
    expect(localStorage.getItem(journalKey)).not.toBeNull()
    expect(request.mock.calls.slice(callsBeforeRefresh).map(([config]) => config.url)).toEqual([
      server + '/controller/checkbackup', server + endpoint, server + '/controller/list',
    ])
    expect(request.mock.calls.filter(([config]) => /\/(?:rotate|bakupto|bakupfrom)$/.test(config.url ?? ''))).toEqual([])
    expect(request.mock.calls.filter(([config]) => config.url === server + endpoint && (config.data as { locked?: boolean } | undefined)?.locked === false)).toEqual([])
  })
})
