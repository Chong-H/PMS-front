import { flushPromises, mount, type DOMWrapper, type VueWrapper } from '@vue/test-utils'
import { NMessageProvider } from 'naive-ui'
import { h } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SecuritySettings from '@/components/SecuritySettings.vue'
import { cancelUserVerification, requestUserVerification, securityChallenge, securityProfile, setupSecurity, updateUserSecurity, useUserAuthorization, type UserProfile } from '@/security'
import { cancelNativeVerification, getNativeSecurityCapabilities, openBiometricEnrollment, type NativeSecurityCapabilities } from '@/lib/nativeSecurity'
import { setLanguage } from '@/preferences'

vi.mock('@/security', async () => {
  const { shallowRef } = await import('vue')
  return { securityProfile: shallowRef(null), securityChallenge: shallowRef(null), cancelUserVerification: vi.fn(), setupSecurity: vi.fn(), requestUserVerification: vi.fn(), updateUserSecurity: vi.fn(), useUserAuthorization: vi.fn() }
})
vi.mock('@/lib/nativeSecurity', () => ({ getNativeSecurityCapabilities: vi.fn(), openBiometricEnrollment: vi.fn(), cancelNativeVerification: vi.fn() }))

let page: VueWrapper | undefined
const wrapped = { salt: 'fixture', iv: 'fixture', ciphertext: 'fixture' }
const profile: UserProfile = { version: 1, id: 'fixture', secretHash: 'fixture', credentials: { password: wrapped }, startupMethods: ['password'], localMethods: ['password'] }
function capabilities(platform: NativeSecurityCapabilities['platform'] = 'unsupported'): NativeSecurityCapabilities {
  const unavailable = { state: 'unsupported' as const, canAuthenticate: false, canEnroll: false, reason: 'platform_unsupported' }
  return { platform, methods: { face: { ...unavailable }, fingerprint: { ...unavailable }, hello: { ...unavailable }, windows: { ...unavailable }, passkey: { ...unavailable } }, biometric: { state: 'unsupported', policy: 'unsupported', canSelectModality: false, protection: 'unsupported' } }
}
function browserCapabilities() {
  const device = capabilities('browser')
  for (const method of ['face', 'fingerprint', 'hello'] as const) device.methods[method].reason = 'browser_native_unavailable'
  device.methods.windows.reason = 'browser_windows_password_unavailable'
  device.methods.passkey = { state: 'available', canAuthenticate: true, canEnroll: true, reason: '' }
  return device
}
function mountPage() {
  page = mount(() => h(NMessageProvider, null, { default: () => h(SecuritySettings, { onboarding: true }) }))
  return page
}
async function click(label: string, scope: Pick<DOMWrapper<Element>, 'findAll'> = page!) {
  const button = scope.findAll('button').find(item => item.text() === label)
  if (!button) throw new Error(`Missing button: ${label}`)
  await button.trigger('click'); await flushPromises()
}
async function fillPassword(value = '4321') {
  await page!.get('#security-password').setValue(value)
  await page!.get('#security-password-confirmation').setValue(value)
}
async function drawPattern() {
  for (const pad of page!.findAll('.gesture-pad')) {
    for (const point of [1, 2, 3, 6, 9, 8]) await pad.get(`[data-point="${point}"]`).trigger('keydown', { key: ' ' })
    await pad.findAll('button').find(button => button.text() === 'Complete pattern')!.trigger('click')
  }
}
beforeEach(() => {
  vi.clearAllMocks(); setLanguage('en')
  securityProfile.value = null; securityChallenge.value = null
  vi.mocked(getNativeSecurityCapabilities).mockResolvedValue(capabilities())
  vi.mocked(cancelNativeVerification).mockResolvedValue(undefined)
  vi.mocked(openBiometricEnrollment).mockResolvedValue(undefined)
  vi.mocked(setupSecurity).mockImplementation(async input => {
    securityProfile.value = { ...structuredClone(profile), credentials: { [input.method]: input.method === 'password' || input.method === 'gesture' ? wrapped : { bindingId: 'fixture', protection: 'fixture' } }, startupMethods: [input.method], localMethods: [input.method] }
  })
  vi.mocked(requestUserVerification).mockResolvedValue({ id: 1 })
  vi.mocked(updateUserSecurity).mockImplementation(async (_auth, changes) => {
    const current = securityProfile.value!
    securityProfile.value = { ...current, credentials: { ...current.credentials,
      ...(changes.password ? { password: wrapped } : {}), ...(changes.gesture ? { gesture: wrapped } : {}),
      ...(changes.enableMethod ? { [changes.enableMethod]: { bindingId: 'fixture', protection: 'fixture' } } : {}) },
      startupMethods: changes.startupMethods ?? current.startupMethods, localMethods: changes.localMethods ?? current.localMethods }
  })
  vi.mocked(useUserAuthorization).mockImplementation(async (_auth, _purpose, action) => action('fixture-secret'))
})
afterEach(async () => {
  // Naive UI messages own auto-hide timers. End them through the provider API
  // while its message instances and jsdom window still exist, before unmounting.
  await flushPromises()
  page?.findComponent(NMessageProvider).vm.destroyAll()
  await flushPromises()
  page?.unmount()
  page = undefined
  securityProfile.value = null
  vi.restoreAllMocks()
})

