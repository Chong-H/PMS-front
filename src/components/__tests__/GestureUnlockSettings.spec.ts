import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { NMessageProvider } from 'naive-ui'
import { h } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import GestureUnlockSettings from '@/components/GestureUnlockSettings.vue'
import { appVerificationChallenge, cancelAppVerification, gestureConfigError, hasGestureUnlock, refreshGestureUnlock, removeUnlockGesture, saveUnlockGesture } from '@/lib/appVerification'
import { setLanguage } from '@/preferences'

vi.mock('@/lib/appVerification', async () => {
  const { ref, shallowRef } = await import('vue')
  return {
    appVerificationChallenge: shallowRef(null), gestureConfigError: ref(false), hasGestureUnlock: ref(false),
    refreshGestureUnlock: vi.fn(), cancelAppVerification: vi.fn(), saveUnlockGesture: vi.fn(), removeUnlockGesture: vi.fn(),
  }
})

let page: VueWrapper | undefined
const savedPattern = [1, 2, 3, 6, 9, 8]
function mountSettings() {
  page = mount(() => h(NMessageProvider, null, { default: () => h(GestureUnlockSettings) }))
  return page
}
function button(label: string) {
  const target = page!.findAll('button').find(item => item.text() === label)
  if (!target) throw new Error(`Missing button: ${label}`)
  return target
}
async function click(label: string) { await button(label).trigger('click'); await flushPromises() }
async function draw(index: number, points = savedPattern, complete = true) {
  const pad = page!.findAll('.gesture-pad')[index]!
  for (const point of points) await pad.get(`[data-point="${point}"]`).trigger('keydown', { key: ' ' })
  if (complete) await pad.findAll('button').find(item => item.text() === 'Complete pattern')!.trigger('click')
  await flushPromises()
}

beforeEach(() => {
  vi.clearAllMocks(); setLanguage('en')
  hasGestureUnlock.value = false; gestureConfigError.value = false; appVerificationChallenge.value = null
  vi.mocked(saveUnlockGesture).mockResolvedValue(undefined)
  vi.mocked(removeUnlockGesture).mockResolvedValue(undefined)
})
afterEach(() => { page?.unmount(); page = undefined; appVerificationChallenge.value = null; vi.restoreAllMocks() })

describe('pattern unlock settings', () => {
  it('requires the same pattern twice before invoking the verified save API', async () => {
    const wrapper = mountSettings()
    expect(refreshGestureUnlock).toHaveBeenCalledOnce()
    await click('Add pattern')
    expect(button('Verify and save pattern').attributes('disabled')).toBeDefined()
    await draw(0)
    expect(wrapper.text()).toContain('Step 2')
    expect(button('Verify and save pattern').attributes('disabled')).toBeDefined()
    await draw(1, [1, 4, 7, 8, 9, 6])
    expect(wrapper.text()).toContain('Patterns do not match')
    expect(button('Verify and save pattern').attributes('disabled')).toBeDefined()
    expect(saveUnlockGesture).not.toHaveBeenCalled()
    const confirmationPad = wrapper.findAll('.gesture-pad')[1]!
    await confirmationPad.findAll('button').find(item => item.text() === 'Clear pattern')!.trigger('click')
    await draw(1)
    expect(wrapper.text()).toContain('Patterns match. Ready to save.')
    expect(button('Verify and save pattern').attributes('disabled')).toBeUndefined()
    await click('Verify and save pattern')
    expect(saveUnlockGesture).toHaveBeenCalledExactlyOnceWith('123698')
    expect(wrapper.find('.gesture-editor').exists()).toBe(false)
  })

  it('clears both drafts and returns to the first step after cancelling or restarting', async () => {
    const wrapper = mountSettings()
    await click('Add pattern'); await draw(0); await draw(1, [1, 4, 7, 8, 9, 6])
    await click('Cancel setup')
    expect(wrapper.find('.gesture-editor').exists()).toBe(false)
    await click('Add pattern')
    expect(wrapper.text()).toContain('Step 1')
    expect(wrapper.findAll('.gesture-point.selected')).toHaveLength(0)
    expect(button('Verify and save pattern').attributes('disabled')).toBeDefined()
    await draw(0); await click('Start again')
    expect(wrapper.text()).toContain('Step 1')
    expect(wrapper.findAll('.gesture-point.selected')).toHaveLength(0)
    expect(saveUnlockGesture).not.toHaveBeenCalled()
  })

  it('uses a fresh verified API call for every modification and disable attempt, retaining errors for cancelled verification', async () => {
    hasGestureUnlock.value = true
    const wrapper = mountSettings()
    await click('Change pattern'); await draw(0); await draw(1)
    vi.mocked(saveUnlockGesture).mockRejectedValueOnce(new Error('Security verification was cancelled.'))
    await click('Verify and save pattern')
    expect(saveUnlockGesture).toHaveBeenCalledExactlyOnceWith('123698')
    expect(wrapper.text()).toContain('Security verification was cancelled.')
    expect(wrapper.find('.gesture-editor').exists()).toBe(true)
    await click('Verify and save pattern')
    expect(saveUnlockGesture).toHaveBeenCalledTimes(2)
    vi.mocked(removeUnlockGesture).mockRejectedValueOnce(new Error('Security verification was cancelled.'))
    await click('Disable pattern unlock')
    expect(removeUnlockGesture).toHaveBeenCalledOnce()
    expect(wrapper.text()).toContain('Security verification was cancelled.')
    await click('Disable pattern unlock')
    expect(removeUnlockGesture).toHaveBeenCalledTimes(2)
  })

  it.each([false, true])('cancels its pending save when leaving, including phases without a visible challenge (%s)', async visibleChallenge => {
    mountSettings()
    await click('Add pattern'); await draw(0); await draw(1)
    vi.mocked(saveUnlockGesture).mockImplementationOnce(() => new Promise(() => {}))
    await click('Verify and save pattern')
    if (visibleChallenge) appVerificationChallenge.value = { id: 1, purpose: 'gesture-settings', busy: false, error: '', retryAt: 0, systemAvailable: true }
    page!.unmount(); page = undefined
    expect(cancelAppVerification).toHaveBeenCalledOnce()
  })
})
