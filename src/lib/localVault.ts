import { ref } from 'vue'
import type { AccountDto } from '@/pojo/AccountDto'
import { t } from '@/preferences'
import { decrypt, decryptAccountField, encrypt, generateIV, hashAesKey } from '@/stores/decode'

const STORAGE_KEY = 'PMS_LOCAL_VAULT_V1'
const FORMAT = 'PassEPEE.local-vault'
const ITERATIONS = 600_000
const MAX_BACKUP_LENGTH = 20 * 1024 * 1024
const fields = ['web', 'acc', 'pin', 'description', 'classify', 'IVacc', 'IVpin', 'keyhash'] as const

export type AccountRotation = {
  id: number
  acc?: string | null
  pin?: string | null
  IVacc?: string | null
  IVpin?: string | null
}

interface Envelope {
  format: typeof FORMAT
  version: 1 | 2
  keySource?: 'active-aes'
  kdf: { name: 'PBKDF2'; hash: 'SHA-256'; iterations: typeof ITERATIONS }
  salt: string
  iv: string
  ciphertext: string
}

interface LegacyVaultData {
  version: 1
  fieldKey: string
  nextId: number
  accounts: AccountDto[]
}

interface ActiveKeyVaultData {
  version: 2
  nextId: number
  accounts: AccountDto[]
}

type VaultData = LegacyVaultData | ActiveKeyVaultData

interface Session {
  key: CryptoKey
  salt: string
  data: VaultData
  serialized: string
  // The selected AES key exists only in memory for v2, never in the vault payload.
  fieldKey: string
}

interface EncryptedRecord {
  id: number
  entryId: string
  salt: string
  iv: string
  ciphertext: string
}
interface RecordVault {
  format: typeof FORMAT
  version: 3
  nextId: number
  records: EncryptedRecord[]
}
type LocalAccount = AccountDto & { decryptionFailed?: boolean }
interface RecordSession {
  vault: RecordVault
  serialized: string
  activeKey: string | null
  accounts: LocalAccount[]
  keys: Map<string, Promise<CryptoKey>>
  writeSalt: string | null
}

// No credentials or vault data are read before the native startup gate has opened.
export const localVaultUnlocked = ref(false)
export const localVaultFieldKey = ref<string | null>(null)
export const localVaultReadError = ref('')
export const localVaultUnreadableCount = ref(0)
let session: Session | null = null
let recordSession: RecordSession | null = null
let generation = 0
let writeTail: Promise<unknown> = Promise.resolve()

function lockedError() {
  return new Error(t('请先解锁本地账号库', 'Unlock the local vault first.'))
}

function cryptoApi(): Crypto {
  if (!globalThis.crypto?.subtle) {
    throw new Error(t('当前环境不支持安全加密，请使用应用或 HTTPS／localhost', 'Secure encryption is unavailable. Use the app, HTTPS, or localhost.'))
  }
  return globalThis.crypto
}

function toBase64(bytes: Uint8Array): string {
  let result = ''
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    result += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  }
  return btoa(result)
}

function fromBase64(value: unknown, length?: number): Uint8Array {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) {
    throw new Error('Invalid vault encoding')
  }
  const binary = atob(value)
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0))
  if ((length !== undefined && bytes.length !== length) || toBase64(bytes) !== value) {
    throw new Error('Invalid vault encoding')
  }
  return bytes
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseEnvelope(serialized: string): Envelope {
  if (serialized.length > MAX_BACKUP_LENGTH) throw new Error('Vault file is too large')
  const value: unknown = JSON.parse(serialized)
  if (!record(value) || value.format !== FORMAT || ![1, 2].includes(value.version as number) || !record(value.kdf)
    || value.kdf.name !== 'PBKDF2' || value.kdf.hash !== 'SHA-256' || value.kdf.iterations !== ITERATIONS) {
    throw new Error('Unsupported vault format')
  }
  if (value.version === 2 && value.keySource !== 'active-aes') throw new Error('Unsupported vault key source')
  fromBase64(value.salt, 16)
  fromBase64(value.iv, 12)
  const ciphertext = fromBase64(value.ciphertext)
  if (ciphertext.length < 16) throw new Error('Invalid vault ciphertext')
  return value as unknown as Envelope
}

function normalizeAccount(value: unknown): AccountDto {
  if (!record(value) || !Number.isSafeInteger(value.id) || (value.id as number) <= 0) {
    throw new Error('Invalid account ID')
  }
  const account: AccountDto = { id: value.id as number, web: null, acc: null, pin: null, description: null, classify: null }
  for (const field of fields) {
    // Earlier local backups did not contain per-field IVs.
    if ((field === 'IVacc' || field === 'IVpin' || field === 'keyhash') && value[field] === undefined) continue
    if (value[field] !== null && typeof value[field] !== 'string') throw new Error('Invalid account field')
    account[field] = value[field] as string | null
  }
  return account
}

