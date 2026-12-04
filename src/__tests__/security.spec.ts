import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLanguage } from '@/preferences'
import {
  USER_SECURITY_KEY, cancelUserVerification, completeUserVerification, loadUserSecurity,
  requestUserVerification, securityChallenge, securityProfile, securityProfileError,
  setupSecurity, setupUser, updateUserSecurity, useUserAuthorization,
  type SecurityAuthorization, type VerificationMethod, type VerificationPurpose,
} from '@/security'

const native = vi.hoisted(() => ({
  getNativeSecurityCapabilities: vi.fn(), protectUserSecret: vi.fn(), unprotectUserSecret: vi.fn(),
  cancelNativeVerification: vi.fn(),
}))
vi.mock('@/lib/nativeSecurity', () => native)
const deviceVault = vi.hoisted(() => ({ loadDeviceVaultSecret: vi.fn(), removeDeviceVaultSecret: vi.fn(), withDeviceVaultLock: vi.fn() }))
vi.mock('@/lib/deviceVault', () => deviceVault)

const password = 'a strong local user password'
const gesture = '123698'
const attemptsKey = 'PMS_USER_SECURITY_ATTEMPTS'

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  localStorage.clear()
  setLanguage('en')
  loadUserSecurity()
  vi.resetAllMocks()
  const available = { state: 'available', canAuthenticate: true, canEnroll: true, reason: '' }
  native.getNativeSecurityCapabilities.mockResolvedValue({ methods: { face: available, fingerprint: available, windows: available, hello: available, passkey: available } })
  native.cancelNativeVerification.mockResolvedValue(undefined)
  deviceVault.loadDeviceVaultSecret.mockResolvedValue(null)
  deviceVault.removeDeviceVaultSecret.mockResolvedValue(undefined)
  deviceVault.withDeviceVaultLock.mockImplementation(action => action())
})

