import { encryptedFields } from './helpers/accountFixtures'
import { webcrypto } from 'node:crypto'
import { IDBDatabase as FakeIDBDatabase, IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BrowserSecurityError, cancelBrowserVerification, getBrowserSecurityCapability,
  protectBrowserSecret, removeBrowserSecret, unprotectBrowserSecret,
} from '@/lib/browserSecurity'

const profileId = '01234567-89ab-4cde-8fab-0123456789ab'
const secret = btoa(String.fromCharCode(...new Uint8Array(32).fill(42)))
const enc = new TextEncoder()
function b64(bytes: Uint8Array): string { return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') }
function buffer(value: BufferSource): ArrayBuffer { return value instanceof ArrayBuffer ? value.slice(0) : new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice().buffer }
function concat(...parts: Uint8Array[]): Uint8Array {
  const joined = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let offset = 0
  for (const part of parts) { joined.set(part, offset); offset += part.length }
  return joined
}
function derSignature(p1363: Uint8Array): ArrayBuffer {
  const parts = [p1363.slice(0, 32), p1363.slice(32)].map(part => {
    let start = 0
    while (start < part.length - 1 && part[start] === 0) start++
    const integer = part.slice(start)
    const padded = integer[0]! & 0x80 ? concat(new Uint8Array([0]), integer) : integer
    return concat(new Uint8Array([2, padded.length]), padded)
  })
  const content = concat(...parts)
  return concat(new Uint8Array([0x30, content.length]), content).buffer
}
interface Authenticator {
  id: Uint8Array
  userHandle: Uint8Array
  pair: CryptoKeyPair
  spki: ArrayBuffer
  cose: Uint8Array
  count: number
}
interface AssertionChange {
  client: Record<string, unknown>
  authData: Uint8Array
  id: Uint8Array
  userHandle: ArrayBuffer | null
  signature?: ArrayBuffer
  attachment: string
}
let authenticator: Authenticator | undefined
let mutateAssertion: ((change: AssertionChange) => void) | undefined
let createFlags: number
let assertionFlags: number
let fixedCounter: number | undefined
let createAlgorithm: number
let createClient: ((data: Record<string, unknown>) => void) | undefined
let cleanupIntegration: (() => void) | undefined
const create = vi.fn()
const get = vi.fn()
const available = vi.fn()

async function authenticatorData(rpId: string, flags: number, counter: number, registration?: Authenticator): Promise<Uint8Array> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(rpId)))
  const header = new Uint8Array(37)
  header.set(hash); header[32] = flags
  new DataView(header.buffer).setUint32(33, counter)
  if (!registration) return header
  const length = new Uint8Array(2)
  new DataView(length.buffer).setUint16(0, registration.id.length)
  return concat(header, new Uint8Array(16), length, registration.id, registration.cose)
}
async function makeRegistration(options: CredentialCreationOptions): Promise<Credential> {
  const publicKey = options.publicKey!
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const rawJwk = (value: string) => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
  // Genuine P-256 COSE EC2 public key inside the mocked authenticator's attested data.
  const cose = concat(new Uint8Array([0xa5, 1, 2, 3, 0x26, 0x20, 1, 0x21, 0x58, 0x20]), rawJwk(jwk.x!), new Uint8Array([0x22, 0x58, 0x20]), rawJwk(jwk.y!))
  authenticator = { id: crypto.getRandomValues(new Uint8Array(32)), userHandle: new Uint8Array(buffer(publicKey.user.id)), pair,
    spki: await crypto.subtle.exportKey('spki', pair.publicKey), cose, count: 0 }
  const data = { type: 'webauthn.create', challenge: b64(new Uint8Array(buffer(publicKey.challenge))), origin: location.origin, crossOrigin: false }
  createClient?.(data)
  const authData = await authenticatorData(publicKey.rp.id!, createFlags, 0, authenticator)
  return { id: b64(authenticator.id), rawId: authenticator.id.slice().buffer, type: 'public-key', authenticatorAttachment: 'platform',
    response: { clientDataJSON: enc.encode(JSON.stringify(data)).buffer, getAuthenticatorData: () => authData.slice().buffer,
      getPublicKey: () => authenticator!.spki.slice(0), getPublicKeyAlgorithm: () => createAlgorithm } } as unknown as Credential
}
async function makeAssertion(options: CredentialRequestOptions): Promise<Credential> {
  const publicKey = options.publicKey!
  const device = authenticator!
  const counter = fixedCounter ?? ++device.count
  const change: AssertionChange = { client: { type: 'webauthn.get', challenge: b64(new Uint8Array(buffer(publicKey.challenge))), origin: location.origin, crossOrigin: false },
    authData: await authenticatorData(publicKey.rpId!, assertionFlags, counter), id: device.id.slice(), userHandle: device.userHandle.slice().buffer, attachment: 'platform' }
  mutateAssertion?.(change)
  const clientBytes = enc.encode(JSON.stringify(change.client))
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientBytes))
  const signed = concat(change.authData, hash)
  const signature = derSignature(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, device.pair.privateKey, signed)))
  return { id: b64(change.id), rawId: change.id.buffer, type: 'public-key', authenticatorAttachment: change.attachment,
    response: { clientDataJSON: clientBytes.buffer, authenticatorData: change.authData.buffer,
      signature: change.signature ?? signature, userHandle: change.userHandle } } as unknown as Credential
}

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('PublicKeyCredential', class { static isUserVerifyingPlatformAuthenticatorAvailable = available })
  vi.stubGlobal('navigator', { credentials: { create, get } })
  create.mockReset().mockImplementation(makeRegistration)
  get.mockReset().mockImplementation(makeAssertion)
  available.mockReset().mockResolvedValue(true)
  authenticator = undefined; mutateAssertion = undefined; createClient = undefined
  createFlags = 0x45; assertionFlags = 0x05; fixedCounter = undefined; createAlgorithm = -7
})
afterEach(() => { cleanupIntegration?.(); cleanupIntegration = undefined; cancelBrowserVerification(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear() })

async function rawRecord(change?: (record: any) => any, recordProfileId = profileId): Promise<any> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('PassEPEE.browser-security', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('credentials')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction('credentials', change ? 'readwrite' : 'readonly')
      const store = transaction.objectStore('credentials')
      const request = store.get(recordProfileId)
      request.onsuccess = () => { if (change) store.put(change(request.result), recordProfileId) }
      transaction.oncomplete = () => resolve(request.result)
      transaction.onerror = transaction.onabort = () => reject(transaction.error)
    })
  } finally { db.close() }
}
function defer<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