describe('optional security methods without accounts', () => {
  it('shows methods immediately, has no name/account form, and allows skipping setup', async () => {
    const wrapper = mountPage(); await flushPromises()
    expect(wrapper.find('#security-setup-name').exists()).toBe(false)
    expect(wrapper.find('#security-display-name').exists()).toBe(false)
    expect(wrapper.find('input[autocomplete=nickname]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Create a local user')
    expect(wrapper.find('[data-method=face]').exists()).toBe(true)
    expect(wrapper.find('[data-method=fingerprint]').exists()).toBe(true)
    expect(wrapper.get('[data-method=hello]').findAll('button').every(button => button.attributes('disabled') !== undefined)).toBe(true)
    await click('Skip for now')
    expect(wrapper.findComponent(SecuritySettings).emitted('skip')).toHaveLength(1)
    expect(setupSecurity).not.toHaveBeenCalled()
  })

  it('can enroll a four-character password first without a pre-existing identity or forced twelve characters', async () => {
    const wrapper = mountPage()
    await click('Enroll password')
    await fillPassword('123')
    await wrapper.get('form').trigger('submit')
    expect(setupSecurity).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('at least 4 characters')
    await fillPassword()
    await wrapper.get('form').trigger('submit'); await flushPromises()
    expect(setupSecurity).toHaveBeenCalledWith({ method: 'password', credential: '4321' })
    expect(requestUserVerification).not.toHaveBeenCalled()
    expect(wrapper.findComponent(SecuritySettings).emitted('complete')).toHaveLength(1)
    expect(wrapper.find('#security-password').exists()).toBe(false)
  })

  it('can enroll a pattern as the first method without creating a password', async () => {
    const wrapper = mountPage()
    await click('Enroll pattern'); await drawPattern(); await click('Save pattern')
    expect(setupSecurity).toHaveBeenCalledWith({ method: 'gesture', credential: '123698' })
    expect(requestUserVerification).not.toHaveBeenCalled()
    expect(securityProfile.value?.credentials.password).toBeUndefined()
    expect(wrapper.find('.gesture-pad').exists()).toBe(false)
  })

  it('disables face independently when fingerprint is usable and starts the requested native method only after existing proof', async () => {
    securityProfile.value = structuredClone(profile)
    const device = capabilities('android')
    device.methods.face.reason = 'independent_face_api_unavailable'
    device.methods.fingerprint = { state: 'available', canAuthenticate: true, canEnroll: true, reason: '' }
    vi.mocked(getNativeSecurityCapabilities).mockResolvedValue(device)
    let approve!: (auth: { id: number }) => void
    vi.mocked(requestUserVerification).mockImplementationOnce(() => new Promise(resolve => { approve = resolve }))
    const wrapper = mountPage(); await flushPromises()
    const face = wrapper.get('[data-method=face]')
    expect(face.findAll('button').every(button => button.attributes('disabled') !== undefined)).toBe(true)
    expect(face.text()).toContain('does not expose independent face verification')
    const fingerprint = wrapper.get('[data-method=fingerprint]')
    await click('Verify and enable', fingerprint)
    expect(requestUserVerification).toHaveBeenCalledWith('settings')
    expect(updateUserSecurity).not.toHaveBeenCalled()
    approve({ id: 7 }); await flushPromises()
    expect(updateUserSecurity).toHaveBeenCalledWith({ id: 7 }, { enableMethod: 'fingerprint' })
    expect(vi.mocked(requestUserVerification).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(updateUserSecurity).mock.invocationCallOrder[0]!)
  })

  it('does not enable a target method when existing authentication is cancelled', async () => {
    securityProfile.value = structuredClone(profile)
    const device = capabilities('windows')
    device.methods.windows = { state: 'available', canAuthenticate: true, canEnroll: false, reason: '' }
    vi.mocked(getNativeSecurityCapabilities).mockResolvedValue(device)
    vi.mocked(requestUserVerification).mockRejectedValueOnce(new Error('Verification cancelled'))
    const wrapper = mountPage(); await flushPromises()
    await click('Verify and enable', wrapper.get('[data-method=windows]'))
    expect(updateUserSecurity).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('Verification cancelled')
  })

  it('explains a first fingerprint scan and allows it to be cancelled without creating a password', async () => {
    const device = capabilities('android')
    device.methods.fingerprint = { state: 'available', canAuthenticate: true, canEnroll: true, reason: '' }
    vi.mocked(getNativeSecurityCapabilities).mockResolvedValue(device)
    let reject!: (error: Error) => void
    vi.mocked(setupSecurity).mockImplementationOnce(() => new Promise((_resolve, failure) => { reject = failure }))
    const wrapper = mountPage(); await flushPromises()
    await click('Verify and enable', wrapper.get('[data-method=fingerprint]'))
    expect(wrapper.get('.native-enrollment').text()).toContain('fingerprint only')
    await click('Cancel enrollment')
    expect(cancelUserVerification).toHaveBeenCalledOnce()
    reject(new Error('Verification cancelled')); await flushPromises()
    expect(securityProfile.value).toBeNull()
    expect(wrapper.find('.native-enrollment').exists()).toBe(false)
  })

  it('can initially enable Windows login password verification without forcing an app password and keeps it separate from biometrics', async () => {
    const device = capabilities('windows')
    device.methods.windows = { state: 'available', canAuthenticate: true, canEnroll: false, reason: '' }
    vi.mocked(getNativeSecurityCapabilities).mockResolvedValue(device)
    const wrapper = mountPage(); await flushPromises()
    expect(wrapper.get('[data-method=windows]').text()).toContain('Windows login password')
    expect(wrapper.get('[data-method=windows]').text()).toContain('current Windows account password in the Windows system prompt')
    expect(wrapper.get('[data-method=windows]').text()).toContain('never saved')
    expect(wrapper.get('[data-method=windows]').text()).not.toContain('PIN')
    expect(wrapper.get('[data-method=windows]').text()).not.toContain('never reads')
    await click('Verify and enable', wrapper.get('[data-method=windows]'))
    expect(setupSecurity).toHaveBeenCalledWith({ method: 'windows' })
    expect(requestUserVerification).not.toHaveBeenCalled()
    expect(securityProfile.value?.credentials.password).toBeUndefined()
  })

  it.each(['first', 'existing'] as const)('enables Windows Hello as a distinct %s method even when dedicated biometrics are unavailable', async stage => {
    if (stage === 'existing') securityProfile.value = structuredClone(profile)
    const device = capabilities('windows')
    device.methods.hello = { state: 'available', canAuthenticate: true, canEnroll: true, reason: '' }
    vi.mocked(getNativeSecurityCapabilities).mockResolvedValue(device)
    const wrapper = mountPage(); await flushPromises()
    const hello = wrapper.get('[data-method=hello]')
    expect(hello.text()).toContain('PIN, face or fingerprint')
    expect(hello.text()).toContain('does not distinguish which option was used')
    expect(wrapper.get('[data-method=windows]').text()).not.toContain('PIN')
    expect(wrapper.get('[data-method=face]').findAll('button').every(button => button.attributes('disabled') !== undefined)).toBe(true)
    expect(wrapper.get('[data-method=fingerprint]').findAll('button').every(button => button.attributes('disabled') !== undefined)).toBe(true)
    await click('Verify and enable', hello)
    if (stage === 'first') {
      expect(setupSecurity).toHaveBeenCalledWith({ method: 'hello' })
      expect(requestUserVerification).not.toHaveBeenCalled()
      expect(securityProfile.value?.credentials.password).toBeUndefined()
    } else {
      expect(requestUserVerification).toHaveBeenCalledWith('settings')
      expect(updateUserSecurity).toHaveBeenCalledWith({ id: 1 }, { enableMethod: 'hello' })
      expect(vi.mocked(requestUserVerification).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(updateUserSecurity).mock.invocationCallOrder[0]!)
    }
  })

  it('opens Windows Hello configuration after existing proof when Hello has not been configured', async () => {
    securityProfile.value = structuredClone(profile)
    const device = capabilities('windows')
    device.methods.hello = { state: 'not_enrolled', canAuthenticate: false, canEnroll: true, reason: 'windows_hello_not_configured' }
    vi.mocked(getNativeSecurityCapabilities).mockResolvedValue(device)
    const wrapper = mountPage(); await flushPromises()
    const hello = wrapper.get('[data-method=hello]')
    expect(hello.text()).toContain('Configure Windows Hello')
    expect(hello.findAll('button')[1]!.attributes('disabled')).toBeDefined()
    await click('Windows Hello settings', hello)
    expect(requestUserVerification).toHaveBeenCalledWith('settings')
    expect(openBiometricEnrollment).toHaveBeenCalledWith('hello')
    expect(setupSecurity).not.toHaveBeenCalled()
    expect(updateUserSecurity).not.toHaveBeenCalled()
  })

  it('selects Hello independently for startup without changing the local policy or selecting dedicated biometrics', async () => {
    securityProfile.value = { ...structuredClone(profile), credentials: { password: wrapped, hello: { bindingId: 'hello', protection: 'windows-dpapi-hello' } } }
    const device = capabilities('windows')
    device.methods.hello = { state: 'available', canAuthenticate: true, canEnroll: true, reason: '' }
    vi.mocked(getNativeSecurityCapabilities).mockResolvedValue(device)
    const wrapper = mountPage(); await flushPromises()
    const startup = wrapper.findAll('.policy-field')[0]!
    await startup.findAll('[role=checkbox]').find(item => item.text() === 'Windows Hello')!.trigger('click')
    await wrapper.get('form').trigger('submit'); await flushPromises()
    expect(updateUserSecurity).toHaveBeenCalledWith({ id: 1 }, { startupMethods: ['password', 'hello'], localMethods: ['password'] })
  })

  it('enables browser WebAuthn first without a username and explains why native-only methods cannot be enabled', async () => {
    vi.mocked(getNativeSecurityCapabilities).mockResolvedValue(browserCapabilities())
    const wrapper = mountPage(); await flushPromises()
    const passkey = wrapper.get('[data-method=passkey]')
    expect(passkey.text()).toContain('Device verification (WebAuthn)')
    expect(passkey.text()).toContain('two system prompts; no username is required')
    expect(passkey.text()).toContain('Bind only a credential stored on this device')
    expect(passkey.text()).toContain('synced or cloud-backed credentials cannot be used in fully local mode')
    expect(passkey.text()).toContain('Windows Hello can offer PIN, face or fingerprint')
    expect(passkey.findAll('button')).toHaveLength(1)
    for (const method of ['face', 'fingerprint', 'hello', 'windows']) {
      expect(wrapper.get(`[data-method=${method}]`).findAll('button').every(button => button.attributes('disabled') !== undefined)).toBe(true)
    }
    expect(wrapper.get('[data-method=hello]').text()).toContain('In a browser, use Device verification (WebAuthn)')
    expect(wrapper.get('[data-method=face]').text()).toContain('cannot directly use this independent device interface')
    expect(wrapper.get('[data-method=windows]').text()).toContain('A web page cannot directly verify a Windows account password')
    await click('Verify and enable', passkey)
    expect(setupSecurity).toHaveBeenCalledWith({ method: 'passkey' })
    expect(requestUserVerification).not.toHaveBeenCalled()
    expect(openBiometricEnrollment).not.toHaveBeenCalled()
    expect(securityProfile.value?.credentials.password).toBeUndefined()
    expect(wrapper.findComponent(SecuritySettings).emitted('complete')).toHaveLength(1)
  })

  it('waits for an existing proof before binding WebAuthn, then offers policy selection without replacing the credential', async () => {
    securityProfile.value = structuredClone(profile)
    vi.mocked(getNativeSecurityCapabilities).mockResolvedValue(browserCapabilities())
    let approve!: (auth: { id: number }) => void
    vi.mocked(requestUserVerification).mockImplementationOnce(() => new Promise(resolve => { approve = resolve }))
    const wrapper = mountPage(); await flushPromises()
    await click('Verify and enable', wrapper.get('[data-method=passkey]'))
    expect(requestUserVerification).toHaveBeenCalledWith('settings')
    expect(updateUserSecurity).not.toHaveBeenCalled()
    approve({ id: 15 }); await flushPromises()
    expect(updateUserSecurity).toHaveBeenCalledWith({ id: 15 }, { enableMethod: 'passkey' })
    expect(vi.mocked(requestUserVerification).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(updateUserSecurity).mock.invocationCallOrder[0]!)
    const passkey = wrapper.get('[data-method=passkey]')
    expect(passkey.find('button').exists()).toBe(false)
    expect(passkey.text()).toContain('already bound to this browser')
    expect(wrapper.findAll('.policy-field')[0]!.text()).toContain('Device verification (WebAuthn)')
    expect(openBiometricEnrollment).not.toHaveBeenCalled()
  })

  it('allows WebAuthn in either verification policy independently using any selected method', async () => {
    securityProfile.value = { ...structuredClone(profile), credentials: { password: wrapped, passkey: { bindingId: 'web', protection: 'webauthn-local-aes-gcm' } } }
    vi.mocked(getNativeSecurityCapabilities).mockResolvedValue(browserCapabilities())
    const wrapper = mountPage(); await flushPromises()
    const fields = wrapper.findAll('.policy-field')
    for (const field of fields) await field.findAll('[role=checkbox]').find(item => item.text() === 'Device verification (WebAuthn)')!.trigger('click')
    await wrapper.get('form').trigger('submit'); await flushPromises()
    expect(updateUserSecurity).toHaveBeenCalledWith({ id: 1 }, { startupMethods: ['password', 'passkey'], localMethods: ['password', 'passkey'] })
  })

  it('explains an insecure browser context and leaves WebAuthn disabled', async () => {
    const device = browserCapabilities()
    device.methods.passkey = { state: 'unavailable', canAuthenticate: false, canEnroll: false, reason: 'webauthn_insecure_context' }
    vi.mocked(getNativeSecurityCapabilities).mockResolvedValue(device)
    const wrapper = mountPage(); await flushPromises()
    const passkey = wrapper.get('[data-method=passkey]')
    expect(passkey.text()).toContain('requires HTTPS or localhost')
    expect(passkey.get('button').attributes('disabled')).toBeDefined()
    expect(setupSecurity).not.toHaveBeenCalled()
  })

  it('keeps the browser-only WebAuthn entry disabled in the installed app', async () => {
    vi.mocked(getNativeSecurityCapabilities).mockResolvedValue(capabilities('windows'))
    const wrapper = mountPage(); await flushPromises()
    const passkey = wrapper.get('[data-method=passkey]')
    expect(passkey.text()).toContain('for the browser version')
    expect(passkey.findAll('button')).toHaveLength(1)
    expect(passkey.get('button').attributes('disabled')).toBeDefined()
  })

  it('guards device enrollment with an existing method and refreshes the hardware status on demand', async () => {
    securityProfile.value = structuredClone(profile)
    const device = capabilities('android')
    device.methods.fingerprint = { state: 'not_enrolled', canAuthenticate: false, canEnroll: true, reason: 'fingerprint_not_enrolled' }
    vi.mocked(getNativeSecurityCapabilities).mockResolvedValue(device)
    const wrapper = mountPage(); await flushPromises()
    const row = wrapper.get('[data-method=fingerprint]')
    expect(row.findAll('button')[1]!.attributes('disabled')).toBeDefined()
    await click('Enroll fingerprint on device', row)
    expect(requestUserVerification).toHaveBeenCalledWith('settings')
    expect(useUserAuthorization).toHaveBeenCalledWith({ id: 1 }, 'settings', expect.any(Function))
    expect(openBiometricEnrollment).toHaveBeenCalledWith('fingerprint')
    await click('Scan device again')
    expect(getNativeSecurityCapabilities).toHaveBeenCalledTimes(3)
  })

  it('saves independent any-of selections only after verification and permits removal of an unavailable previous method', async () => {
    securityProfile.value = { ...structuredClone(profile), credentials: { password: wrapped, gesture: wrapped, fingerprint: { bindingId: 'fixture', protection: 'fixture' } }, startupMethods: ['password', 'fingerprint'], localMethods: ['gesture'] }
    const wrapper = mountPage(); await flushPromises()
    const startup = wrapper.findAll('.policy-field')[0]!
    const pattern = startup.findAll('[role=checkbox]').find(item => item.text() === 'Pattern')!
    const fingerprint = startup.findAll('[role=checkbox]').find(item => item.text() === 'Fingerprint verification')!
    expect(fingerprint.classes()).not.toContain('n-checkbox--disabled')
    await fingerprint.trigger('click')
    expect(fingerprint.classes()).toContain('n-checkbox--disabled')
    await pattern.trigger('click')
    await wrapper.get('form').trigger('submit'); await flushPromises()
    expect(updateUserSecurity).toHaveBeenCalledWith({ id: 1 }, { startupMethods: ['password', 'gesture'], localMethods: ['gesture'] })
    expect(wrapper.text()).not.toContain('recovery password')
  })

  it('keeps a legacy system record explicit without making it a face or fingerprint option', async () => {
    securityProfile.value = { ...structuredClone(profile), credentials: { system: { bindingId: 'legacy', protection: 'legacy' } }, startupMethods: ['system'], localMethods: ['system'] }
    const wrapper = mountPage(); await flushPromises()
    expect(wrapper.text()).toContain('legacy system verification record')
    expect(wrapper.findAll('.policy-field')[0]!.text()).toContain('Legacy system verification')
    expect(wrapper.get('[data-method=face]').findAll('button').every(button => button.attributes('disabled') !== undefined)).toBe(true)
    expect(wrapper.get('[data-method=fingerprint]').findAll('button').every(button => button.attributes('disabled') !== undefined)).toBe(true)
  })

  it('cancels the page-owned challenge and does not save a credential after leaving', async () => {
    securityProfile.value = structuredClone(profile)
    let finish!: (auth: { id: number }) => void
    vi.mocked(requestUserVerification).mockImplementationOnce(() => {
      securityChallenge.value = { id: 42, purpose: 'settings', methods: ['password'], busy: false, error: '' }
      return new Promise(resolve => { finish = resolve })
    })
    const wrapper = mountPage()
    await click('Change password'); await fillPassword()
    await wrapper.get('form').trigger('submit')
    wrapper.unmount(); page = undefined
    expect(cancelUserVerification).toHaveBeenCalledOnce()
    finish({ id: 42 }); await flushPromises()
    expect(updateUserSecurity).not.toHaveBeenCalled()
  })
})
