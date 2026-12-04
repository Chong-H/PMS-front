import { webcrypto } from 'node:crypto'
import axios from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  addAccountAPI, backupAccountsAPI, checkAccountBackupAPI, deleteAccountAPI, getAllAccAPI,
  restoreAccountBackupAPI, rotateAccountsAPI, setRotationLockAPI, updateAccountAPI,
} from '@/api'
import { dataMode } from '@/dataMode'
import { remoteRotationBusy, remoteRotationPending, remoteRotationScope } from '@/lib/rotationGuard'
import { getAccountCode } from '@/lib/accountCodes'
import { encrypt, encryptRotationField, generateIV, hashAesKey } from '@/stores/decode'
import { store } from '@/stores/storeAuth'

const key = '0123456789abcdef'

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  dataMode.value = 'remote'
  store.apiBaseUrl = 'https://fixture.invalid///'
  store.backendAuthKey = 'test-token'
  store.aeskey = key
  remoteRotationPending.value = false
  remoteRotationBusy.value = false
  remoteRotationScope.value = null
})

afterEach(() => {
  remoteRotationPending.value = false
  remoteRotationBusy.value = false
  remoteRotationScope.value = null
  dataMode.value = 'remote'
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('remote key rotation API contract', () => {
  it('retains non-2xx status and backend reasons without exposing request credentials or Axios config', async () => {
    store.aesKeyList = JSON.stringify([key])
    const error = new axios.AxiosError('Request failed', 'ERR_BAD_RESPONSE', {
      headers: { Authorization: 'Bearer test-token' }, data: { secret: key },
    } as never, undefined, {
      status: 503, data: { success: false, message: '轮转锁设置失败', error: `仅支持 single-process；${key}；test-token` },
    } as never)
    vi.spyOn(axios, 'request').mockRejectedValue(error)
    const failure = await setRotationLockAPI(true).catch(error => error)
    expect(failure).toMatchObject({ name: 'ApiRequestError', endpoint: '/controller/rotatelock', kind: 'http', status: 503 })
    expect(failure.message).toContain('HTTP 503')
    expect(failure.message).toContain('single-process')
    expect(failure.message).not.toContain(key)
    expect(failure.message).not.toContain('test-token')
    expect(failure).not.toHaveProperty('config')
    expect(failure).not.toHaveProperty('response')
    expect(failure).not.toHaveProperty('request')
  })

  it('does not expose proxy HTML and distinguishes timeouts from confirmed HTTP failures', async () => {
    const request = vi.spyOn(axios, 'request').mockRejectedValue(new axios.AxiosError(
      'Request failed', 'ERR_BAD_RESPONSE', undefined, undefined,
      { status: 502, data: '<html><body>proxy diagnostic details</body></html>' } as never,
    ))
    const httpFailure = await checkAccountBackupAPI().catch(error => error)
    expect(httpFailure.message).toContain('HTTP 502')
    expect(httpFailure.message).not.toContain('<html>')
    expect(httpFailure.message).not.toContain('proxy diagnostic details')
    request.mockRejectedValueOnce(new axios.AxiosError('timeout', 'ECONNABORTED'))
    const timeout = await setRotationLockAPI(true).catch(error => error)
    expect(timeout).toMatchObject({ kind: 'timeout', endpoint: '/controller/rotatelock' })
    expect(timeout.message).not.toContain('HTTP 502')
  })

  it('uses the existing authenticated list and independent management endpoints', async () => {
    const request = vi.spyOn(axios, 'request').mockImplementation(async config => ({ data: {
      success: true,
      data: config.url?.endsWith('/list') ? []
        : config.url?.endsWith('/checkbackup') ? { same: true }
          : config.url?.endsWith('/rotatelock') ? config.data : undefined,
    } }) as never)
    expect(await getAllAccAPI()).toEqual([])
    await backupAccountsAPI()
    expect(await checkAccountBackupAPI()).toBe(true)
    expect(await setRotationLockAPI(true)).toBe(true)
    expect(await setRotationLockAPI(false)).toBe(false)
    await restoreAccountBackupAPI()
    expect(request.mock.calls.map(([config]) => [config.method, config.url, config.data])).toEqual([
      ['get', 'https://fixture.invalid/controller/list', undefined],
      ['post', 'https://fixture.invalid/controller/bakupto', {}],
      ['post', 'https://fixture.invalid/controller/checkbackup', {}],
      ['post', 'https://fixture.invalid/controller/rotatelock', { locked: true }],
      ['post', 'https://fixture.invalid/controller/rotatelock', { locked: false }],
      ['post', 'https://fixture.invalid/controller/bakupfrom', {}],
    ])
    for (const [config] of request.mock.calls) {
      expect(config.headers).toMatchObject({ Authorization: 'Bearer test-token', 'Content-Type': 'application/json' })
    }
  })

  it('preserves a false complete-backup comparison and rejects malformed or contradictory management replies', async () => {
    const request = vi.spyOn(axios, 'request').mockResolvedValue({ data: { success: true, data: { same: false } } })
    expect(await checkAccountBackupAPI()).toBe(false)
    for (const data of [undefined, null, {}, { same: 'true' }, { same: 1 }]) {
      request.mockResolvedValueOnce({ data: { success: true, data } })
      await expect(checkAccountBackupAPI()).rejects.toThrow()
    }
    for (const data of [undefined, null, {}, { locked: 'true' }, { locked: false }]) {
      request.mockResolvedValueOnce({ data: { success: true, data } })
      await expect(setRotationLockAPI(true)).rejects.toThrow()
    }
    request.mockResolvedValueOnce({ data: { success: true } })
    await expect(getAllAccAPI()).rejects.toThrow()
  })

  it('propagates backend management errors and never sends HTTP in local mode', async () => {
    const request = vi.spyOn(axios, 'request').mockResolvedValue({ data: { success: false, error: 'Backend refused' } })
    await expect(backupAccountsAPI()).rejects.toThrow('Backend refused')
    await expect(restoreAccountBackupAPI()).rejects.toThrow('Backend refused')
    request.mockClear()
    dataMode.value = 'local'
    for (const action of [backupAccountsAPI, checkAccountBackupAPI, () => setRotationLockAPI(true), restoreAccountBackupAPI]) {
      await expect(action()).rejects.toThrow()
    }
    expect(request).not.toHaveBeenCalled()
  })

  it('blocks ordinary writes for a pending rotation while list and rotation channels remain accessible', async () => {
    remoteRotationPending.value = true
    remoteRotationScope.value = 'https://fixture.invalid'
    const request = vi.spyOn(axios, 'request').mockResolvedValue({ data: { success: true, data: [] } })
    await expect(addAccountAPI({ web: 'blocked' })).rejects.toThrow()
    await expect(updateAccountAPI({ id: 1, description: 'blocked' })).rejects.toThrow()
    await expect(deleteAccountAPI(1)).rejects.toThrow()
    expect(request).not.toHaveBeenCalled()
    await getAllAccAPI()
    const IVacc = generateIV()
    const IVpin = generateIV()
    const row = { id: 1, acc: encryptRotationField('account', key, IVacc), IVacc,
      pin: encryptRotationField('password', key, IVpin), IVpin, keyhash: hashAesKey(key) }
    await rotateAccountsAPI([row])
    expect(request.mock.calls[1][0]).toMatchObject({ url: 'https://fixture.invalid/controller/rotate', data: { items: [row] } })
    remoteRotationScope.value = 'https://another.invalid'
    await updateAccountAPI({ id: 1, description: 'metadata only' })
    expect(request.mock.calls[2][0].data).toEqual({ id: 1, description: 'metadata only' })
  })
})

describe('account code compatibility after rotation', () => {
  it('reads both new standard Base64 GCM and older marked GCM, including a partially updated record', () => {
    const iv = generateIV()
    const fields = { id: 1, web: '2FA', acc: null, description: null, classify: '2FA', IVpin: iv }
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
    expect(getAccountCode({ ...fields, pin: encryptRotationField(secret, key, iv), keyhash: hashAesKey(key) }, key, 59_000)).toBe('287082')
    expect(getAccountCode({ ...fields, pin: encrypt(secret, key, iv), keyhash: hashAesKey(key) }, key, 59_000)).toBe('287082')
    expect(getAccountCode({ ...fields, pin: encrypt(secret, key, iv), keyhash: null }, key, 59_000)).toBe('287082')
  })
})
