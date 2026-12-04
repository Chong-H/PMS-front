import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SecurityChallenge from '@/components/SecurityChallenge.vue'
import { cancelUserVerification, completeUserVerification, securityChallenge } from '@/security'
import { setLanguage } from '@/preferences'

vi.mock('@/security', async () => {
  const { shallowRef } = await import('vue')
  return { securityChallenge: shallowRef(null), completeUserVerification: vi.fn(), cancelUserVerification: vi.fn() }
})

let page: VueWrapper | undefined
beforeEach(() => {
  vi.clearAllMocks()
  setLanguage('en')
  securityChallenge.value = { id: 1, purpose: 'startup', methods: ['password', 'gesture'], busy: false, error: '' }
  vi.mocked(completeUserVerification).mockResolvedValue(undefined)
})
afterEach(() => { page?.unmount(); page = undefined; securityChallenge.value = null; vi.restoreAllMocks() })
function mountChallenge() { page = mount(SecurityChallenge, { global: { stubs: { teleport: true } } }); return page }

describe('shared verification challenge', () => {
  it('submits only the selected available method and clears the credential after a failed attempt', async () => {
    vi.mocked(completeUserVerification).mockRejectedValueOnce(new Error('Incorrect password'))
    const wrapper = mountChallenge()
    await wrapper.get('#security-challenge-password').setValue('incorrect fixture')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(completeUserVerification).toHaveBeenCalledWith('password', 'incorrect fixture')
    expect(wrapper.text()).toContain('Incorrect password')
    expect(wrapper.get<HTMLInputElement>('#security-challenge-password').element.value).toBe('')
    expect(wrapper.text()).not.toContain('System verification')
    const pattern = wrapper.findAll('button').find(item => item.text() === 'Pattern')!
    await pattern.trigger('click')
    expect(wrapper.find('.gesture-pad').exists()).toBe(true)
    expect(wrapper.find('#security-challenge-password').exists()).toBe(false)
  })

  it('calls only fingerprint verification and permits cancelling an active native scan', async () => {
    securityChallenge.value = { id: 2, purpose: 'local', methods: ['fingerprint'], busy: false, error: '' }
    const wrapper = mountChallenge()
    expect(wrapper.find('input[type=password]').exists()).toBe(false)
    expect(wrapper.text()).toContain('fingerprint only')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(completeUserVerification).toHaveBeenCalledWith('fingerprint', undefined)
    securityChallenge.value = { ...securityChallenge.value!, busy: true }
    await flushPromises()
    const cancel = wrapper.findAll('button').find(item => item.text() === 'Cancel verification')!
    expect(cancel.attributes('disabled')).toBeUndefined()
    await cancel.trigger('click')
    expect(cancelUserVerification).toHaveBeenCalledOnce()
  })

  it('clears a previous credential when a new challenge replaces it', async () => {
    const wrapper = mountChallenge()
    await wrapper.get('#security-challenge-password').setValue('unsent credential')
    securityChallenge.value = { id: 3, purpose: 'settings', methods: ['password'], busy: false, error: '' }
    await flushPromises()
    expect(wrapper.get<HTMLInputElement>('#security-challenge-password').element.value).toBe('')
    expect(wrapper.text()).toContain('any enrolled method')
    expect(completeUserVerification).not.toHaveBeenCalled()
  })

  it('keeps face, fingerprint and Windows credentials as distinct choices', async () => {
    securityChallenge.value = { id: 4, purpose: 'settings', methods: ['face', 'fingerprint', 'windows'], busy: false, error: '' }
    const wrapper = mountChallenge()
    expect(wrapper.text()).toContain('Face verification')
    expect(wrapper.text()).toContain('Fingerprint verification')
    expect(wrapper.text()).toContain('Windows login password')
    await wrapper.get('form').trigger('submit'); await flushPromises()
    expect(completeUserVerification).toHaveBeenLastCalledWith('face', undefined)
    await wrapper.findAll('button').find(item => item.text() === 'Windows login password')!.trigger('click')
    expect(wrapper.text()).toContain('Windows system prompt')
    expect(wrapper.text()).toContain('current Windows account password')
    expect(wrapper.text()).toContain('never saved')
    expect(wrapper.text()).not.toContain('PIN')
    expect(wrapper.text()).not.toContain('never reads')
    expect(wrapper.find('.gesture-pad').exists()).toBe(false)
    await wrapper.get('form').trigger('submit'); await flushPromises()
    expect(completeUserVerification).toHaveBeenLastCalledWith('windows', undefined)
  })

  it('offers Windows Hello separately and does not label its Windows-chosen option as a dedicated biometric', async () => {
    securityChallenge.value = { id: 5, purpose: 'startup', methods: ['hello', 'fingerprint', 'windows'], busy: false, error: '' }
    const wrapper = mountChallenge()
    expect(wrapper.text()).toContain('Windows Hello')
    expect(wrapper.get('.system-description').text()).toContain('PIN, face or fingerprint')
    expect(wrapper.get('.system-description').text()).toContain('does not distinguish which option was used')
    await wrapper.get('form').trigger('submit'); await flushPromises()
    expect(completeUserVerification).toHaveBeenLastCalledWith('hello', undefined)
    await wrapper.findAll('button').find(item => item.text() === 'Fingerprint verification')!.trigger('click')
    expect(wrapper.get('.system-description').text()).toContain('fingerprint only')
    await wrapper.get('form').trigger('submit'); await flushPromises()
    expect(completeUserVerification).toHaveBeenLastCalledWith('fingerprint', undefined)
    await wrapper.findAll('button').find(item => item.text() === 'Windows login password')!.trigger('click')
    expect(wrapper.get('.system-description').text()).toContain('current Windows account password')
    expect(wrapper.get('.system-description').text()).not.toContain('PIN')
  })

  it('verifies browser WebAuthn without a username and keeps it separate from dedicated biometrics', async () => {
    securityChallenge.value = { id: 6, purpose: 'local', methods: ['passkey', 'fingerprint', 'password'], busy: false, error: '' }
    const wrapper = mountChallenge()
    expect(wrapper.text()).toContain('Device verification (WebAuthn)')
    expect(wrapper.get('.system-description').text()).toContain('browser’s WebAuthn system prompt')
    expect(wrapper.get('.system-description').text()).toContain('PIN, face or fingerprint options chosen by the system')
    expect(wrapper.get('.system-description').text()).toContain('does not distinguish which option was used')
    expect(wrapper.get('.system-description').text()).toContain('No username is required')
    expect(wrapper.find('input').exists()).toBe(false)
    await wrapper.get('form').trigger('submit'); await flushPromises()
    expect(completeUserVerification).toHaveBeenLastCalledWith('passkey', undefined)
    await wrapper.findAll('button').find(item => item.text() === 'Fingerprint verification')!.trigger('click')
    expect(wrapper.get('.system-description').text()).toContain('fingerprint only')
    await wrapper.get('form').trigger('submit'); await flushPromises()
    expect(completeUserVerification).toHaveBeenLastCalledWith('fingerprint', undefined)
  })
})