function parseVaultData(value: unknown): VaultData {
  if (!record(value) || ![1, 2].includes(value.version as number) || !Array.isArray(value.accounts)
    || !Number.isSafeInteger(value.nextId) || (value.nextId as number) < 1) {
    throw new Error('Invalid vault contents')
  }
  if (value.version === 1 && (typeof value.fieldKey !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(value.fieldKey))) {
    throw new Error('Invalid legacy field key')
  }
  if (value.version === 2 && Object.prototype.hasOwnProperty.call(value, 'fieldKey')) throw new Error('Active-key vault cannot contain a field key')
  const accounts = value.accounts.map(normalizeAccount)
  const ids = new Set<number>()
  for (const account of accounts) {
    if (ids.has(account.id!) || account.id! >= (value.nextId as number)) throw new Error('Invalid account sequence')
    ids.add(account.id!)
  }
  return value.version === 1
    ? { version: 1, fieldKey: value.fieldKey as string, nextId: value.nextId as number, accounts }
    : { version: 2, nextId: value.nextId as number, accounts }
}

function metadata(salt: string, version: 1 | 2 = 1) {
  return { format: FORMAT, version, ...(version === 2 ? { keySource: 'active-aes' } : {}),
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: ITERATIONS }, salt }
}

async function deriveKey(password: string, salt: string): Promise<CryptoKey> {
  const api = cryptoApi()
  const passwordBytes = new TextEncoder().encode(password)
  try {
    const material = await api.subtle.importKey('raw', passwordBytes, 'PBKDF2', false, ['deriveKey'])
    return await api.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', iterations: ITERATIONS, salt: fromBase64(salt, 16) },
      material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
    )
  } finally {
    passwordBytes.fill(0)
  }
}

async function encryptData(data: VaultData, key: CryptoKey, salt: string): Promise<string> {
  const api = cryptoApi()
  const iv = api.getRandomValues(new Uint8Array(12))
  const plaintext = new TextEncoder().encode(JSON.stringify(data))
  try {
    const ciphertext = await api.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(JSON.stringify(metadata(salt, data.version))), tagLength: 128 },
      key, plaintext,
    )
    const serialized = JSON.stringify({ ...metadata(salt, data.version), iv: toBase64(iv), ciphertext: toBase64(new Uint8Array(ciphertext)) })
    if (serialized.length > MAX_BACKUP_LENGTH) throw new Error('Vault file is too large')
    return serialized
  } finally {
    plaintext.fill(0)
  }
}

async function decryptData(serialized: string, password: string): Promise<Session> {
  const envelope = parseEnvelope(serialized)
  const key = await deriveKey(password, envelope.salt)
  const plaintext = new Uint8Array(await cryptoApi().subtle.decrypt(
    {
      name: 'AES-GCM', iv: fromBase64(envelope.iv, 12),
      additionalData: new TextEncoder().encode(JSON.stringify(metadata(envelope.salt, envelope.version))), tagLength: 128,
    }, key, fromBase64(envelope.ciphertext),
  ))
  try {
    const data = parseVaultData(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext)))
    if (data.version !== envelope.version) throw new Error('Mismatched vault version')
    const fieldKey = data.version === 1 ? data.fieldKey : password
    if (data.version === 2) reencryptAccounts(data.accounts, fieldKey, fieldKey)
    return { key, salt: envelope.salt, data, serialized, fieldKey }
  } finally {
    plaintext.fill(0)
  }
}

function activate(next: Session, expectedGeneration: number) {
  if (generation !== expectedGeneration) throw lockedError()
  session = next
  recordSession = null
  localVaultFieldKey.value = next.fieldKey
  localVaultUnlocked.value = true
}

function requireSession(): Session {
  if (!session || !localVaultUnlocked.value) throw lockedError()
  // Catch external changes even if this tab has not received its storage event yet.
  if (localStorage.getItem(STORAGE_KEY) !== session.serialized) {
    lockLocalVault()
    throw new Error(t('本地账号库已在其他窗口更改，请重新解锁', 'The local vault changed in another window. Unlock it again.'))
  }
  return session
}

function validatePassword(password: string) {
  if ([...password].length < 12) throw new Error(t('本地主密码至少需要 12 个字符', 'Use at least 12 characters for the local master password.'))
}

async function commitStorage(expected: string | null, serialized: string, expectedGeneration: number) {
  const commit = () => {
    if (generation !== expectedGeneration) throw lockedError()
    if (localStorage.getItem(STORAGE_KEY) !== expected) {
      lockLocalVault()
      throw new Error(t('本地账号库已更改，请重新解锁', 'The local vault changed. Unlock it again.'))
    }
    localStorage.setItem(STORAGE_KEY, serialized)
  }
  // Web Locks prevent two tabs from passing the same version check concurrently.
  if (navigator.locks) await navigator.locks.request(STORAGE_KEY, commit)
  else commit()
}

export function hasLocalVault(): boolean {
  return localStorage.getItem(STORAGE_KEY) !== null
}

/** Recognizes the active-key envelope without deriving a key or reading account contents. */
export function hasActiveKeyLocalVault(): boolean {
  const serialized = localStorage.getItem(STORAGE_KEY)
  if (serialized === null) return false
  try { return parseEnvelope(serialized).version === 2 } catch { return false }
}

