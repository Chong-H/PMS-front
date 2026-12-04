import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountDto } from '@/pojo/AccountDto'

const api = vi.hoisted(() => ({
  backupAccountsAPI: vi.fn(), checkAccountBackupAPI: vi.fn(), getAllAccAPI: vi.fn(),
  restoreAccountBackupAPI: vi.fn(), rotateAccountsAPI: vi.fn(), setRotationLockAPI: vi.fn(),
}))
vi.mock('@/api', () => api)

import { dataMode } from '@/dataMode'
import {
  refreshRotationState, resumeRotation, rotationState, startRotation, type RotationItem,
} from '@/lib/keyRotation'
import { remoteRotationBusy, remoteRotationPending, remoteRotationScope } from '@/lib/rotationGuard'
import { decryptRotationField, encrypt, generateIV, hashAesKey } from '@/stores/decode'
import { store } from '@/stores/storeAuth'

const server = 'https://rotation.fixture.invalid'
const journalKey = 'PMS_KEY_ROTATION_V1:' + encodeURIComponent(server)
const oldKey = '0123456789abcdef'
const newKey = 'fedcba9876543210fedcba9876543210'
const newHash = hashAesKey(newKey)
let rows: AccountDto[]
let events: string[]

function fixture(count: number): AccountDto[] {
  return Array.from({ length: count }, (_, index) => {
    const IVacc = generateIV()
    const IVpin = generateIV()
    return {
      id: index + 1, acc: encrypt(`plain-account-${index + 1}`, oldKey, IVacc), IVacc,
      pin: encrypt(`plain-password-${index + 1}`, oldKey, IVpin), IVpin,
      keyhash: null, web: `Website ${index + 1}`, description: 'Do not put this metadata in the journal', classify: 'Work',
    }
  })
}

function apply(items: RotationItem[]) {
  rows = rows.map(row => ({ ...row, ...items.find(item => item.id === row.id) }))
}

function savedJournal() {
  const raw = localStorage.getItem(journalKey)
  expect(raw).not.toBeNull()
  return JSON.parse(raw!)
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  vi.clearAllMocks()
  for (const action of Object.values(api)) action.mockReset()
  localStorage.clear()
  dataMode.value = 'remote'
  store.apiBaseUrl = server
  store.aeskey = oldKey
  store.aesKeyList = JSON.stringify([oldKey, newKey])
  localStorage.setItem('PMS_AESKEY_LIST', store.aesKeyList)
  localStorage.setItem('PMS_AESKEY_SELECTED', '0')
  remoteRotationBusy.value = false
  remoteRotationPending.value = false
  remoteRotationScope.value = null
  refreshRotationState()
  rows = fixture(12)
  events = []
  api.checkAccountBackupAPI.mockResolvedValue(true)
  api.setRotationLockAPI.mockImplementation(async (locked: boolean) => {
    events.push(locked ? 'lock' : 'unlock')
    return locked
  })
  api.getAllAccAPI.mockImplementation(async () => {
    events.push('list')
    return rows.map(row => ({ ...row }))
  })
  api.rotateAccountsAPI.mockImplementation(async (items: RotationItem[]) => {
    events.push('rotate')
    apply(items)
  })
  api.backupAccountsAPI.mockResolvedValue(undefined)
  api.restoreAccountBackupAPI.mockResolvedValue(undefined)
})