afterEach(() => {
  cancelUserVerification()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

async function authorize(purpose: VerificationPurpose, method: VerificationMethod = 'password', credential = password) {
  const pending = requestUserVerification(purpose)
  await completeUserVerification(method, credential)
  expect(securityChallenge.value).toBeNull()
  return pending
}

function consume(auth: SecurityAuthorization, purpose: VerificationPurpose) {
  return useUserAuthorization(auth, purpose, secret => secret)
}

async function setupWithGesture() {
  await setupUser({ displayName: 'Local user', password })
  await updateUserSecurity(await authorize('settings'), {
    gesture, startupMethods: ['password'], localMethods: ['gesture'],
  })
}

describe('user credential wrappers and scoped authorizations', () => {
  it('enrolls a four-character passphrase directly without creating an account or name', async () => {
    await expect(setupSecurity({ method: 'password', credential: '123' })).rejects.toThrow('4 characters')
    expect(localStorage.getItem(USER_SECURITY_KEY)).toBeNull()
    await setupSecurity({ method: 'password', credential: '1234' })
    const saved = JSON.parse(localStorage.getItem(USER_SECURITY_KEY)!)
    expect(saved).not.toHaveProperty('displayName')
    expect(saved).not.toHaveProperty('username')
    expect(saved.credentials).toHaveProperty('password')
    expect(saved.startupMethods).toEqual(['password'])
    expect(atob(await consume(await authorize('startup', 'password', '1234'), 'startup'))).toHaveLength(32)
  })

  it('allows the first enrolled method to be a gesture without a mandatory passphrase', async () => {
    await setupSecurity({ method: 'gesture', credential: gesture })
    expect(securityProfile.value?.credentials.password).toBeUndefined()
    expect(securityProfile.value?.startupMethods).toEqual(['gesture'])
    expect(securityProfile.value?.localMethods).toEqual(['gesture'])
    const root = await consume(await authorize('settings', 'gesture', gesture), 'settings')
    expect(await consume(await authorize('local', 'gesture', gesture), 'local')).toBe(root)
    expect(JSON.parse(localStorage.getItem(USER_SECURITY_KEY)!)).not.toHaveProperty('displayName')
  })

  it.each(['face', 'fingerprint', 'windows', 'hello', 'passkey'] as const)('enrolls %s as a distinct first method and only unwraps that device binding', async method => {
    let protectedRoot = ''
    const protection = method === 'hello' ? 'windows-dpapi-hello' : method === 'passkey' ? 'webauthn-local-aes-gcm' : 'device-protected'
    native.protectUserSecret.mockImplementation(async (_id, secret) => {
      protectedRoot = secret
      return { bindingId: 'device-binding', protection }
    })
    await setupSecurity({ method })
    expect(native.protectUserSecret).toHaveBeenCalledWith(securityProfile.value!.id, protectedRoot, method)
    expect(Object.keys(securityProfile.value!.credentials)).toEqual([method])
    expect(securityProfile.value!.startupMethods).toEqual([method])
    expect(securityProfile.value!.credentials[method]?.protection).toBe(protection)
    loadUserSecurity()
    expect(Object.keys(securityProfile.value!.credentials)).toEqual([method])
    native.unprotectUserSecret.mockResolvedValue(protectedRoot)
    const pending = requestUserVerification('startup')
    const differentMethod = method === 'face' ? 'fingerprint' : 'face'
    await completeUserVerification(differentMethod)
    expect(native.unprotectUserSecret).not.toHaveBeenCalled()
    await completeUserVerification(method)
    expect(await consume(await pending, 'startup')).toBe(protectedRoot)
    expect(native.unprotectUserSecret).toHaveBeenCalledWith(securityProfile.value!.id, method)
  })

  it.each(['hello', 'passkey'] as const)('requires an existing proof before adding %s, retaining a distinct binding and context selections', async method => {
    await setupSecurity({ method: 'gesture', credential: gesture })
    await expect(updateUserSecurity({ id: 100 }, { enableMethod: method })).rejects.toThrow('expired')
    expect(native.protectUserSecret).not.toHaveBeenCalled()
    const root = await consume(await authorize('local', 'gesture', gesture), 'local')
    const binding = { bindingId: `${method}-binding`, protection: method === 'hello' ? 'windows-dpapi-hello' : 'webauthn-local-aes-gcm' }
    native.protectUserSecret.mockResolvedValue(binding)
    await updateUserSecurity(await authorize('settings', 'gesture', gesture), {
      enableMethod: method, startupMethods: [method], localMethods: ['gesture', method],
    })
    expect(native.protectUserSecret).toHaveBeenCalledWith(securityProfile.value!.id, root, method)
    expect(securityProfile.value!.credentials[method]).toEqual(binding)
    expect(securityProfile.value!.credentials.system).toBeUndefined()
    expect(securityProfile.value!.credentials.windows).toBeUndefined()
    native.unprotectUserSecret.mockResolvedValue(root)
    expect(await consume(await authorize('startup', method), 'startup')).toBe(root)
    expect(native.unprotectUserSecret).toHaveBeenCalledWith(securityProfile.value!.id, method)
  })

  it('does not enroll an unavailable independent biometric or substitute a mixed-system method', async () => {
    native.getNativeSecurityCapabilities.mockResolvedValue({ methods: {
      face: { state: 'unsupported', canAuthenticate: false },
      fingerprint: { state: 'not_enrolled', canAuthenticate: false },
      windows: { state: 'available', canAuthenticate: true },
      hello: { state: 'unsupported', canAuthenticate: false },
      passkey: { state: 'unsupported', canAuthenticate: false },
    } })
    await expect(setupSecurity({ method: 'face' })).rejects.toThrow('cannot authenticate')
    await expect(setupSecurity({ method: 'fingerprint' })).rejects.toThrow('cannot authenticate')
    await expect(setupSecurity({ method: 'hello' })).rejects.toThrow('cannot authenticate')
    await expect(setupSecurity({ method: 'passkey' })).rejects.toThrow('cannot authenticate')
    expect(native.protectUserSecret).not.toHaveBeenCalled()
    expect(localStorage.getItem(USER_SECURITY_KEY)).toBeNull()
    await setupSecurity({ method: 'password', credential: '1234' })
    await expect(updateUserSecurity(await authorize('settings', 'password', '1234'), { enableSystem: true })).rejects.toThrow('separately')
  })

  it('continues to unwrap an existing mixed-system binding without re-enrolling or relabeling it', async () => {
    await setupUser({ displayName: 'Existing installation', password })
    const root = await consume(await authorize('local'), 'local')
    const original = JSON.parse(localStorage.getItem(USER_SECURITY_KEY)!)
    original.credentials.system = { bindingId: 'previous-binding', protection: 'android-keystore-auth-per-use' }
    original.startupMethods = ['system']
    localStorage.setItem(USER_SECURITY_KEY, JSON.stringify(original))
    loadUserSecurity()
    native.unprotectUserSecret.mockResolvedValue(root)
    expect(await consume(await authorize('startup', 'system'), 'startup')).toBe(root)
    expect(native.unprotectUserSecret).toHaveBeenCalledWith(original.id)
    expect(native.protectUserSecret).not.toHaveBeenCalled()
    expect(securityProfile.value?.credentials.password).toEqual(original.credentials.password)
  })

  it.each(['fingerprint', 'passkey'] as const)('requires an existing proof before enabling %s and refuses a cancelled late enrollment', async method => {
    await setupSecurity({ method: 'gesture', credential: gesture })
    await expect(updateUserSecurity({ id: 100 }, { enableMethod: method })).rejects.toThrow('expired')
    expect(native.protectUserSecret).not.toHaveBeenCalled()
    const original = localStorage.getItem(USER_SECURITY_KEY)
    const auth = await authorize('settings', 'gesture', gesture)
    let finish!: () => void
    native.protectUserSecret.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ bindingId: 'new-binding', protection: 'device-protected' })
    }))
    const enabling = updateUserSecurity(auth, { enableMethod: method })
    const rejected = expect(enabling).rejects.toThrow('cancelled')
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    cancelUserVerification()
    finish()
    await rejected
    expect(native.cancelNativeVerification).toHaveBeenCalledOnce()
    expect(localStorage.getItem(USER_SECURITY_KEY)).toBe(original)
    expect(securityProfile.value?.credentials[method]).toBeUndefined()
  })

  it.each(['gesture', 'passkey'] as const)('reuses an existing anonymous vault secret when enrolling %s and removes its unverified unlock path only after saving a credential', async method => {
    const existing = btoa(String.fromCharCode(...webcrypto.getRandomValues(new Uint8Array(32))))
    deviceVault.loadDeviceVaultSecret.mockResolvedValue(existing)
    native.protectUserSecret.mockResolvedValue({ bindingId: 'passkey-binding', protection: 'webauthn-local-aes-gcm' })
    native.unprotectUserSecret.mockResolvedValue(existing)
    await setupSecurity({ method, credential: gesture })
    expect(await consume(await authorize('local', method, gesture), 'local')).toBe(existing)
    expect(deviceVault.removeDeviceVaultSecret).toHaveBeenCalledWith(existing)
    expect(localStorage.getItem(USER_SECURITY_KEY)).not.toContain(existing)
  })

  it('preserves the anonymous key if a credential cannot be saved, and preserves saved credentials if cleanup fails', async () => {
    const existing = btoa(String.fromCharCode(...webcrypto.getRandomValues(new Uint8Array(32))))
    deviceVault.loadDeviceVaultSecret.mockResolvedValue(existing)
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Disk full') })
    await expect(setupSecurity({ method: 'gesture', credential: gesture })).rejects.toThrow('Disk full')
    expect(deviceVault.removeDeviceVaultSecret).not.toHaveBeenCalled()
    expect(localStorage.getItem(USER_SECURITY_KEY)).toBeNull()
    set.mockRestore()
    deviceVault.removeDeviceVaultSecret.mockRejectedValueOnce(new Error('Storage unavailable'))
    await expect(setupSecurity({ method: 'gesture', credential: gesture })).rejects.toThrow('method was saved')
    expect(await consume(await authorize('local', 'gesture', gesture), 'local')).toBe(existing)
  })

  it('retries anonymous-key cleanup with a verified root before releasing a protected action', async () => {
    const existing = btoa(String.fromCharCode(...webcrypto.getRandomValues(new Uint8Array(32))))
    deviceVault.loadDeviceVaultSecret.mockResolvedValue(existing)
    deviceVault.removeDeviceVaultSecret.mockRejectedValueOnce(new Error('Storage unavailable'))
    await expect(setupSecurity({ method: 'gesture', credential: gesture })).rejects.toThrow('Verify with an enrolled method to retry')
    const saved = localStorage.getItem(USER_SECURITY_KEY)
    const action = vi.fn(() => 'opened')
    deviceVault.removeDeviceVaultSecret.mockClear()
    const auth = await authorize('local', 'gesture', gesture)
    await expect(useUserAuthorization(auth, 'local', secret => {
      expect(deviceVault.removeDeviceVaultSecret).toHaveBeenCalledWith(secret)
      expect(secret).toBe(existing)
      return action()
    })).resolves.toBe('opened')
    expect(action).toHaveBeenCalledOnce()
    expect(localStorage.getItem(USER_SECURITY_KEY)).toBe(saved)
  })

  it('withholds the root and protected action when authenticated cleanup still fails, then permits a fresh proof to retry', async () => {
    await setupSecurity({ method: 'gesture', credential: gesture })
    const saved = localStorage.getItem(USER_SECURITY_KEY)
    const auth = await authorize('local', 'gesture', gesture)
    const action = vi.fn()
    deviceVault.removeDeviceVaultSecret.mockRejectedValueOnce(new Error('Storage unavailable'))
    await expect(useUserAuthorization(auth, 'local', action)).rejects.toThrow('Local data is preserved')
    expect(action).not.toHaveBeenCalled()
    expect(localStorage.getItem(USER_SECURITY_KEY)).toBe(saved)
    await expect(useUserAuthorization(auth, 'local', action)).rejects.toThrow('expired')
    await useUserAuthorization(await authorize('local', 'gesture', gesture), 'local', action)
    expect(action).toHaveBeenCalledOnce()
  })

  it.each(['changed', 'cancelled'] as const)('does not release a root if authorization is %s while cleanup is pending', async reason => {
    await setupSecurity({ method: 'gesture', credential: gesture })
    const auth = await authorize('local', 'gesture', gesture)
    const action = vi.fn()
    let finish!: () => void
    deviceVault.removeDeviceVaultSecret.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    const consuming = useUserAuthorization(auth, 'local', action)
    const rejected = expect(consuming).rejects.toThrow(reason)
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    if (reason === 'changed') {
      const current = JSON.parse(localStorage.getItem(USER_SECURITY_KEY)!)
      localStorage.setItem(USER_SECURITY_KEY, JSON.stringify({ ...current, displayName: 'Other window' }))
    } else cancelUserVerification()
    finish()
    await rejected
    expect(action).not.toHaveBeenCalled()
  })

  it.each(['fingerprint', 'passkey'] as const)('rejects a changed anonymous key and cancelled %s enrollment before persisting a new credential', async method => {
    const first = btoa(String.fromCharCode(...webcrypto.getRandomValues(new Uint8Array(32))))
    const second = btoa(String.fromCharCode(...webcrypto.getRandomValues(new Uint8Array(32))))
    deviceVault.loadDeviceVaultSecret.mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    await expect(setupSecurity({ method: 'gesture', credential: gesture })).rejects.toThrow('encryption changed')
    expect(localStorage.getItem(USER_SECURITY_KEY)).toBeNull()
    expect(deviceVault.removeDeviceVaultSecret).not.toHaveBeenCalled()

    let finish!: () => void
    native.protectUserSecret.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ bindingId: 'device-binding', protection: 'device-protected' })
    }))
    const enrollment = setupSecurity({ method })
    const rejected = expect(enrollment).rejects.toThrow('cancelled')
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    cancelUserVerification()
    finish()
    await rejected
    expect(native.cancelNativeVerification).toHaveBeenCalledOnce()
    expect(localStorage.getItem(USER_SECURITY_KEY)).toBeNull()
  })

  it('creates real encrypted wrappers without persisting passwords or the shared root secret', async () => {
    await setupUser({ displayName: '  Local user  ', password })
    const raw = localStorage.getItem(USER_SECURITY_KEY)!
    const root = await consume(await authorize('startup'), 'startup')
    expect(Uint8Array.from(atob(root), char => char.charCodeAt(0))).toHaveLength(32)
    expect(raw).not.toContain(password)
    expect(raw).not.toContain(root)
    expect(JSON.parse(raw)).toMatchObject({ version: 1, displayName: 'Local user', startupMethods: ['password'], localMethods: ['password'] })
    expect(JSON.parse(raw).credentials.password).toEqual({ salt: expect.any(String), iv: expect.any(String), ciphertext: expect.any(String) })
    expect(Object.keys(localStorage).filter(key => key.startsWith('PMS_'))).toEqual([USER_SECURITY_KEY])
    const reloaded = loadUserSecurity()
    expect(reloaded?.id).toBe(JSON.parse(raw).id)
    expect(await consume(await authorize('local'), 'local')).toBe(root)
  })

  it('enforces separate startup/local selections while settings accepts every enrolled method', async () => {
    await setupWithGesture()
    const startup = requestUserVerification('startup')
    expect(securityChallenge.value?.methods).toEqual(['password'])
    await completeUserVerification('gesture', gesture)
    expect(securityChallenge.value?.error).toContain('not enabled')
    await completeUserVerification('password', password)
    const root = await consume(await startup, 'startup')

    const local = requestUserVerification('local')
    expect(securityChallenge.value?.methods).toEqual(['gesture'])
    await completeUserVerification('password', password)
    expect(securityChallenge.value?.error).toContain('not enabled')
    await completeUserVerification('gesture', gesture)
    expect(await consume(await local, 'local')).toBe(root)

    const recovery = requestUserVerification('settings')
    expect(securityChallenge.value?.methods).toEqual(['password', 'gesture'])
    await completeUserVerification('password', password)
    expect(await consume(await recovery, 'settings')).toBe(root)
    expect(await consume(await authorize('settings', 'gesture', gesture), 'settings')).toBe(root)
  })

  it('does not resolve invalid credentials and blocks repeated failures for 30 seconds', async () => {
    await setupUser({ displayName: 'Local user', password })
    const pending = requestUserVerification('startup')
    const resolved = vi.fn()
    void pending.then(resolved)
    for (let index = 0; index < 5; index++) await completeUserVerification('password', 'incorrect password')
    expect(resolved).not.toHaveBeenCalled()
    expect(securityChallenge.value?.busy).toBe(false)
    const until = JSON.parse(localStorage.getItem(attemptsKey)!).until
    expect(until).toBeGreaterThan(Date.now())
    const decrypt = vi.spyOn(webcrypto.subtle, 'decrypt')
    await completeUserVerification('password', password)
    expect(decrypt).not.toHaveBeenCalled()
    expect(securityChallenge.value?.error).toContain('Too many attempts')
    const now = vi.spyOn(Date, 'now').mockReturnValue(until + 1)
    await completeUserVerification('password', password)
    const root = await consume(await pending, 'startup')
    expect(atob(root)).toHaveLength(32)
    expect(localStorage.getItem(attemptsKey)).toBeNull()
    now.mockRestore()
  })

  it('does not trust mutable public prompt/profile state to authorize a disallowed context', async () => {
    await setupWithGesture()
    const pending = requestUserVerification('startup')
    const resolved = vi.fn()
    void pending.then(resolved)
    securityChallenge.value!.methods.push('gesture')
    securityChallenge.value!.purpose = 'local'
    securityProfile.value!.startupMethods.push('gesture')
    await completeUserVerification('gesture', gesture)
    expect(resolved).not.toHaveBeenCalled()
    expect(securityChallenge.value?.methods).toEqual(['password'])
    expect(securityChallenge.value?.purpose).toBe('startup')
    await completeUserVerification('password', password)
    const grant = await pending
    expect(atob(await consume(grant, 'startup'))).toHaveLength(32)
    const next = requestUserVerification('startup')
    expect(securityChallenge.value?.methods).toEqual(['password'])
    await completeUserVerification('password', password)
    expect(atob(await consume(await next, 'startup'))).toHaveLength(32)
  })

  it('does not issue a grant when cancelled during asynchronous credential decryption', async () => {
    await setupUser({ displayName: 'Local user', password })
    const pending = requestUserVerification('local')
    const cancelled = expect(pending).rejects.toThrow('cancelled')
    const realDecrypt = webcrypto.subtle.decrypt.bind(webcrypto.subtle)
    let resume: (() => void) | undefined
    vi.spyOn(webcrypto.subtle, 'decrypt').mockImplementationOnce(async (...args) => {
      const result = await realDecrypt(...args)
      await new Promise<void>(resolve => { resume = resolve })
      return result
    })
    const completing = completeUserVerification('password', password)
    await vi.waitFor(() => expect(resume).toBeTypeOf('function'))
    cancelUserVerification()
    await cancelled
    resume!()
    await completing
    expect(securityChallenge.value).toBeNull()
    const fresh = await authorize('local')
    expect(atob(await consume(fresh, 'local'))).toHaveLength(32)
  })

  it('makes grants unforgeable, one-use, purpose-bound, and expired at the deadline', async () => {
    await setupUser({ displayName: 'Local user', password })
    const first = await authorize('startup')
    await expect(consume({ id: first.id }, 'startup')).rejects.toThrow('expired')
    const root = await consume(first, 'startup')
    await expect(consume(first, 'startup')).rejects.toThrow('expired')
    const second = await authorize('local')
    await expect(consume(second, 'settings')).rejects.toThrow('expired')
    await expect(consume(second, 'local')).rejects.toThrow('expired')
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000)
    const expiring = await authorize('settings')
    now.mockReturnValue(61_000)
    await expect(consume(expiring, 'settings')).rejects.toThrow('expired')
    now.mockRestore()
    expect(await consume(await authorize('local'), 'local')).toBe(root)
  })

  it('changes a password without changing the root, invalidating the old password and old grants', async () => {
    await setupUser({ displayName: 'Local user', password })
    const root = await consume(await authorize('local'), 'local')
    const stale = await authorize('local')
    const nextPassword = 'a different strong local user password'
    await updateUserSecurity(await authorize('settings'), { password: nextPassword })
    await expect(consume(stale, 'local')).rejects.toThrow('changed')
    const pending = requestUserVerification('local')
    await completeUserVerification('password', password)
    expect(securityChallenge.value?.error).toContain('Incorrect password')
    await completeUserVerification('password', nextPassword)
    expect(await consume(await pending, 'local')).toBe(root)
    const raw = localStorage.getItem(USER_SECURITY_KEY)!
    expect(raw).not.toContain(nextPassword)
    expect(raw).not.toContain(root)
  })

  it('validates gesture enrollment and decrypts the same root with the enrolled gesture', async () => {
    await setupUser({ displayName: 'Local user', password })
    const original = localStorage.getItem(USER_SECURITY_KEY)
    for (const invalid of ['1234', '123123', '139876', '012345']) {
      await expect(updateUserSecurity(await authorize('settings'), { gesture: invalid })).rejects.toThrow()
      expect(localStorage.getItem(USER_SECURITY_KEY)).toBe(original)
    }
    const root = await consume(await authorize('local'), 'local')
    await updateUserSecurity(await authorize('settings'), { gesture, localMethods: ['gesture'] })
    const pending = requestUserVerification('local')
    await completeUserVerification('gesture', '147896')
    expect(securityChallenge.value?.error).toContain('Incorrect password or gesture')
    await completeUserVerification('gesture', gesture)
    expect(await consume(await pending, 'local')).toBe(root)
    expect(localStorage.getItem(USER_SECURITY_KEY)).not.toContain(gesture)
  })

  it('uses a native-unwrapped secret only if it matches this user, and cancellation cannot complete late', async () => {
    await setupUser({ displayName: 'Local user', password })
    const root = await consume(await authorize('local'), 'local')
    native.protectUserSecret.mockResolvedValue({ bindingId: 'native-binding', protection: 'device-biometric' })
    await updateUserSecurity(await authorize('settings'), { enableMethod: 'fingerprint', localMethods: ['fingerprint'] })
    expect(native.protectUserSecret).toHaveBeenCalledWith(securityProfile.value!.id, root, 'fingerprint')
    const wrongRoot = btoa(String.fromCharCode(...new Uint8Array(32)))
    native.unprotectUserSecret.mockResolvedValueOnce(wrongRoot)
    const pending = requestUserVerification('local')
    await completeUserVerification('fingerprint')
    expect(securityChallenge.value?.error).toContain('does not match')
    native.unprotectUserSecret.mockResolvedValueOnce(root)
    await completeUserVerification('fingerprint')
    expect(await consume(await pending, 'local')).toBe(root)

    let resume: ((secret: string) => void) | undefined
    native.unprotectUserSecret.mockImplementationOnce(() => new Promise(resolve => { resume = resolve }))
    const cancelledPending = requestUserVerification('local')
    const cancelled = expect(cancelledPending).rejects.toThrow('cancelled')
    const late = completeUserVerification('fingerprint')
    await vi.waitFor(() => expect(resume).toBeTypeOf('function'))
    cancelUserVerification()
    expect(native.cancelNativeVerification).toHaveBeenCalledOnce()
    await cancelled
    resume!(root)
    await late
    expect(securityChallenge.value).toBeNull()
  })

  it('keeps the previous credentials when saving an update fails and can still unwrap with them', async () => {
    await setupUser({ displayName: 'Local user', password })
    const root = await consume(await authorize('local'), 'local')
    const original = localStorage.getItem(USER_SECURITY_KEY)!
    const grant = await authorize('settings')
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError') })
    await expect(updateUserSecurity(grant, { password: 'new password that cannot be saved' })).rejects.toThrow()
    expect(localStorage.getItem(USER_SECURITY_KEY)).toBe(original)
    set.mockRestore()
    expect(await consume(await authorize('local'), 'local')).toBe(root)
  })

  it('validates native metadata before writing and never replaces corrupt existing security settings', async () => {
    await setupUser({ displayName: 'Local user', password })
    const original = localStorage.getItem(USER_SECURITY_KEY)!
    native.protectUserSecret.mockResolvedValue({ bindingId: 42, protection: null })
    await expect(updateUserSecurity(await authorize('settings'), { enableMethod: 'fingerprint' })).rejects.toThrow()
    expect(localStorage.getItem(USER_SECURITY_KEY)).toBe(original)
    localStorage.setItem(USER_SECURITY_KEY, '{damaged')
    expect(() => loadUserSecurity()).toThrow('damaged')
    expect(securityProfile.value).toBeNull()
    expect(securityProfileError.value).toContain('damaged')
    await expect(setupUser({ displayName: 'Replacement', password })).rejects.toThrow('already exist')
    expect(localStorage.getItem(USER_SECURITY_KEY)).toBe('{damaged')
  })

  it('rejects changes made by another window before a grant is consumed', async () => {
    await setupUser({ displayName: 'Local user', password })
    const stale = await authorize('local')
    const original = localStorage.getItem(USER_SECURITY_KEY)!
    localStorage.setItem(USER_SECURITY_KEY, JSON.stringify({ ...JSON.parse(original), displayName: 'External update' }))
    await expect(consume(stale, 'local')).rejects.toThrow('changed')
    await expect(requestUserVerification('local')).rejects.toThrow('changed')
    loadUserSecurity()
    expect(atob(await consume(await authorize('local'), 'local'))).toHaveLength(32)
  })

  it('does not issue a grant if the stored profile changes during credential decryption', async () => {
    await setupUser({ displayName: 'Local user', password })
    const pending = requestUserVerification('local')
    const resolved = vi.fn()
    void pending.then(resolved, () => undefined)
    const realDecrypt = webcrypto.subtle.decrypt.bind(webcrypto.subtle)
    let resume: (() => void) | undefined
    vi.spyOn(webcrypto.subtle, 'decrypt').mockImplementationOnce(async (...args) => {
      const result = await realDecrypt(...args)
      await new Promise<void>(resolve => { resume = resolve })
      return result
    })
    const completing = completeUserVerification('password', password)
    await vi.waitFor(() => expect(resume).toBeTypeOf('function'))
    const original = JSON.parse(localStorage.getItem(USER_SECURITY_KEY)!)
    localStorage.setItem(USER_SECURITY_KEY, JSON.stringify({ ...original, displayName: 'External update' }))
    resume!()
    await completing
    expect(resolved).not.toHaveBeenCalled()
    expect(securityChallenge.value?.error).toBeTruthy()
    const cancelled = expect(pending).rejects.toThrow('cancelled')
    cancelUserVerification()
    await cancelled
  })
})