export function lockLocalVault(): void {
  generation++
  session = null
  recordSession = null
  localVaultUnlocked.value = false
  localVaultFieldKey.value = null
  localVaultReadError.value = ''
  localVaultUnreadableCount.value = 0
}

export async function createLocalVault(password: string): Promise<void> {
  validatePassword(password)
  if (hasLocalVault()) throw new Error(t('本地账号库已存在，请解锁', 'A local vault already exists. Unlock it instead.'))
  lockLocalVault()
  const expectedGeneration = generation
  const api = cryptoApi()
  const salt = toBase64(api.getRandomValues(new Uint8Array(16)))
  const fieldKey = toBase64(api.getRandomValues(new Uint8Array(24))).replace(/\+/g, '-').replace(/\//g, '_')
  const data: VaultData = { version: 1, fieldKey, nextId: 1, accounts: [] }
  const key = await deriveKey(password, salt)
  const serialized = await encryptData(data, key, salt)
  if (generation !== expectedGeneration) throw lockedError()
  if (hasLocalVault()) throw new Error(t('本地账号库已存在，请解锁', 'A local vault already exists. Unlock it instead.'))
  await commitStorage(null, serialized, expectedGeneration)
  activate({ key, salt, data, serialized, fieldKey }, expectedGeneration)
}

export async function unlockLocalVault(password: string): Promise<void> {
  lockLocalVault()
  const expectedGeneration = generation
  const serialized = localStorage.getItem(STORAGE_KEY)
  if (!serialized) throw new Error(t('请先创建本地账号库', 'Create a local vault first.'))
  let next: Session
  try {
    if (parseEnvelope(serialized).version !== 1) throw new Error('Use the active AES key to unlock this vault')
    next = await decryptData(serialized, password)
  } catch {
    throw new Error(t('主密码错误或本地账号库已损坏', 'Incorrect master password or damaged local vault.'))
  }
  if (localStorage.getItem(STORAGE_KEY) !== serialized) throw new Error(t('账号库已更改，请重新解锁', 'The vault changed. Unlock it again.'))
  activate(next, expectedGeneration)
}

function validateActiveKey(aesKey: string) {
  if (typeof aesKey !== 'string' || aesKey.length === 0 || aesKey.length > 4096) {
    throw new Error(t('请先在设置中激活 AES 密钥', 'Activate an AES key in Settings first.'))
  }
  // Check the actual field cipher before saving even an empty vault.
  const probe = 'PassEPEE AES key check: 验证 0123456789 abcdefghijklmnopqrstuvwxyz'
  try {
    const iv = generateIV()
    if (decrypt(encrypt(probe, aesKey, iv), aesKey, iv) !== probe) throw new Error('Non-round-tripping AES key')
  } catch {
    throw new Error(t('当前 AES 密钥无法正确加密并解密，请选择有效密钥；账号库未更改。', 'The active AES key cannot encrypt and decrypt correctly. Select a valid key; the vault has not changed.'))
  }
}

function randomFieldKey() {
  return toBase64(cryptoApi().getRandomValues(new Uint8Array(24))).replace(/\+/g, '-').replace(/\//g, '_')
}

/** Validate fields using their explicit IVs; all key changes produce fresh GCM fields. */
function reencryptAccounts(accounts: AccountDto[], oldKey: string, newKey: string): AccountDto[] {
  return accounts.map(account => {
    const next = { ...account }
    for (const field of ['acc', 'pin'] as const) {
      const ciphertext = account[field]
      if (ciphertext === null) continue
      try {
        const ivField = field === 'acc' ? 'IVacc' : 'IVpin'
        const iv = account[ivField]
        const plaintext = decryptAccountField(ciphertext, oldKey, iv, account.keyhash)
        if (plaintext === null) throw new Error('Field decryption failed')
        if (oldKey !== newKey) {
          // Never reuse a GCM nonce when a field is encrypted again.
          const nextIv = generateIV()
          next[field] = encrypt(plaintext, newKey, nextIv)
          next[ivField] = nextIv
          if (decrypt(next[field], newKey, nextIv) !== plaintext) throw new Error('Field encryption failed')
        }
      } catch {
        throw new Error(t('账号字段无法使用原密钥解密，已保留原账号库', 'An account field cannot be decrypted with the original key. The vault has been preserved.'))
      }
    }
    if (oldKey !== newKey && account.keyhash != null) next.keyhash = hashAesKey(newKey)
    return next
  })
}

/** Creates an encrypted vault using the same selected AES key used for account fields. */
export async function createActiveKeyVault(aesKey: string): Promise<void> {
  validateActiveKey(aesKey)
  if (hasLocalVault()) throw new Error(t('本地账号库已存在，请解锁', 'A local vault already exists. Unlock it instead.'))
  lockLocalVault()
  const expectedGeneration = generation
  const salt = toBase64(cryptoApi().getRandomValues(new Uint8Array(16)))
  const data: ActiveKeyVaultData = { version: 2, nextId: 1, accounts: [] }
  const key = await deriveKey(aesKey, salt)
  const serialized = await encryptData(data, key, salt)
  await commitStorage(null, serialized, expectedGeneration)
  activate({ key, salt, data, serialized, fieldKey: aesKey }, expectedGeneration)
}

export async function unlockActiveKeyVault(aesKey: string): Promise<void> {
  validateActiveKey(aesKey)
  lockLocalVault()
  const expectedGeneration = generation
  const serialized = localStorage.getItem(STORAGE_KEY)
  if (!serialized) throw new Error(t('请先创建本地账号库', 'Create a local vault first.'))
  let next: Session
  try {
    if (parseEnvelope(serialized).version !== 2) throw new Error('Migrate the legacy vault first')
    next = await decryptData(serialized, aesKey)
  } catch {
    throw new Error(t('当前 AES 密钥不匹配或本地账号库已损坏', 'The active AES key does not match, or the local vault is damaged.'))
  }
  if (localStorage.getItem(STORAGE_KEY) !== serialized) throw new Error(t('账号库已更改，请重新解锁', 'The vault changed. Unlock it again.'))
  activate(next, expectedGeneration)
}

/** Restore only onto an empty device: existing vaults are never overwritten. */
export async function importLocalVault(backup: string, password: string): Promise<void> {
  if (hasLocalVault()) throw new Error(t('本机已有账号库，无法覆盖导入', 'This device already has a vault. Import cannot overwrite it.'))
  lockLocalVault()
  const expectedGeneration = generation
  let next: Session
  try {
    next = await decryptData(backup, password)
  } catch {
    throw new Error(t('主密码错误或备份文件无效', 'Incorrect master password or invalid backup file.'))
  }
  if (generation !== expectedGeneration) throw lockedError()
  if (hasLocalVault()) throw new Error(t('本机已有账号库，无法覆盖导入', 'This device already has a vault. Import cannot overwrite it.'))
  await commitStorage(null, backup, expectedGeneration)
  activate(next, expectedGeneration)
}

async function activeKeySession(data: VaultData, oldFieldKey: string, aesKey: string): Promise<Session> {
  const migrated: ActiveKeyVaultData = {
    version: 2, nextId: data.nextId, accounts: reencryptAccounts(data.accounts, oldFieldKey, aesKey),
  }
  const salt = toBase64(cryptoApi().getRandomValues(new Uint8Array(16)))
  const key = await deriveKey(aesKey, salt)
  const serialized = await encryptData(migrated, key, salt)
  return { key, salt, data: migrated, serialized, fieldKey: aesKey }
}

/** Restore a password backup directly into the selected-key format, with one atomic save. */
export async function importActiveKeyLocalVault(backup: string, password: string, aesKey: string): Promise<void> {
  validateActiveKey(aesKey)
  if (hasLocalVault()) throw new Error(t('本机已有账号库，无法覆盖导入', 'This device already has a vault. Import cannot overwrite it.'))
  lockLocalVault()
  const expectedGeneration = generation
  let next: Session
  try {
    const restored = await decryptData(backup, password)
    next = await activeKeySession(restored.data, restored.fieldKey, aesKey)
  } catch {
    throw new Error(t('备份口令错误、密文损坏或 AES 密钥无效，未写入账号库', 'The backup password is incorrect, ciphertext is damaged, or the AES key is invalid. No vault was saved.'))
  }
  await commitStorage(null, next.serialized, expectedGeneration)
  activate(next, expectedGeneration)
}

export function listLocalAccounts(): AccountDto[] {
  if (recordSession) return requireRecordSession().accounts.map(account => ({ ...account }))
  return requireSession().data.accounts.map(account => ({ ...account }))
}

export function exportLocalVault(): string {
  if (recordSession) return requireRecordSession().serialized
  return requireSession().serialized
}

function queueSessionOperation<T>(operation: (current: Session, expectedGeneration: number) => Promise<T>): Promise<T> {
  const expectedGeneration = generation
  const pending = writeTail.then(() => {
    if (generation !== expectedGeneration) throw lockedError()
    return operation(requireSession(), expectedGeneration)
  })
  writeTail = pending.catch(() => undefined)
  return pending
}

function assertSessionCurrent(current: Session, expectedGeneration: number) {
  if (generation !== expectedGeneration || session !== current) throw lockedError()
  requireSession()
}

/** Upgrade an unlocked legacy vault, preserving IDs and re-encrypting fields with the selected AES key. */
export async function migrateLocalVaultToActiveKey(aesKey: string): Promise<void> {
  validateActiveKey(aesKey)
  return queueSessionOperation(async (current, expectedGeneration) => {
    const next = await activeKeySession(current.data, current.fieldKey, aesKey)
    assertSessionCurrent(current, expectedGeneration)
    await commitStorage(current.serialized, next.serialized, expectedGeneration)
    if (generation !== expectedGeneration || session !== current) throw lockedError()
    session = next
    localVaultFieldKey.value = aesKey
  })
}

/** Re-encrypt the unlocked vault without changing account keys, IDs, or payload. */
export async function rekeyLocalVaultSession(newSecret: string): Promise<void> {
  validatePassword(newSecret)
  return queueSessionOperation(async (current, expectedGeneration) => {
    if (current.data.version === 2) throw new Error(t('此账号库使用当前 AES 密钥，请勿替换为设备密钥', 'This vault uses the selected AES key; it cannot be rekeyed with a device secret.'))
    const salt = toBase64(cryptoApi().getRandomValues(new Uint8Array(16)))
    const key = await deriveKey(newSecret, salt)
    const serialized = await encryptData(current.data, key, salt)
    assertSessionCurrent(current, expectedGeneration)
    await commitStorage(current.serialized, serialized, expectedGeneration)
    if (generation !== expectedGeneration || session !== current) throw lockedError()
    session = { key, salt, data: current.data, serialized, fieldKey: current.fieldKey }
  })
}

/** Produce a portable v1 backup under a human-known password, independent of the device secret. */
export async function exportLocalVaultWithPassword(backupPassword: string): Promise<string> {
  validatePassword(backupPassword)
  return queueSessionOperation(async (current, expectedGeneration) => {
    const data: LegacyVaultData = current.data.version === 1 ? current.data : (() => {
      const fieldKey = randomFieldKey()
      return { version: 1, fieldKey, nextId: current.data.nextId,
        accounts: reencryptAccounts(current.data.accounts, current.fieldKey, fieldKey) }
    })()
    const salt = toBase64(cryptoApi().getRandomValues(new Uint8Array(16)))
    const key = await deriveKey(backupPassword, salt)
    const serialized = await encryptData(data, key, salt)
    assertSessionCurrent(current, expectedGeneration)
    return serialized
  })
}

function mutate<T>(change: (data: VaultData) => T): Promise<T> {
  return queueSessionOperation(async (current, expectedGeneration) => {
    const data: VaultData = { ...current.data, accounts: current.data.accounts.map(account => ({ ...account })) }
    const result = change(data)
    if (data.version === 2) reencryptAccounts(data.accounts, current.fieldKey, current.fieldKey)
    const serialized = await encryptData(data, current.key, current.salt)
    assertSessionCurrent(current, expectedGeneration)
    await commitStorage(current.serialized, serialized, expectedGeneration)
    if (generation !== expectedGeneration || session !== current) throw lockedError()
    session = { ...current, data, serialized }
    return result
  })
}

export function addLocalAccount(payload: Partial<AccountDto>): Promise<number> {
  if (recordSession) return mutateRecords(async current => {
    if (current.vault.nextId >= Number.MAX_SAFE_INTEGER) throw new Error('Account ID space exhausted')
    const id = current.vault.nextId++
    const account = normalizeAccount({ web: null, acc: null, pin: null, description: null, classify: null, ...payload, id })
    current.vault.records.push(await encryptRecordAccount(account, current))
    current.accounts.push(account)
    return id
  })
  return mutate(data => {
    if (data.nextId >= Number.MAX_SAFE_INTEGER) throw new Error('Account ID space exhausted')
    const id = data.nextId++
    const account = normalizeAccount({ web: null, acc: null, pin: null, description: null, classify: null, ...payload, id })
    data.accounts.push(account)
    return id
  })
}

export function updateLocalAccount(payload: Partial<AccountDto>): Promise<void> {
  if (recordSession) return mutateRecords(async current => {
    const index = readableRecordIndex(current, payload.id)
    const account = normalizeAccount({ ...current.accounts[index], ...payload })
    current.vault.records[index] = await encryptRecordAccount(account, current, current.vault.records[index].entryId)
    current.accounts[index] = account
  })
  return mutate(data => {
    const index = data.accounts.findIndex(account => account.id === payload.id)
    if (index < 0) throw new Error(t('账号不存在', 'Account not found.'))
    data.accounts[index] = normalizeAccount({ ...data.accounts[index], ...payload })
  })
}

export function deleteLocalAccount(id: number): Promise<void> {
  if (recordSession) return mutateRecords(async current => {
    const index = readableRecordIndex(current, id)
    current.vault.records.splice(index, 1)
    current.accounts.splice(index, 1)
  })
  return mutate(data => {
    const index = data.accounts.findIndex(account => account.id === id)
    if (index < 0) throw new Error(t('账号不存在', 'Account not found.'))
    data.accounts.splice(index, 1)
  })
}

function rotatedAccount(account: AccountDto, item: AccountRotation): AccountDto {
  const next = { ...account }
  for (const field of ['acc', 'pin'] as const) {
    const ivField = field === 'acc' ? 'IVacc' : 'IVpin'
    if (Object.prototype.hasOwnProperty.call(item, field)) {
      next[field] = item[field] ?? null
    }
    if (Object.prototype.hasOwnProperty.call(item, ivField)) {
      next[ivField] = item[ivField] ?? null
    }
  }
  return normalizeAccount(next)
}

export function rotateLocalAccounts(items: AccountRotation[]): Promise<void> {
  if (recordSession) return mutateRecords(async current => {
    const seen = new Set<number>()
    for (const item of items) {
      if (seen.has(item.id)) throw new Error('Duplicate account in rotation')
      seen.add(item.id)
      const index = readableRecordIndex(current, item.id)
      const account = rotatedAccount(current.accounts[index], item)
      current.vault.records[index] = await encryptRecordAccount(account, current, current.vault.records[index].entryId)
      current.accounts[index] = account
    }
  })
  return mutate(data => {
    const seen = new Set<number>()
    for (const item of items) {
      const index = data.accounts.findIndex(account => account.id === item.id)
      if (index < 0 || seen.has(item.id)) throw new Error(t('轮转包含无效或重复账号', 'Rotation contains missing or duplicate accounts.'))
      seen.add(item.id)
      data.accounts[index] = rotatedAccount(data.accounts[index], item)
    }
  })
}

function parseRecordVault(serialized: string): RecordVault {
  if (serialized.length > MAX_BACKUP_LENGTH) throw new Error('Vault file is too large')
  const value: unknown = JSON.parse(serialized)
  if (!record(value) || value.format !== FORMAT || value.version !== 3 || !Array.isArray(value.records)
    || !Number.isSafeInteger(value.nextId) || (value.nextId as number) < 1) throw new Error('Invalid record vault')
  const ids = new Set<number>()
  const entries = new Set<string>()
  const records = value.records.map((item: unknown): EncryptedRecord => {
    if (!record(item) || !Number.isSafeInteger(item.id) || (item.id as number) <= 0 || (item.id as number) >= (value.nextId as number)
      || typeof item.entryId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(item.entryId)
      || ids.has(item.id as number) || entries.has(item.entryId)) throw new Error('Invalid record identity')
    fromBase64(item.salt, 16)
    fromBase64(item.iv, 12)
    if (fromBase64(item.ciphertext).length < 16) throw new Error('Invalid record ciphertext')
    ids.add(item.id as number); entries.add(item.entryId)
    return { id: item.id as number, entryId: item.entryId, salt: item.salt as string, iv: item.iv as string, ciphertext: item.ciphertext as string }
  })
  return { format: FORMAT, version: 3, nextId: value.nextId as number, records }
}

export function hasRecordLocalVault(): boolean {
  const serialized = localStorage.getItem(STORAGE_KEY)
  if (serialized === null) return false
  try { return parseRecordVault(serialized).version === 3 } catch { return false }
}

/** Raw encrypted backup remains available even when the selected key cannot read any records. */
export function exportLocalVaultSnapshot(): string {
  const serialized = localStorage.getItem(STORAGE_KEY)
  if (serialized === null) throw new Error(t('本机还没有本地账号库', 'There is no local vault on this device.'))
  const header: unknown = JSON.parse(serialized)
  if (record(header) && header.version === 3) parseRecordVault(serialized)
  else parseEnvelope(serialized)
  return serialized
}

function recordAad(item: Pick<EncryptedRecord, 'entryId' | 'salt'>) {
  return new TextEncoder().encode(JSON.stringify({ format: FORMAT, version: 3, entryId: item.entryId, salt: item.salt,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: ITERATIONS } }))
}

function recordKey(current: RecordSession, salt: string): Promise<CryptoKey> {
  if (!current.activeKey) throw new Error(t('请先选择 AES 密钥', 'Select an AES key first.'))
  let key = current.keys.get(salt)
  if (!key) { key = deriveKey(current.activeKey, salt); current.keys.set(salt, key) }
  return key
}

async function decryptRecordAccount(item: EncryptedRecord, current: RecordSession): Promise<LocalAccount> {
  try {
    const key = await recordKey(current, item.salt)
    const plaintext = new Uint8Array(await cryptoApi().subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(item.iv, 12),
      additionalData: recordAad(item), tagLength: 128 }, key, fromBase64(item.ciphertext)))
    try {
      const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext))
      if (!record(value) || value.version !== 3 || Object.prototype.hasOwnProperty.call(value, 'id')) throw new Error('Invalid record payload')
      const account = normalizeAccount({ ...value, id: item.id })
      reencryptAccounts([account], current.activeKey!, current.activeKey!)
      return account
    } finally { plaintext.fill(0) }
  } catch {
    return { id: item.id, web: null, acc: null, pin: null, description: null, classify: null, decryptionFailed: true }
  }
}

