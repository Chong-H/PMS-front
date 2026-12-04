import { encrypt, generateIV } from '@/stores/decode'

/** Build account fixtures with the same explicit per-field IVs as real writes. */
export function encryptedFields(fields: Partial<Record<'acc' | 'pin', string>>, key: string) {
  const result: { acc?: string; pin?: string; IVacc?: string; IVpin?: string } = {}
  for (const field of ['acc', 'pin'] as const) {
    const plaintext = fields[field]
    if (plaintext === undefined) continue
    const iv = generateIV()
    result[field] = encrypt(plaintext, key, iv)
    result[field === 'acc' ? 'IVacc' : 'IVpin'] = iv
  }
  return result
}