afterEach(() => {
  // Neither beginning, retrying, completing, nor failing the flow may replace or restore a backup.
  expect(api.backupAccountsAPI).not.toHaveBeenCalled()
  expect(api.restoreAccountBackupAPI).not.toHaveBeenCalled()
  remoteRotationBusy.value = false
  remoteRotationPending.value = false
  remoteRotationScope.value = null
  localStorage.clear()
  refreshRotationState()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('key rotation flow', () => {
  it('uses ceil(N / 10) with a minimum of 10, verifies hashes, unlocks, then activates the new key', async () => {
    rows = fixture(101)
    api.setRotationLockAPI.mockImplementation(async (locked: boolean) => {
      if (!locked) {
        expect(rows.every(row => row.keyhash === newHash)).toBe(true)
        expect(store.aeskey).toBe(oldKey)
        expect(localStorage.getItem('PMS_AESKEY_SELECTED')).toBe('0')
      }
      events.push(locked ? 'lock' : 'unlock')
      return locked
    })
    await startRotation(oldKey, newKey)
    expect(api.rotateAccountsAPI.mock.calls.map(([items]) => items.length)).toEqual([11, 11, 11, 11, 11, 11, 11, 11, 11, 2])
    const items = api.rotateAccountsAPI.mock.calls.flatMap(([items]) => items as RotationItem[])
    expect(items).toHaveLength(101)
    const ivs = items.flatMap(item => [item.IVacc, item.IVpin])
    expect(new Set(ivs).size).toBe(202)
    for (const item of items) {
      expect(Object.keys(item).sort()).toEqual(['IVacc', 'IVpin', 'acc', 'id', 'keyhash', 'pin'])
      expect(item.keyhash).toBe(newHash)
      expect(atob(item.IVacc)).toHaveLength(12)
      expect(atob(item.IVpin)).toHaveLength(12)
      expect(decryptRotationField(item.acc, newKey, item.IVacc)).toBe(`plain-account-${item.id}`)
      expect(decryptRotationField(item.pin, newKey, item.IVpin)).toBe(`plain-password-${item.id}`)
    }
    expect(events[events.length - 2]).toBe('list')
    expect(events[events.length - 1]).toBe('unlock')
    expect(store.aeskey).toBe(newKey)
    expect(localStorage.getItem('PMS_AESKEY_SELECTED')).toBe('1')
    expect(localStorage.getItem(journalKey)).toBeNull()
    expect(rotationState.phase).toBe('completed')
    expect(rotationState.completed).toBe(101)
    expect(remoteRotationPending.value).toBe(false)
  })

  it('rereads after a timeout and restart, then resends only missing hashes using the exact saved ciphertext', async () => {
    api.rotateAccountsAPI.mockImplementationOnce(async (items: RotationItem[]) => {
      apply(items.slice(0, 6))
      throw new Error('Response timed out after partial server processing')
    })
    await expect(startRotation(oldKey, newKey)).rejects.toThrow()
    expect(store.aeskey).toBe(oldKey)
    const raw = localStorage.getItem(journalKey)!
    expect(raw).not.toContain(oldKey)
    expect(raw).not.toContain(newKey)
    expect(raw).not.toContain('plain-account-')
    expect(raw).not.toContain('plain-password-')
    expect(raw).not.toContain('Do not put this metadata in the journal')
    const journal = savedJournal()
    expect(journal.sent).toBe(true)
    expect(journal.table1).toHaveLength(12)
    api.rotateAccountsAPI.mockClear()
    api.getAllAccAPI.mockClear()
    events.length = 0
    refreshRotationState()
    expect(rotationState.phase).toBe('paused')
    expect(api.rotateAccountsAPI).not.toHaveBeenCalled()
    expect(api.getAllAccAPI).not.toHaveBeenCalled()
    await resumeRotation(newKey)
    expect(events[0]).toBe('list')
    expect(api.rotateAccountsAPI).toHaveBeenCalledOnce()
    const resent: RotationItem[] = api.rotateAccountsAPI.mock.calls[0][0]
    expect(resent.map(item => item.id)).toEqual([7, 8, 9, 10, 11, 12])
    expect(resent).toEqual(journal.table1.filter((item: RotationItem) => item.id > 6))
    expect(rotationState.phase).toBe('completed')
    expect(store.aeskey).toBe(newKey)
  })

  it.each(['missing', 'extra'] as const)('pauses on %s IDs without sending repair writes or unlocking', async difference => {
    api.getAllAccAPI.mockImplementationOnce(async () => rows.map(row => ({ ...row })))
      .mockImplementationOnce(async () => difference === 'missing'
        ? rows.slice(1).map(row => ({ ...row }))
        : [...rows.map(row => ({ ...row })), { ...rows[0], id: 99 }])
    await expect(startRotation(oldKey, newKey)).rejects.toThrow()
    expect(api.rotateAccountsAPI).not.toHaveBeenCalled()
    expect(api.setRotationLockAPI.mock.calls).toEqual([[true]])
    expect(rotationState.phase).toBe('paused')
    expect(store.aeskey).toBe(oldKey)
    expect(remoteRotationPending.value).toBe(true)
    expect(savedJournal().table1).toHaveLength(12)
  })

  it('decrypts the entire snapshot before creating targets or sending any batch', async () => {
    rows[rows.length - 1].pin = 'gcm:AAAA'
    await expect(startRotation(oldKey, newKey)).rejects.toThrow()
    expect(api.rotateAccountsAPI).not.toHaveBeenCalled()
    expect(savedJournal().table1).toEqual([])
    expect(savedJournal().sent).toBe(false)
    expect(api.setRotationLockAPI.mock.calls).toEqual([[true]])
    expect(rows[0].keyhash).toBeNull()
    expect(store.aeskey).toBe(oldKey)
  })

  it('does not lock or send when the complete backup differs', async () => {
    api.checkAccountBackupAPI.mockResolvedValue(false)
    await expect(startRotation(oldKey, newKey)).rejects.toThrow()
    expect(api.setRotationLockAPI).not.toHaveBeenCalled()
    expect(api.getAllAccAPI).not.toHaveBeenCalled()
    expect(api.rotateAccountsAPI).not.toHaveBeenCalled()
    expect(localStorage.getItem(journalKey)).toBeNull()
    expect(store.aeskey).toBe(oldKey)
  })

  it('unlocks an empty vault without sending an empty batch or activating the new key', async () => {
    rows = []
    await startRotation(oldKey, newKey)
    expect(api.setRotationLockAPI.mock.calls).toEqual([[true], [false]])
    expect(api.rotateAccountsAPI).not.toHaveBeenCalled()
    expect(store.aeskey).toBe(oldKey)
    expect(localStorage.getItem('PMS_AESKEY_SELECTED')).toBe('0')
    expect(localStorage.getItem(journalKey)).toBeNull()
    expect(rotationState.phase).toBe('completed')
  })

  it('retains the journal and old active key until unlocking is confirmed, then retries verification only', async () => {
    api.setRotationLockAPI.mockImplementation(async (locked: boolean) => {
      if (!locked) throw new Error('Unlock response lost')
      return true
    })
    await expect(startRotation(oldKey, newKey)).rejects.toThrow()
    const journal = savedJournal()
    expect(journal.stage).toBe('verified')
    expect(journal.sent).toBe(true)
    expect(rows.every(row => row.keyhash === newHash)).toBe(true)
    expect(store.aeskey).toBe(oldKey)
    expect(remoteRotationPending.value).toBe(true)
    api.rotateAccountsAPI.mockClear()
    api.setRotationLockAPI.mockImplementation(async (locked: boolean) => locked)
    refreshRotationState()
    await resumeRotation(newKey)
    expect(api.rotateAccountsAPI).not.toHaveBeenCalled()
    expect(store.aeskey).toBe(newKey)
    expect(localStorage.getItem(journalKey)).toBeNull()
  })

  it('never sends target ciphertext when durable table1 persistence fails', async () => {
    const setItem = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key === journalKey && JSON.parse(value).table1.length) throw new Error('Disk full')
      return setItem.call(this, key, value)
    })
    await expect(startRotation(oldKey, newKey)).rejects.toThrow()
    expect(api.rotateAccountsAPI).not.toHaveBeenCalled()
    expect(savedJournal().sent).toBe(false)
    expect(savedJournal().table1).toEqual([])
    expect(rotationState.phase).toBe('paused')
    expect(store.aeskey).toBe(oldKey)
    expect(rows.every(row => row.keyhash === null)).toBe(true)
  })

  it('only verifies after a lost unlock response when the server has already unlocked', async () => {
    let serverLocked = false
    api.setRotationLockAPI.mockImplementation(async (locked: boolean) => {
      serverLocked = locked
      if (!locked) throw new Error('Server unlocked, response lost')
      return true
    })
    await expect(startRotation(oldKey, newKey)).rejects.toThrow()
    expect(serverLocked).toBe(false)
    expect(savedJournal().stage).toBe('verified')
    expect(store.aeskey).toBe(oldKey)
    api.rotateAccountsAPI.mockClear()
    events.length = 0
    api.setRotationLockAPI.mockImplementation(async (locked: boolean) => {
      serverLocked = locked
      events.push(locked ? 'lock' : 'unlock')
      return locked
    })
    refreshRotationState()
    await resumeRotation(newKey)
    expect(events).toEqual(['list', 'unlock'])
    expect(api.rotateAccountsAPI).not.toHaveBeenCalled()
    expect(serverLocked).toBe(false)
    expect(store.aeskey).toBe(newKey)
    expect(rotationState.phase).toBe('completed')
  })

  it('pauses without sending if hashes change after the verified stage and an uncertain unlock', async () => {
    api.setRotationLockAPI.mockImplementation(async (locked: boolean) => {
      if (!locked) throw new Error('Unlock response lost')
      return true
    })
    await expect(startRotation(oldKey, newKey)).rejects.toThrow()
    expect(savedJournal().stage).toBe('verified')
    rows[0] = { ...rows[0], keyhash: null }
    api.rotateAccountsAPI.mockClear()
    api.setRotationLockAPI.mockClear()
    refreshRotationState()
    await expect(resumeRotation(newKey)).rejects.toThrow()
    expect(api.rotateAccountsAPI).not.toHaveBeenCalled()
    expect(api.setRotationLockAPI).not.toHaveBeenCalled()
    expect(rotationState.phase).toBe('paused')
    expect(remoteRotationPending.value).toBe(true)
    expect(store.aeskey).toBe(oldKey)
    expect(savedJournal().stage).toBe('verified')
  })
})