async function encryptRecordAccount(account: AccountDto, current: RecordSession, entryId: string = cryptoApi().randomUUID()): Promise<EncryptedRecord> {
  validateActiveKey(current.activeKey ?? '')
  reencryptAccounts([account], current.activeKey!, current.activeKey!)
  const salt = current.writeSalt ??= toBase64(cryptoApi().getRandomValues(new Uint8Array(16)))
  const key = await recordKey(current, salt)
  const iv = cryptoApi().getRandomValues(new Uint8Array(12))
  const payload: Record<string, unknown> = { version: 3 }
  for (const field of fields) payload[field] = account[field]
  const plaintext = new TextEncoder().encode(JSON.stringify(payload))
  try {
    const ciphertext = await cryptoApi().subtle.encrypt({ name: 'AES-GCM', iv, additionalData: recordAad({ entryId, salt }), tagLength: 128 }, key, plaintext)
    return { id: account.id!, entryId, salt, iv: toBase64(iv), ciphertext: toBase64(new Uint8Array(ciphertext)) }
  } finally { plaintext.fill(0) }
}

async function readRecordSession(vault: RecordVault, serialized: string, activeKey: string | null,
  keys = new Map<string, Promise<CryptoKey>>()): Promise<RecordSession> {
  const next: RecordSession = { vault, serialized, activeKey, accounts: [], keys, writeSalt: vault.records[0]?.salt ?? null }
  // One derivation per salt/key group, including wrong-key groups; each row then needs only GCM.
  next.accounts = await Promise.all(vault.records.map(item => decryptRecordAccount(item, next)))
  return next
}