describe('browser WebAuthn local security', () => {
  it('registers a verified platform ES256 credential, encrypts locally, and unlocks using a fresh real signature', async () => {
    expect(await getBrowserSecurityCapability()).toMatchObject({ state: 'available', canAuthenticate: true, canEnroll: true })
    const binding = await protectBrowserSecret(profileId, secret)
    expect(binding).toEqual({ bindingId: expect.stringMatching(/^[a-f0-9-]{36}$/), protection: 'webauthn-local-aes-gcm' })
    expect(create).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledTimes(1)
    expect(create.mock.calls[0]![0].publicKey).toMatchObject({
      rp: { id: location.hostname }, pubKeyCredParams: [{ alg: -7, type: 'public-key' }], attestation: 'none',
      authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'discouraged', userVerification: 'required' },
    })
    const record = await rawRecord()
    expect(record.signCount).toBe(1)
    expect(record.key.extractable).toBe(false)
    expect(record.key.algorithm).toMatchObject({ name: 'AES-GCM', length: 256 })
    await expect(crypto.subtle.exportKey('raw', record.key)).rejects.toThrow()
    expect(record.ciphertext.byteLength).toBe(48)
    expect(JSON.stringify(record)).not.toContain(secret)
    expect(Object.keys(record)).not.toContain('secret')
    await expect(unprotectBrowserSecret(profileId)).resolves.toBe(secret)
    expect((await rawRecord()).signCount).toBe(2)
    expect(get.mock.calls[1]![0].publicKey).toMatchObject({ rpId: location.hostname, userVerification: 'required', allowCredentials: [{ type: 'public-key', transports: ['internal'] }] })
    await removeBrowserSecret(profileId)
    expect(await rawRecord()).toBeUndefined()
    await expect(unprotectBrowserSecret(profileId)).rejects.toMatchObject({ code: 'not_configured' })
  })

  it('does not infer platform support, does not prompt while probing, and rejects insecure or embedded contexts', async () => {
    available.mockResolvedValue(false)
    expect(await getBrowserSecurityCapability()).toMatchObject({ state: 'unavailable', canEnroll: false, reason: 'webauthn_no_platform_authenticator' })
    available.mockRejectedValueOnce(new Error('probe failed'))
    expect(await getBrowserSecurityCapability()).toMatchObject({ canAuthenticate: false, reason: 'webauthn_unavailable' })
    vi.stubGlobal('isSecureContext', false)
    expect(await getBrowserSecurityCapability()).toMatchObject({ state: 'unsupported', reason: 'webauthn_insecure_context' })
    await expect(protectBrowserSecret(profileId, secret)).rejects.toMatchObject({ code: 'unsupported' })
    vi.stubGlobal('window', { isSecureContext: true, self: {}, top: {} })
    expect((await getBrowserSecurityCapability()).state).toBe('unsupported')
    expect(create).not.toHaveBeenCalled(); expect(get).not.toHaveBeenCalled()
  })

  it.each([0x41, 0x44, 0x40])('rejects registration without both UP and UV (flags %i)', async flags => {
    createFlags = flags
    await expect(protectBrowserSecret(profileId, secret)).rejects.toMatchObject({ code: 'verification_failed' })
    expect(await rawRecord()).toBeUndefined()
    expect(get).not.toHaveBeenCalled()
  })

  it.each([0x4d, 0x55, 0x5d])('rejects backup eligibility or synchronization during registration (flags %i)', async flags => {
    createFlags = flags
    await expect(protectBrowserSecret(profileId, secret)).rejects.toMatchObject({ code: 'synced_credential' })
    expect(await rawRecord()).toBeUndefined()
  })

  it.each(['origin', 'challenge', 'type', 'crossOrigin', 'topOrigin'])('binds the registration client data to %s', async field => {
    createClient = data => { data[field] = field === 'crossOrigin' ? true : 'wrong' }
    await expect(protectBrowserSecret(profileId, secret)).rejects.toMatchObject({ code: 'verification_failed' })
    expect(await rawRecord()).toBeUndefined()
  })

  it.each(['origin', 'challenge', 'type', 'crossOrigin', 'topOrigin', 'rpId', 'credentialId', 'userHandle', 'signature', 'attachment', 'UP', 'UV'])('rejects a signed assertion with invalid %s without advancing its stored counter', async field => {
    await protectBrowserSecret(profileId, secret)
    mutateAssertion = change => {
      if (['origin', 'challenge', 'type', 'crossOrigin', 'topOrigin'].includes(field)) change.client[field] = field === 'crossOrigin' ? true : 'wrong'
      if (field === 'rpId') change.authData[0] = change.authData[0]! ^ 1
      if (field === 'credentialId') change.id[0] = change.id[0]! ^ 1
      if (field === 'userHandle') change.userHandle = new Uint8Array(32).buffer
      if (field === 'signature') change.signature = new Uint8Array([0x30, 6, 2, 1, 1, 2, 1, 1]).buffer
      if (field === 'attachment') change.attachment = 'cross-platform'
      if (field === 'UP') change.authData[32] = 4
      if (field === 'UV') change.authData[32] = 1
    }
    await expect(unprotectBrowserSecret(profileId)).rejects.toBeInstanceOf(BrowserSecurityError)
    expect((await rawRecord()).signCount).toBe(1)
  })

  it.each([0x0d, 0x15, 0x1d])('rejects credentials that become backup eligible or synchronized during unlock (flags %i)', async flags => {
    await protectBrowserSecret(profileId, secret)
    assertionFlags = flags
    await expect(unprotectBrowserSecret(profileId)).rejects.toMatchObject({ code: 'synced_credential' })
    expect((await rawRecord()).signCount).toBe(1)
  })

  it('requires the first assertion before persistence and supports authenticators without counters', async () => {
    fixedCounter = 0
    await protectBrowserSecret(profileId, secret)
    await expect(unprotectBrowserSecret(profileId)).resolves.toBe(secret)
    expect((await rawRecord()).signCount).toBe(0)
  })

  it('rejects replayed or regressed signed counters and persists successful advancement', async () => {
    await protectBrowserSecret(profileId, secret)
    fixedCounter = 1
    await expect(unprotectBrowserSecret(profileId)).rejects.toMatchObject({ code: 'replay_detected' })
    fixedCounter = 0
    await expect(unprotectBrowserSecret(profileId)).rejects.toMatchObject({ code: 'replay_detected' })
    fixedCounter = 9
    await expect(unprotectBrowserSecret(profileId)).resolves.toBe(secret)
    expect((await rawRecord()).signCount).toBe(9)
  })

  it('never persists enrollment when the required follow-up signature fails', async () => {
    mutateAssertion = change => { change.client.challenge = 'wrong' }
    await expect(protectBrowserSecret(profileId, secret)).rejects.toMatchObject({ code: 'verification_failed' })
    expect(get).toHaveBeenCalledTimes(1)
    expect(await rawRecord()).toBeUndefined()
  })

  it('rejects unsupported registration algorithms and never overwrites existing or damaged records', async () => {
    createAlgorithm = -257
    await expect(protectBrowserSecret(profileId, secret)).rejects.toMatchObject({ code: 'unsupported' })
    expect(await rawRecord()).toBeUndefined()
    createAlgorithm = -7
    const binding = await protectBrowserSecret(profileId, secret)
    await rawRecord(record => ({ ...record, version: 99 }))
    const calls = create.mock.calls.length
    await expect(protectBrowserSecret(profileId, secret)).rejects.toMatchObject({ code: 'damaged_record' })
    expect(create).toHaveBeenCalledTimes(calls)
    expect((await rawRecord()).bindingId).toBe(binding.bindingId)
    await expect(unprotectBrowserSecret(profileId)).rejects.toMatchObject({ code: 'damaged_record' })
  })

  it('recovers a committed binding with a fresh proof of the same root without registering or replacing it', async () => {
    const binding = await protectBrowserSecret(profileId, secret)
    const original = await rawRecord()
    expect(await protectBrowserSecret(profileId, secret)).toEqual(binding)
    const recovered = await rawRecord()
    expect(create).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledTimes(2)
    expect(recovered.bindingId).toBe(original.bindingId)
    expect(recovered.credentialId).toBe(original.credentialId)
    expect(recovered.ciphertext).toEqual(original.ciphertext)
    expect(recovered.iv).toEqual(original.iv)
    expect(recovered.signCount).toBe(2)
  })

  it('verifies but never replaces an existing binding when the requested root differs', async () => {
    const binding = await protectBrowserSecret(profileId, secret)
    const original = await rawRecord()
    const different = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)))
    await expect(protectBrowserSecret(profileId, different)).rejects.toMatchObject({ code: 'secret_mismatch' })
    const preserved = await rawRecord()
    expect(create).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledTimes(2)
    expect(preserved.bindingId).toBe(binding.bindingId)
    expect(preserved.ciphertext).toEqual(original.ciphertext)
    expect(preserved.signCount).toBe(1)
    await expect(unprotectBrowserSecret(profileId)).resolves.toBe(secret)
  })

  it.each(['origin', 'profileId', 'bindingId', 'credentialId', 'publicKey', 'ciphertext'])('preserves corrupt local %s metadata or ciphertext instead of returning a secret', async field => {
    await protectBrowserSecret(profileId, secret)
    await rawRecord(record => {
      if (field === 'ciphertext') new Uint8Array(record.ciphertext)[0] ^= 1
      else if (field === 'bindingId') record.bindingId = '01234567-89ab-4cde-8fab-0123456789ac'
      else if (field === 'credentialId') record.credentialId = b64(crypto.getRandomValues(new Uint8Array(32)))
      else if (field === 'publicKey') record.publicKey = b64(new Uint8Array([1, 2, 3]))
      else record[field] = 'wrong'
      return record
    })
    await expect(unprotectBrowserSecret(profileId)).rejects.toBeInstanceOf(BrowserSecurityError)
    expect((await rawRecord()).signCount).toBe(1)
  })

  it('does not release a secret or modify the record when storage commits fail', async () => {
    const binding = await protectBrowserSecret(profileId, secret)
    const transaction = FakeIDBDatabase.prototype.transaction
    vi.spyOn(FakeIDBDatabase.prototype, 'transaction').mockImplementation(function (this: InstanceType<typeof FakeIDBDatabase>, ...args) {
      if (args[1] === 'readwrite') throw new DOMException('Simulated write failure', 'UnknownError')
      return transaction.apply(this, args)
    })
    await expect(unprotectBrowserSecret(profileId)).rejects.toMatchObject({ code: 'storage_error' })
    const record = await rawRecord()
    expect(record.bindingId).toBe(binding.bindingId); expect(record.signCount).toBe(1)
  })

  it('does not leave a record behind when the first storage commit fails', async () => {
    const transaction = FakeIDBDatabase.prototype.transaction
    vi.spyOn(FakeIDBDatabase.prototype, 'transaction').mockImplementation(function (this: InstanceType<typeof FakeIDBDatabase>, ...args) {
      if (args[1] === 'readwrite') throw new DOMException('Simulated write failure', 'UnknownError')
      return transaction.apply(this, args)
    })
    await expect(protectBrowserSecret(profileId, secret)).rejects.toMatchObject({ code: 'storage_error' })
    expect(await rawRecord()).toBeUndefined()
  })

  it('aborts enrollment and rejects late create results before they can start another prompt or persist', async () => {
    const waiting = defer<Credential>(); const started = defer<Credential>()
    create.mockImplementationOnce(async options => { const result = await makeRegistration(options); started.resolve(result); return waiting.promise })
    const pending = protectBrowserSecret(profileId, secret)
    const outcome = pending.catch(value => value)
    const result = await started.promise
    cancelBrowserVerification()
    expect(create.mock.calls[0]![0].signal.aborted).toBe(true)
    waiting.resolve(result)
    expect(await outcome).toMatchObject({ code: 'cancelled' })
    expect(get).not.toHaveBeenCalled()
    expect(await rawRecord()).toBeUndefined()
  })

  it('does not release an unlock secret or advance a counter from a late cancelled assertion', async () => {
    await protectBrowserSecret(profileId, secret)
    const waiting = defer<Credential>(); const started = defer<Credential>()
    get.mockImplementationOnce(async options => { const result = await makeAssertion(options); started.resolve(result); return waiting.promise })
    const pending = unprotectBrowserSecret(profileId)
    const outcome = pending.catch(value => value)
    const result = await started.promise
    await expect(unprotectBrowserSecret(profileId)).rejects.toMatchObject({ code: 'busy' })
    cancelBrowserVerification(); waiting.resolve(result)
    expect(await outcome).toMatchObject({ code: 'cancelled' })
    expect((await rawRecord()).signCount).toBe(1)
    await expect(unprotectBrowserSecret(profileId)).resolves.toBe(secret)
  })

  it('accepts an absent user handle for a non-discoverable credential but rejects unsafe scopes before prompting', async () => {
    await protectBrowserSecret(profileId, secret)
    mutateAssertion = change => { change.userHandle = null }
    await expect(unprotectBrowserSecret(profileId)).resolves.toBe(secret)
    for (const invalid of ['', '../outside', profileId.toUpperCase()]) {
      await expect(protectBrowserSecret(invalid, secret)).rejects.toMatchObject({ code: 'invalid_scope' })
      await expect(unprotectBrowserSecret(invalid)).rejects.toMatchObject({ code: 'invalid_scope' })
    }
    await expect(protectBrowserSecret(profileId, 'short')).rejects.toMatchObject({ code: 'invalid_secret' })
  })

  it('migrates an older encrypted vault through a fresh passkey proof, then reopens using only the active AES key', async () => {
    const security = await import('@/security')
    const { openLocalWorkspace } = await import('@/localSecurity')
    const vault = await import('@/lib/localVault')
    const { getOrCreateDeviceVaultSecret, loadDeviceVaultSecret } = await import('@/lib/deviceVault')
    const { accountEncryptionKey, dataMode } = await import('@/dataMode')
    const { store } = await import('@/stores/storeAuth')
    const { decrypt } = await import('@/stores/decode')
    const activeKey = '1234567890123456'
    cleanupIntegration = () => { security.cancelUserVerification(); vault.lockLocalVault(); localStorage.clear(); security.loadUserSecurity(); store.aeskey = null }
    security.loadUserSecurity(); vault.lockLocalVault(); dataMode.value = 'remote'
    store.aeskey = activeKey
    const oldSecret = await getOrCreateDeviceVaultSecret()
    await vault.createLocalVault(oldSecret)
    await vault.addLocalAccount({ web: 'Preserved through browser enrollment', ...encryptedFields({ acc: 'preserved browser user' }, vault.localVaultFieldKey.value!), description: 'Local only' })
    const ciphertext = localStorage.getItem('PMS_LOCAL_VAULT_V1')
    vault.lockLocalVault()
    await security.setupSecurity({ method: 'passkey' })
    expect(await loadDeviceVaultSecret()).toBeNull()
    expect(vault.localVaultUnlocked.value).toBe(false)
    expect(localStorage.getItem('PMS_LOCAL_VAULT_V1')).toBe(ciphertext)
    const opening = openLocalWorkspace()
    await vi.waitFor(() => expect(security.securityChallenge.value?.methods).toEqual(['passkey']))
    await security.completeUserVerification('passkey')
    await opening
    expect(vault.hasRecordLocalVault()).toBe(true)
    expect(dataMode.value).toBe('remote')
    expect(accountEncryptionKey.value).toBe(activeKey)
    expect(vault.listLocalAccounts()[0]!.web).toBe('Preserved through browser enrollment')
    expect(decrypt(vault.listLocalAccounts()[0]!.acc!, activeKey, vault.listLocalAccounts()[0]!.IVacc)).toBe('preserved browser user')
    expect(create).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledTimes(2)
    vault.lockLocalVault()
    await openLocalWorkspace()
    expect(security.securityChallenge.value).toBeNull()
    expect(get).toHaveBeenCalledTimes(2)
    expect(accountEncryptionKey.value).toBe(activeKey)
    expect(vault.listLocalAccounts()).toHaveLength(1)
  })

  it('recovers a passkey addition after profile persistence fails, using fresh password and passkey proofs without replacing the binding', async () => {
    const security = await import('@/security')
    const { openLocalWorkspace } = await import('@/localSecurity')
    const vault = await import('@/lib/localVault')
    const { getOrCreateDeviceVaultSecret } = await import('@/lib/deviceVault')
    const { dataMode } = await import('@/dataMode')
    const { store } = await import('@/stores/storeAuth')
    const activeKey = '1234567890123456'
    cleanupIntegration = () => { security.cancelUserVerification(); vault.lockLocalVault(); localStorage.clear(); security.loadUserSecurity(); store.aeskey = null }
    security.loadUserSecurity(); vault.lockLocalVault(); dataMode.value = 'remote'
    store.aeskey = activeKey
    const oldSecret = await getOrCreateDeviceVaultSecret()
    await vault.createLocalVault(oldSecret)
    await vault.addLocalAccount({ web: 'Preserved through quota recovery' })
    vault.lockLocalVault()
    await security.setupSecurity({ method: 'password', credential: '2468' })
    const beforeProfile = localStorage.getItem('PMS_USER_SECURITY_V1')
    const beforeVault = localStorage.getItem('PMS_LOCAL_VAULT_V1')
    const id = security.securityProfile.value!.id
    const authorize = async () => {
      const requested = security.requestUserVerification('settings')
      await security.completeUserVerification('password', '2468')
      return requested
    }
    const first = await authorize()
    const originalSet = Storage.prototype.setItem
    const quotaFailure = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key === 'PMS_USER_SECURITY_V1') {
        quotaFailure.mockRestore()
        throw new DOMException('Simulated quota exhaustion', 'QuotaExceededError')
      }
      return originalSet.call(this, key, value)
    })
    await expect(security.updateUserSecurity(first, { enableMethod: 'passkey' })).rejects.toThrow()
    expect(localStorage.getItem('PMS_USER_SECURITY_V1')).toBe(beforeProfile)
    expect(security.securityProfile.value!.credentials.passkey).toBeUndefined()
    const orphan = await rawRecord(undefined, id)
    expect(orphan.bindingId).toBeTruthy()
    expect(orphan.signCount).toBe(1)
    const fresh = await authorize()
    await security.updateUserSecurity(fresh, { enableMethod: 'passkey' })
    expect(security.securityProfile.value!.credentials.passkey).toEqual({ bindingId: orphan.bindingId, protection: 'webauthn-local-aes-gcm' })
    expect(JSON.parse(localStorage.getItem('PMS_USER_SECURITY_V1')!).credentials.passkey.bindingId).toBe(orphan.bindingId)
    const recovered = await rawRecord(undefined, id)
    expect(recovered.bindingId).toBe(orphan.bindingId)
    expect(recovered.ciphertext).toEqual(orphan.ciphertext)
    expect(recovered.signCount).toBe(2)
    expect(create).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledTimes(2)
    expect(localStorage.getItem('PMS_LOCAL_VAULT_V1')).toBe(beforeVault)
    const opening = openLocalWorkspace()
    await vi.waitFor(() => expect(security.securityChallenge.value?.purpose).toBe('local'))
    await security.completeUserVerification('password', '2468')
    await opening
    expect(vault.hasRecordLocalVault()).toBe(true)
    expect(dataMode.value).toBe('remote')
    expect(vault.localVaultFieldKey.value).toBe(activeKey)
    expect(vault.listLocalAccounts()[0]!.web).toBe('Preserved through quota recovery')
    vault.lockLocalVault()
    await openLocalWorkspace()
    expect(security.securityChallenge.value).toBeNull()
    expect(get).toHaveBeenCalledTimes(2)
    expect((await rawRecord(undefined, id)).bindingId).toBe(orphan.bindingId)
  })
})
