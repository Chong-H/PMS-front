import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AppVerificationChallenge from '@/components/AppVerificationChallenge.vue'
import { appVerificationChallenge, cancelAppVerification, gestureConfigError, submitUnlockGesture, useSystemVerification } from '@/lib/appVerification'
import { setLanguage } from '@/preferences'

vi.mock('@/lib/appVerification', async () => {
  const { ref, shallowRef } = await import('vue')
  return {
    appVerificationChallenge: shallowRef(null), gestureConfigError: ref(false),
    cancelAppVerification: vi.fn(), submitUnlockGesture: vi.fn(), useSystemVerification: vi.fn(),
  }
})

let page: VueWrapper | undefined
function mountChallenge() {
  page = mount(AppVerificationChallenge, { global: { stubs: { teleport: true } } })
  return page
}
function button(label: string) {
  const target = page!.findAll('button').find(item => item.text() === label)
  if (!target) throw new Error(`Missing button: ${label}`)
  return target
}
async function draw() {
  for (const point of [1, 2, 3, 6, 9, 8]) await page!.get(`[data-point="${point}"]`).trigger('keydown', { key: ' ' })
  await button('Complete pattern').trigger('click'); await flushPromises()
}
beforeEach(() => {
  vi.clearAllMocks(); setLanguage('en')
  gestureConfigError.value = false
  appVerificationChallenge.value = { id: 1, purpose: 'startup', busy: false, error: '', retryAt: 0, systemAvailable: true }
  vi.mocked(submitUnlockGesture).mockResolvedValue(undefined)
  vi.mocked(useSystemVerification).mockResolvedValue(undefined)
})
afterEach(() => {
  page?.unmount(); page = undefined; appVerificationChallenge.value = null
  vi.useRealTimers(); vi.restoreAllMocks()
})

describe('application pattern challenge', () => {
  it('submits a drawn pattern and clears it after a failed verification', async () => {
    vi.mocked(submitUnlockGesture).mockImplementationOnce(async () => {
      appVerificationChallenge.value = { ...appVerificationChallenge.value!, error: 'Incorrect pattern. Draw again.' }
    })
    const wrapper = mountChallenge()
    expect(wrapper.text()).toContain('unlock the app')
    expect(wrapper.find('svg.gesture-trace').exists()).toBe(false)
    await draw()
    expect(submitUnlockGesture).toHaveBeenCalledExactlyOnceWith('123698')
    expect(wrapper.text()).toContain('Incorrect pattern. Draw again.')
    expect(wrapper.findAll('.gesture-point.selected')).toHaveLength(0)
    expect(wrapper.text()).toContain('0 points selected')
  })

  it('blocks drawing throughout the cooldown while permitting system verification and cancellation', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(new Date('2026-12-04T06:00:00Z'))
    appVerificationChallenge.value = { ...appVerificationChallenge.value!, purpose: 'data-mode', retryAt: Date.now() + 30_000 }
    const wrapper = mountChallenge()
    expect(wrapper.text()).toContain('change data mode')
    expect(wrapper.text()).toContain('30 seconds')
    expect(wrapper.get('[data-point="1"]').attributes('disabled')).toBeDefined()
    await wrapper.get('[data-point="1"]').trigger('keydown', { key: ' ' })
    expect(submitUnlockGesture).not.toHaveBeenCalled()
    expect(button('Use system verification').attributes('disabled')).toBeUndefined()
    await button('Use system verification').trigger('click')
    expect(useSystemVerification).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(wrapper.get('[data-point="1"]').attributes('disabled')).toBeUndefined()
    expect(wrapper.text()).not.toContain('Try the pattern again in')
    await button('Cancel verification').trigger('click')
    expect(cancelAppVerification).toHaveBeenCalledOnce()
  })

  it('clears an unsent pattern when a new verification replaces the previous request', async () => {
    const wrapper = mountChallenge()
    await wrapper.get('[data-point="1"]').trigger('keydown', { key: ' ' })
    expect(wrapper.findAll('.gesture-point.selected')).toHaveLength(1)
    appVerificationChallenge.value = { ...appVerificationChallenge.value!, id: 2, purpose: 'gesture-settings' }
    await flushPromises()
    expect(wrapper.text()).toContain('change pattern unlock')
    expect(wrapper.findAll('.gesture-point.selected')).toHaveLength(0)
    expect(submitUnlockGesture).not.toHaveBeenCalled()
  })

  it('disables pattern and duplicate system submissions while busy, but allows cancellation', async () => {
    appVerificationChallenge.value = { ...appVerificationChallenge.value!, busy: true }
    const wrapper = mountChallenge()
    expect(wrapper.get('[data-point="1"]').attributes('disabled')).toBeDefined()
    expect(button('Use system verification').attributes('disabled')).toBeDefined()
    expect(button('Cancel verification').attributes('disabled')).toBeUndefined()
    await button('Cancel verification').trigger('click')
    expect(cancelAppVerification).toHaveBeenCalledOnce()
  })

  it('offers system recovery for damaged settings and omits unavailable system verification in browsers', async () => {
    gestureConfigError.value = true
    const wrapper = mountChallenge()
    expect(wrapper.find('.gesture-pad').exists()).toBe(false)
    expect(wrapper.text()).toContain('configuration could not be read')
    await button('Use system verification').trigger('click')
    expect(useSystemVerification).toHaveBeenCalledOnce()
    appVerificationChallenge.value = { ...appVerificationChallenge.value!, systemAvailable: false }
    await flushPromises()
    expect(wrapper.findAll('button').some(item => item.text() === 'Use system verification')).toBe(false)
    expect(wrapper.text()).toContain('Cancel verification')
  })
})