function activateRecordSession(next: RecordSession, expectedGeneration: number) {
  if (generation !== expectedGeneration) throw lockedError()
  session = null
  recordSession = next
  localVaultFieldKey.value = next.activeKey
  localVaultUnlocked.value = true
  localVaultReadError.value = ''
  localVaultUnreadableCount.value = next.accounts.filter(account => account.decryptionFailed).length
}

function requireRecordSession(): RecordSession {
  if (!recordSession || !localVaultUnlocked.value) throw lockedError()
  if (localStorage.getItem(STORAGE_KEY) !== recordSession.serialized) {
    lockLocalVault()
    throw new Error(t('本地账号库已在其他窗口更改，请重新读取', 'The local vault changed in another window. Read it again.'))
  }
  return recordSession
}

function queueRecordOperation<T>(operation: (current: RecordSession, expectedGeneration: number) => Promise<T>): Promise<T> {
  const expectedGeneration = generation
  const pending = writeTail.then(() => {
    if (generation !== expectedGeneration) throw lockedError()
    return operation(requireRecordSession(), expectedGeneration)
  })
  writeTail = pending.catch(() => undefined)
  return pending
}

function assertRecordCurrent(current: RecordSession, expectedGeneration: number) {
  if (generation !== expectedGeneration || recordSession !== current) throw lockedError()
  requireRecordSession()
}

