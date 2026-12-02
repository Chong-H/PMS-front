import { mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AppSplash from '@/components/AppSplash.vue'
import { SPLASH_DURATION_MS } from '@/lib/splashAnimation'
import { activeSplashBackgroundId, splashBackgrounds } from '@/preferences'

let wrapper: VueWrapper | undefined
const originalBackgrounds = splashBackgrounds.value
const originalActiveId = activeSplashBackgroundId.value
let nextFrame: FrameRequestCallback | undefined
const requestFrame = vi.fn((callback: FrameRequestCallback) => { nextFrame = callback; return 1 })
const cancelFrame = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  nextFrame = undefined
  splashBackgrounds.value = [{ id: 'test', name: 'Test background', dataUrl: '/background.png' }]
  activeSplashBackgroundId.value = 'test'
  vi.spyOn(performance, 'now').mockReturnValue(0)
  vi.stubGlobal('requestAnimationFrame', requestFrame)
  vi.stubGlobal('cancelAnimationFrame', cancelFrame)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  splashBackgrounds.value = originalBackgrounds
  activeSplashBackgroundId.value = originalActiveId
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('splash playback', () => {
  it('waits for the background before flying, then completes startup once', async () => {
    wrapper = mount(AppSplash)
    expect(requestFrame).not.toHaveBeenCalled()
    await wrapper.get('img').trigger('load')
    expect(requestFrame).toHaveBeenCalledTimes(1)
    nextFrame!(SPLASH_DURATION_MS)
    expect(wrapper.emitted('complete')).toHaveLength(1)
    vi.advanceTimersByTime(5000)
    expect(wrapper.emitted('complete')).toHaveLength(1)
  })

  it('uses the fallback and still completes when an image cannot load', async () => {
    wrapper = mount(AppSplash)
    await wrapper.get('img').trigger('error')
    expect(wrapper.find('img').exists()).toBe(false)
    nextFrame!(SPLASH_DURATION_MS)
    expect(wrapper.emitted('complete')).toHaveLength(1)
  })

  it('does not leave startup waiting forever for a slow image and cancels on unmount', () => {
    wrapper = mount(AppSplash)
    vi.advanceTimersByTime(1200)
    expect(requestFrame).toHaveBeenCalledTimes(1)
    wrapper.unmount()
    wrapper = undefined
    expect(cancelFrame).toHaveBeenCalledWith(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('plays the default gradient automatically with one clock', async () => {
    splashBackgrounds.value[0].dataUrl = ''
    wrapper = mount(AppSplash)
    expect(wrapper.get('.tear-path').attributes('d')).toBe('')
    nextFrame!(SPLASH_DURATION_MS / 2)
    await wrapper.vm.$nextTick()
    expect(wrapper.get('.tear-path').attributes('d')).toMatch(/^M /)
    expect(wrapper.get('.tear-path').attributes('d')).not.toContain('NaN')
    expect(wrapper.get('[role=progressbar]').attributes('aria-valuenow')).toBe('50')
    nextFrame!(SPLASH_DURATION_MS)
    expect(wrapper.emitted('complete')).toHaveLength(1)
  })

  it('honors reduced motion and completes without a flying shield', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    splashBackgrounds.value[0].dataUrl = ''
    wrapper = mount(AppSplash)
    expect(wrapper.find('.launch-flight').exists()).toBe(false)
    expect(wrapper.get('.tear-path').attributes('d')).toMatch(/^M /)
    nextFrame!(360)
    expect(wrapper.emitted('complete')).toHaveLength(1)
  })
})
