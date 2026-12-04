import { createCipheriv, createHash, webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  decrypt, decryptAccountField, decryptRotationField, encrypt, encryptRotationField,
  generateIV, generateKey, generateRotationKey, hashAesKey,
} from '@/stores/decode'

const oldKey = '0123456789abcdef'
const base64Bytes = (value: string) => Uint8Array.from(atob(value), character => character.charCodeAt(0))

beforeEach(() => vi.stubGlobal('crypto', webcrypto))
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('rotation cryptography', () => {
  it.each([oldKey, '0123456789abcdef01234567', '0123456789abcdef0123456789abcdef', '密钥1234567890'])(
    'hashes the effective UTF-8 AES key bytes (%s)', key => {
      expect(hashAesKey(key)).toBe(createHash('sha256').update(Buffer.from(key, 'utf8')).digest('hex'))
      expect(hashAesKey(key)).toMatch(/^[0-9a-f]{64}$/)
    },
  )

  it('hashes the derived effective key when given a legacy derived key', () => {
    const effectiveKey = generateKey('银行ABC9', oldKey)
    expect(effectiveKey).not.toBe(oldKey)
    expect(hashAesKey(effectiveKey)).toBe(createHash('sha256').update(effectiveKey, 'utf8').digest('hex'))
    expect(hashAesKey(effectiveKey)).not.toBe(hashAesKey(oldKey))
  })

  it.each([16, 24, 32] as const)('generates a distinct random raw UTF-8 key of %i bytes', length => {
    const key = generateRotationKey(oldKey, length)
    expect(new TextEncoder().encode(key)).toHaveLength(length)
    expect(key).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(hashAesKey(key)).not.toBe(hashAesKey(oldKey))
    expect(generateRotationKey(oldKey, length)).not.toBe(key)
  })

  it('retries a secure random result matching the old actual key', () => {
    const getRandomValues = vi.fn((bytes: Uint8Array) => {
      bytes.fill(getRandomValues.mock.calls.length === 1 ? 0 : 1)
      return bytes
    })
    vi.stubGlobal('crypto', { getRandomValues })
    expect(generateRotationKey('A'.repeat(16), 16)).toBe('B'.repeat(16))
    expect(getRandomValues).toHaveBeenCalledTimes(2)
  })

  it('fails closed when randomness is unavailable or repeatedly produces the old key', () => {
    vi.stubGlobal('crypto', undefined)
    expect(() => generateRotationKey(oldKey)).toThrow()
    vi.stubGlobal('crypto', { getRandomValues: (bytes: Uint8Array) => bytes.fill(0) })
    expect(() => generateRotationKey('A'.repeat(16), 16)).toThrow()
    expect(() => hashAesKey('invalid')).toThrow()
  })

  it('produces unmarked standard Base64 with independent field IVs matching native AES-GCM', async () => {
    const key = generateRotationKey(oldKey)
    const IVacc = generateIV()
    const IVpin = generateIV()
    const plaintext = '账号 user@example.invalid 🔐'
    const acc = encryptRotationField(plaintext, key, IVacc)
    const pin = encryptRotationField(plaintext, key, IVpin)
    expect(IVacc).not.toBe(IVpin)
    expect(base64Bytes(IVacc)).toHaveLength(12)
    expect(base64Bytes(IVpin)).toHaveLength(12)
    expect(acc).toMatch(/^[A-Za-z0-9+/]+={0,2}$/)
    expect(acc).not.toContain(':')
    expect(acc).not.toBe(pin)
    expect(base64Bytes(acc)).toHaveLength(new TextEncoder().encode(plaintext).length + 16)
    const nativeKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), 'AES-GCM', false, ['encrypt', 'decrypt'])
    const nativeCiphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: base64Bytes(IVacc), tagLength: 128 }, nativeKey, new TextEncoder().encode(plaintext),
    )
    expect(Buffer.from(nativeCiphertext).toString('base64')).toBe(acc)
    expect(decryptRotationField(acc, key, IVacc)).toBe(plaintext)
    expect(decryptAccountField(acc, key, IVacc, hashAesKey(key))).toBe(plaintext)
    expect(() => decryptRotationField(acc, oldKey, IVacc)).toThrow()
    expect(() => decryptRotationField(acc, key, IVpin)).toThrow()
  })

  it('selects raw GCM only for explicitly hash-bearing records and preserves existing formats', () => {
    const iv = generateIV()
    const marked = encrypt('marked GCM', oldKey, iv)
    expect(decryptAccountField(marked, oldKey, iv, null)).toBe('marked GCM')
    expect(decryptAccountField(marked, oldKey, iv, hashAesKey(oldKey))).toBe('marked GCM')
    const cipher = createCipheriv('aes-128-cbc', Buffer.from(oldKey), Buffer.from('cbc-test-vector!'))
    const legacy = Buffer.concat([cipher.update('legacy CBC', 'utf8'), cipher.final()]).toString('base64')
    expect(decryptAccountField(legacy, oldKey, 'cbc-test-vector!', null)).toBe('legacy CBC')
    expect(() => decryptAccountField(legacy, oldKey, 'cbc-test-vector!', 'invalid')).toThrow()
    expect(() => decryptAccountField(legacy, oldKey, null, null)).toThrow()
    expect(() => decryptAccountField(legacy, oldKey, 'cbc-test-vector!', hashAesKey(oldKey))).toThrow()
    expect(() => decryptAccountField('AAAA', oldKey, iv, 'invalid')).toThrow()
    const raw = encryptRotationField('raw GCM', oldKey, iv)
    expect(() => decrypt(raw, oldKey, iv)).toThrow()
    expect(() => decryptAccountField(raw, oldKey, null, hashAesKey(oldKey))).toThrow()
  })
})