function serializeRecordVault(vault: RecordVault): string {
  const serialized = JSON.stringify(vault)
  if (serialized.length > MAX_BACKUP_LENGTH) throw new Error('Vault file is too large')
  return serialized
}

async function recordsFromLegacy(legacy: Session, aesKey: string): Promise<RecordSession> {
  validateActiveKey(aesKey)
  const accounts = reencryptAccounts(legacy.data.accounts, legacy.fieldKey, aesKey)
  const next: RecordSession = { vault: { format: FORMAT, version: 3, nextId: legacy.data.nextId, records: [] },
    serialized: '', activeKey: aesKey, accounts, keys: new Map(), writeSalt: null }
  for (const account of accounts) next.vault.records.push(await encryptRecordAccount(account, next))
  next.serialized = serializeRecordVault(next.vault)
  return next
}

/** Read directly with the selected AES key. A mismatching key leaves opaque rows visible. */
export async function loadLocalVaultWithActiveKey(aesKey: string | null): Promise<void> {
  lockLocalVault()
  const expectedGeneration = generation
  const serialized = localStorage.getItem(STORAGE_KEY)
  try {
    let next: RecordSession
    let write = false
    if (serialized === null) {
      const vault: RecordVault = { format: FORMAT, version: 3, nextId: 1, records: [] }
      next = await readRecordSession(vault, serializeRecordVault(vault), aesKey)
      write = true
    } else {
      const header: unknown = JSON.parse(serialized)
      if (record(header) && header.version === 3) next = await readRecordSession(parseRecordVault(serialized), serialized, aesKey)
      else {
        if (!aesKey) throw new Error(t('旧版本地账号库需要原密钥转换，请先选择 AES 密钥', 'Select an AES key to convert the legacy local vault.'))
        // Automatic reads must prove this selected key against the stored legacy
        // envelope. Only the explicit migration API may reuse an opened old session.
        const legacy = await decryptData(serialized, aesKey)
        next = await recordsFromLegacy(legacy, aesKey)
        write = true
      }
    }
    if (generation !== expectedGeneration) throw lockedError()
    if (write) await commitStorage(serialized, next.serialized, expectedGeneration)
    else if (localStorage.getItem(STORAGE_KEY) !== serialized) throw new Error(t('账号库已更改，请重新读取', 'The vault changed. Read it again.'))
    activateRecordSession(next, expectedGeneration)
  } catch (error) {
    if (generation === expectedGeneration) localVaultReadError.value = error instanceof Error ? error.message : t('无法读取本地账号库，原密文已保留', 'Could not read the local vault. Its ciphertext has been preserved.')
    throw error
  }
}

