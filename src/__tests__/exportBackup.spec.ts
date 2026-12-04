import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { saveEncryptedBackup } from '@/lib/exportBackup'

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => bridge)

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 3, 16, 25, 9))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('encrypted backup export', () => {
  it('uses native save and preserves user cancellation', async () => {
    bridge.isTauri.mockReturnValue(true)
    bridge.invoke.mockResolvedValue(false)
    expect(await saveEncryptedBackup('{"ciphertext":"encrypted"}')).toBe(false)
    expect(bridge.invoke).toHaveBeenCalledWith('export_local_backup', {
      contents: '{"ciphertext":"encrypted"}',
      fileName: 'PassEPEE-local-20261203-162509.json',
    })
  })

  it('propagates native write failures instead of reporting a successful download', async () => {
    bridge.isTauri.mockReturnValue(true)
    bridge.invoke.mockRejectedValue(new Error('Disk is full'))
    await expect(saveEncryptedBackup('encrypted')).rejects.toThrow('Disk is full')
  })

  it('downloads encrypted bytes in a browser and releases the temporary URL', async () => {
    bridge.isTauri.mockReturnValue(false)
    const createObjectURL = vi.fn(() => 'blob:encrypted-backup')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toBe('PassEPEE-local-20261203-162509.json')
      expect(this.href).toBe('blob:encrypted-backup')
      expect(this.isConnected).toBe(true)
    })
    expect(await saveEncryptedBackup('{"ciphertext":"encrypted"}')).toBe(true)
    expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob))
    expect(bridge.invoke).not.toHaveBeenCalled()
    expect(click).toHaveBeenCalledOnce()
    expect(document.querySelector('a[download]')).toBeNull()
    expect(revokeObjectURL).not.toHaveBeenCalled()
    vi.runAllTimers()
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:encrypted-backup')
  })
})
