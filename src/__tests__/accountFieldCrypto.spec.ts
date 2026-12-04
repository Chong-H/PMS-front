import { createCipheriv, webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decrypt, encrypt, generateIV, usesLegacyAccountCipher } from '@/stores/decode'
import { AccountDto } from '@/pojo/AccountDto'

const key = '0123456789abcdef'
const otherKey = 'fedcba9876543210'
const cbcIv = 'cbc-test-vector!'
const decode = (value: string) => Uint8Array.from(atob(value), character => character.charCodeAt(0))
const encode = (value: Uint8Array) => btoa(String.fromCharCode(...value))
const gcmBody = (value: string) => {
  expect(value.startsWith('gcm:')).toBe(true)
  return value.slice('gcm:'.length)
}

function nativeCbc(plaintext: string | Uint8Array, secretKey = key, iv = cbcIv, padding = true) {
  const cipher = createCipheriv(`aes-${Buffer.byteLength(secretKey, 'utf8') * 8}-cbc`, Buffer.from(secretKey, 'utf8'), Buffer.from(iv, 'utf8'))
  cipher.setAutoPadding(padding)
  return Buffer.concat([cipher.update(typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : plaintext), cipher.final()]).toString('base64')
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('account field encryption with explicit IVs and ciphertext markers', () => {
  it('uses secure independent 12-byte random IVs and marks every new ciphertext as GCM', () => {
    const IVacc = generateIV()
    const IVpin = generateIV()
    expect(IVacc).not.toBe(IVpin)
    expect(decode(IVacc)).toHaveLength(12)
    expect(decode(IVpin)).toHaveLength(12)
    const acc = encrypt('same value', key, IVacc)
    const pin = encrypt('same value', key, IVpin)
    expect(acc).not.toBe(pin)
    expect(decode(gcmBody(acc))).toHaveLength(new TextEncoder().encode('same value').length + 16)
    expect(decrypt(acc, key, IVacc)).toBe('same value')
    expect(decrypt(pin, key, IVpin)).toBe('same value')
    expect(() => decrypt(acc, key, IVpin)).toThrow()
  })

  it.each([
    key,
    '0123456789abcdef01234567',
    '0123456789abcdef0123456789abcdef',
    '密钥1234567890',
  ])('matches native WebCrypto with the original raw UTF-8 key contract (%s)', async secretKey => {
    const iv = generateIV()
    const plaintext = '账号 user@example.invalid 🔐 密码 0123'
    const nativeKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(secretKey), 'AES-GCM', false, ['encrypt', 'decrypt'])
    const nativeCiphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: decode(iv), tagLength: 128 }, nativeKey, new TextEncoder().encode(plaintext)))
    const frontendCiphertext = encrypt(plaintext, secretKey, iv)
    expect(frontendCiphertext).toBe('gcm:' + encode(nativeCiphertext))
    expect(decrypt('gcm:' + encode(nativeCiphertext), secretKey, iv)).toBe(plaintext)
    const nativePlaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(iv), tagLength: 128 }, nativeKey, decode(gcmBody(frontendCiphertext)))
    expect(new TextDecoder().decode(nativePlaintext)).toBe(plaintext)
  })

  it('matches the NIST zero-key/zero-IV AES-GCM known-answer vector', () => {
    const iv = '000000000000000000000000'
    const secretKey = '\0'.repeat(16)
    const ciphertext = encrypt('\0'.repeat(16), secretKey, iv)
    expect(Buffer.from(decode(gcmBody(ciphertext))).toString('hex')).toBe('0388dace60b6a392f328c2b971b2fe78ab6e47d42cec13bdf53a67b21257bddf')
    expect(decrypt(ciphertext, secretKey, iv)).toBe('\0'.repeat(16))
  })

  it('accepts hexadecimal as well as Base64 GCM IVs', () => {
    const iv = generateIV()
    const hex = Buffer.from(decode(iv)).toString('hex')
    const ciphertext = encrypt('Hex IV account', key, iv)
    expect(decrypt(ciphertext, key, hex)).toBe('Hex IV account')
    expect(decrypt(ciphertext, key, hex.toUpperCase())).toBe('Hex IV account')
  })

  it('authenticates empty values and rejects changed IVs, wrong keys, modified ciphertext, and truncated tags', () => {
    const iv = generateIV()
    const ciphertext = encrypt('', key, iv)
    expect(decode(gcmBody(ciphertext))).toHaveLength(16)
    expect(decrypt(ciphertext, key, iv)).toBe('')
    expect(() => decrypt(ciphertext, otherKey, iv)).toThrow()
    expect(() => decrypt(ciphertext, key, generateIV())).toThrow()
    const modified = decode(gcmBody(ciphertext))
    modified[0] ^= 1
    expect(() => decrypt('gcm:' + encode(modified), key, iv)).toThrow()
    expect(() => decrypt('gcm:' + encode(modified.subarray(0, 15)), key, iv)).toThrow()
  })

  it('requires an explicit nonempty IV for both decryption formats and every new encryption', () => {
    const marked = encrypt('GCM record', key, generateIV())
    const unmarked = nativeCbc('CBC record')
    for (const iv of [null, undefined, '']) {
      expect(() => encrypt('value', key, iv)).toThrow()
      expect(() => decrypt(marked, key, iv)).toThrow()
      expect(() => decrypt(unmarked, key, iv)).toThrow()
    }
    expect(() => encrypt('value', key)).toThrow()
    expect(() => decrypt(unmarked, key)).toThrow()
  })

  it('rejects malformed IVs, invalid key sizes, malformed Base64, and non-block CBC ciphertext', () => {
    const marked = encrypt('GCM record', key, generateIV())
    const unmarked = nativeCbc('CBC record')
    for (const iv of ['invalid', 'wrong-length-IV', '00000000000000000000000000']) {
      expect(() => encrypt('value', key, iv)).toThrow()
      expect(() => decrypt(marked, key, iv)).toThrow()
      expect(() => decrypt(unmarked, key, iv)).toThrow()
    }
    for (const invalidKey of ['short', '12345678901234567', '密'.repeat(16)]) {
      expect(() => encrypt('value', invalidKey, generateIV())).toThrow()
      expect(() => decrypt(marked, invalidKey, generateIV())).toThrow()
      expect(() => decrypt(unmarked, invalidKey, cbcIv)).toThrow()
    }
    for (const value of ['!', 'YQ', '/x==', '', encode(new Uint8Array(15))]) {
      expect(() => decrypt(value, key, cbcIv)).toThrow()
      expect(() => decrypt('gcm:' + value, key, generateIV())).toThrow()
    }
  })

  it.each(['cbc-test-vector!', 'other-cbc-vector', 'abcdefghijklmnop', '向量1234567890'])('uses the supplied arbitrary raw CBC IV, including UTF-8 and Base64-looking text (%s)', iv => {
    const plaintext = '历史账号 Native CBC 测试'
    const ciphertext = nativeCbc(plaintext, key, iv)
    expect(usesLegacyAccountCipher(ciphertext)).toBe(true)
    expect(decrypt(ciphertext, key, iv)).toBe(plaintext)
    expect(decrypt(nativeCbc('', key, iv), key, iv)).toBe('')
  })

  it.each([key, '0123456789abcdef01234567', '0123456789abcdef0123456789abcdef'])('matches native CBC using raw UTF-8 AES keys (%s)', secretKey => {
    const ciphertext = nativeCbc('CBC raw-key interoperability', secretKey)
    expect(decrypt(ciphertext, secretKey, cbcIv)).toBe('CBC raw-key interoperability')
  })

  it('accepts Hex and Base64 encodings of a 16-byte CBC IV', () => {
    const ciphertext = nativeCbc('Encoded CBC IV')
    expect(decrypt(ciphertext, key, Buffer.from(cbcIv, 'utf8').toString('hex'))).toBe('Encoded CBC IV')
    expect(decrypt(ciphertext, key, Buffer.from(cbcIv, 'utf8').toString('base64'))).toBe('Encoded CBC IV')
  })

  it('changes the CBC plaintext when the supplied IV changes', () => {
    const plaintext = 'account data with enough bytes to leave the padding in a later block'
    const ciphertext = nativeCbc(plaintext)
    expect(decrypt(ciphertext, key, cbcIv)).toBe(plaintext)
    expect(decrypt(ciphertext, key, 'dbc-test-vector!')).not.toBe(plaintext)
  })

  it('validates every PKCS7 padding byte and rejects invalid UTF-8 and wrong-key CBC fixtures', () => {
    for (const bytes of [
      new Uint8Array(16),
      new Uint8Array(16).fill(17),
      Uint8Array.from([...new Uint8Array(14), 1, 2]),
    ]) {
      expect(() => decrypt(nativeCbc(bytes, key, cbcIv, false), key, cbcIv)).toThrow()
    }
    const invalidUtf8 = Uint8Array.from([255, ...new Uint8Array(15).fill(15)])
    expect(() => decrypt(nativeCbc(invalidUtf8, key, cbcIv, false), key, cbcIv)).toThrow()
    expect(() => decrypt(nativeCbc('wrong-key fixture'), otherKey, cbcIv)).toThrow()
  })

  it('selects the algorithm by the exact prefix alone, without a GCM transition exception', () => {
    const iv = generateIV()
    const marked = encrypt('unmarked data', key, iv)
    const unmarked = gcmBody(marked)
    expect(usesLegacyAccountCipher(marked)).toBe(false)
    expect(usesLegacyAccountCipher(unmarked)).toBe(true)
    expect(decrypt(marked, key, iv)).toBe('unmarked data')
    expect(() => decrypt(unmarked, key, iv)).toThrow()
    expect(() => decrypt(marked, key, cbcIv)).toThrow()
    const cbcCiphertext = nativeCbc('CBC record')
    expect(() => decrypt('gcm:' + cbcCiphertext, key, iv)).toThrow()
  })

  it('does not confuse Base64 ciphertext beginning with gcm with the exact gcm: marker', () => {
    const ciphertext = 'gcmvyLa0XfdoZ9ae8Akj4g=='
    expect(usesLegacyAccountCipher(ciphertext)).toBe(true)
    expect(decrypt(ciphertext, key, cbcIv)).toBe('probe73663')
  })

  it('fails IV generation when secure randomness is unavailable', () => {
    vi.stubGlobal('crypto', undefined)
    expect(() => generateIV()).toThrow()
  })

  it('preserves AccountDto constructor arguments and its explicit IV fields', () => {
    expect(new AccountDto(1, 'service', 'account', 'pin', 'notes', 'category')).toMatchObject({
      id: 1, web: 'service', acc: 'account', pin: 'pin', description: 'notes', classify: 'category', IVacc: null, IVpin: null,
    })
    expect(new AccountDto(2, null, null, null, null, null, 'account IV', 'pin IV')).toMatchObject({ IVacc: 'account IV', IVpin: 'pin IV' })
  })
})