/** Compatibility conversion after the old v1 password/device-secret reader succeeds. */
export async function migrateLocalVaultToRecordVault(aesKey: string): Promise<void> {
  validateActiveKey(aesKey)
  return queueSessionOperation(async (current, expectedGeneration) => {
    const next = await recordsFromLegacy(current, aesKey)
    assertSessionCurrent(current, expectedGeneration)
    await commitStorage(current.serialized, next.serialized, expectedGeneration)
    activateRecordSession(next, expectedGeneration)
  })
}

function readableRecordIndex(current: RecordSession, id: number | null | undefined): number {
  const index = current.accounts.findIndex(account => account.id === id)
  if (index < 0) throw new Error(t('账号不存在', 'Account not found.'))
  if (current.accounts[index].decryptionFailed) throw new Error(t('当前 AES 密钥无法解密此条目，不能修改或删除', 'This entry cannot be edited or deleted with the selected AES key.'))
  return index
}

function mutateRecords<T>(change: (candidate: RecordSession) => Promise<T>): Promise<T> {
  return queueRecordOperation(async (current, expectedGeneration) => {
    const candidate: RecordSession = { ...current, vault: { ...current.vault, records: current.vault.records.map(item => ({ ...item })) },
      accounts: current.accounts.map(account => ({ ...account })), keys: new Map(current.keys) }
    const result = await change(candidate)
    candidate.serialized = serializeRecordVault(candidate.vault)
    assertRecordCurrent(current, expectedGeneration)
    await commitStorage(current.serialized, candidate.serialized, expectedGeneration)
    activateRecordSession(candidate, expectedGeneration)
    return result
  })
}

/** Merge encrypted rows; local IDs are rebased, while stable entry IDs prevent duplicates. */
export function mergeLocalVaultBackup(backup: string, password?: string, activeAesKey?: string | null): Promise<{ added: number; skipped: number }> {
  const expectedGeneration = generation
  const pending = writeTail.then(async () => {
    if (generation !== expectedGeneration) throw lockedError()
    const activeKey = activeAesKey === undefined ? recordSession?.activeKey ?? null : activeAesKey
    if (backup.length > MAX_BACKUP_LENGTH) throw new Error('Vault file is too large')
    const header: unknown = JSON.parse(backup)
    let incoming: RecordVault
    if (record(header) && header.version === 3) incoming = parseRecordVault(backup)
    else {
      if (!activeKey) throw new Error(t('导入旧版备份前请先选择 AES 密钥', 'Select an AES key before importing a legacy backup.'))
      incoming = (await recordsFromLegacy(await decryptData(backup, password ?? activeKey), activeKey)).vault
    }
    // An import can run from remote Settings without creating or opening an empty
    // on-disk vault first. Parse all inputs before the single final storage commit.
    const stored = localStorage.getItem(STORAGE_KEY)
    let current: RecordSession
    if (stored === null) {
      current = { vault: { format: FORMAT, version: 3, nextId: 1, records: [] }, serialized: '',
        activeKey, accounts: [], keys: new Map(), writeSalt: null }
    } else if (recordSession?.serialized === stored && recordSession.activeKey === activeKey) {
      current = recordSession
    } else {
      const targetHeader: unknown = JSON.parse(stored)
      if (record(targetHeader) && targetHeader.version === 3) current = await readRecordSession(parseRecordVault(stored), stored, activeKey)
      else {
        if (!activeKey) throw new Error(t('请先使用原凭据转换现有旧版本地库，再合并备份', 'Convert the existing legacy vault with its original credential before merging a backup.'))
        let legacy: Session
        try { legacy = await decryptData(stored, activeKey) }
        catch {
          if (!password || password === activeKey) throw new Error(t('请先使用原凭据转换现有旧版本地库，再合并备份', 'Convert the existing legacy vault with its original credential before merging a backup.'))
          try { legacy = await decryptData(stored, password) }
          catch { throw new Error(t('请先使用原凭据转换现有旧版本地库，再合并备份', 'Convert the existing legacy vault with its original credential before merging a backup.')) }
        }
        current = await recordsFromLegacy(legacy, activeKey)
      }
    }
    const existing = new Map(current.vault.records.map(item => [item.entryId, item]))
    const vault: RecordVault = { ...current.vault, records: current.vault.records.map(item => ({ ...item })) }
    let added = 0, skipped = 0
    for (const item of incoming.records) {
      const prior = existing.get(item.entryId)
      if (prior) {
        if (prior.salt !== item.salt || prior.iv !== item.iv || prior.ciphertext !== item.ciphertext) {
          throw new Error(t('备份包含同一条目的不同版本，已保留现有库且未导入', 'The backup contains a conflicting version of an existing entry. Nothing was imported.'))
        }
        skipped++
      } else {
        if (vault.nextId >= Number.MAX_SAFE_INTEGER) throw new Error('Account ID space exhausted')
        vault.records.push({ ...item, id: vault.nextId++ })
        added++
      }
    }
    if (generation !== expectedGeneration) throw lockedError()
    if (localStorage.getItem(STORAGE_KEY) !== stored) throw new Error(t('本地账号库已更改，请重试导入', 'The local vault changed. Retry the import.'))
    if (added === 0) return { added, skipped }
    const serialized = serializeRecordVault(vault)
    const next = await readRecordSession(vault, serialized, activeKey, new Map(current.keys))
    await commitStorage(stored, serialized, expectedGeneration)
    activateRecordSession(next, expectedGeneration)
    return { added, skipped }
  })
  writeTail = pending.catch(() => undefined)
  return pending
}

export function installLocalVaultStorageListener(): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.storageArea === localStorage && (event.key === STORAGE_KEY || event.key === null)) lockLocalVault()
  }
  window.addEventListener('storage', onStorage)
  return () => window.removeEventListener('storage', onStorage)
}
