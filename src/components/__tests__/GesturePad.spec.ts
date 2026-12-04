import { mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref, vShow, withDirectives } from 'vue'
import GesturePad from '@/components/GesturePad.vue'
import { setLanguage } from '@/preferences'

let page: VueWrapper | undefined
beforeEach(() => { setLanguage('en') })
afterEach(() => { page?.unmount(); page = undefined; document.body.innerHTML = ''; vi.restoreAllMocks() })

function createPad(options: { disabled?: boolean; concealed?: boolean } = {}) {
  const pattern = ref('')
  const disabled = ref(Boolean(options.disabled))
  const complete = vi.fn()
  page = mount(defineComponent({ setup: () => () => h(GesturePad, {
    ...options, disabled: disabled.value, modelValue: pattern.value, 'onUpdate:modelValue': value => { pattern.value = value }, onComplete: complete,
  }) }), { attachTo: document.body })
  const surface = page.get('.gesture-surface')
  vi.spyOn(surface.element, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, width: 300, height: 300, right: 300, bottom: 300, toJSON: () => ({}) })
  return { pattern, disabled, complete, surface }
}

function dispatchWindowPointer(type: string, pointerId: number, clientX = 50, clientY = 50) {
  const event = new Event(type)
  Object.assign(event, { pointerId, clientX, clientY })
  window.dispatchEvent(event)
}

describe('accessible pattern enrollment', () => {
  it('records an actual pointer drag and includes points crossed between pointer events', async () => {
    const { pattern, complete, surface } = createPad()
    await surface.trigger('pointerdown', { pointerId: 1, button: 0, clientX: 50, clientY: 50 })
    await surface.trigger('pointermove', { pointerId: 1, clientX: 250, clientY: 50 })
    await surface.trigger('pointermove', { pointerId: 1, clientX: 250, clientY: 250 })
    await surface.trigger('pointerup', { pointerId: 1, clientX: 150, clientY: 250 })
    expect(pattern.value).toBe('123698')
    expect(complete).toHaveBeenCalledWith('123698')
    expect(complete).toHaveBeenCalledTimes(1)
    expect(page!.findAll('.gesture-point.selected')).toHaveLength(6)
    expect(page!.text()).toContain('6 points selected')
  })

  it('supports keyboard focus, unique point selection, undo, completion and clearing', async () => {
    const { pattern, complete } = createPad({ concealed: true })
    await page!.get('[data-point="1"]').trigger('keydown', { key: 'ArrowRight' })
    expect(document.activeElement?.getAttribute('data-point')).toBe('2')
    for (const point of [1, 2, 3, 6, 9, 8]) await page!.get(`[data-point="${point}"]`).trigger('keydown', { key: ' ' })
    await page!.get('[data-point="8"]').trigger('keydown', { key: 'Enter' })
    expect(pattern.value).toBe('123698')
    expect(page!.find('svg').exists()).toBe(false)
    await page!.get('[data-point="8"]').trigger('keydown', { key: 'Backspace' })
    expect(pattern.value).toBe('12369')
    expect(complete).not.toHaveBeenCalled()
    await page!.get('[data-point="8"]').trigger('keydown', { key: 'Enter' })
    const finish = page!.findAll('button').find(button => button.text() === 'Complete pattern')!
    await finish.trigger('click')
    expect(complete).toHaveBeenCalledWith('123698')
    await page!.get('[data-point="8"]').trigger('keydown', { key: 'Escape' })
    expect(pattern.value).toBe('')
  })

  it('does not submit a short or cancelled drag, and ignores input when disabled', async () => {
    const { pattern, complete, surface } = createPad()
    await surface.trigger('pointerdown', { pointerId: 2, button: 0, clientX: 50, clientY: 50 })
    await surface.trigger('pointerup', { pointerId: 2, clientX: 250, clientY: 50 })
    expect(complete).not.toHaveBeenCalled()
    expect(page!.text()).toContain('at least 6 different points')
    await surface.trigger('pointerdown', { pointerId: 3, button: 0, clientX: 50, clientY: 50 })
    await surface.trigger('pointercancel', { pointerId: 3 })
    expect(pattern.value).toBe('')
    page!.unmount()
    const disabled = createPad({ disabled: true })
    await disabled.surface.trigger('pointerdown', { pointerId: 4, button: 0, clientX: 50, clientY: 50 })
    await page!.get('[data-point="1"]').trigger('keydown', { key: ' ' })
    expect(disabled.pattern.value).toBe('')
    expect(disabled.complete).not.toHaveBeenCalled()
  })

  it('ignores a second pointer, including cancellation and capture loss', async () => {
    const { pattern, complete, surface } = createPad()
    await surface.trigger('pointerdown', { pointerId: 1, button: 0, clientX: 50, clientY: 50 })
    await surface.trigger('pointermove', { pointerId: 1, clientX: 250, clientY: 50 })
    await surface.trigger('pointerdown', { pointerId: 2, button: 0, clientX: 50, clientY: 250 })
    await surface.trigger('pointermove', { pointerId: 2, clientX: 150, clientY: 150 })
    await surface.trigger('pointercancel', { pointerId: 2 })
    await surface.trigger('lostpointercapture', { pointerId: 2 })
    dispatchWindowPointer('pointerup', 2)
    expect(pattern.value).toBe('123')
    await surface.trigger('pointermove', { pointerId: 1, clientX: 250, clientY: 250 })
    await surface.trigger('pointerup', { pointerId: 1, clientX: 150, clientY: 250 })
    expect(complete).toHaveBeenCalledExactlyOnceWith('123698')
  })

  it('cancels capture loss without submitting and accepts a fresh pointer', async () => {
    const { pattern, complete, surface } = createPad()
    const release = vi.fn()
    Object.defineProperties(surface.element, {
      setPointerCapture: { configurable: true, value: vi.fn() },
      releasePointerCapture: { configurable: true, value: release },
    })
    await surface.trigger('pointerdown', { pointerId: 3, button: 0, clientX: 50, clientY: 50 })
    await surface.trigger('pointermove', { pointerId: 3, clientX: 250, clientY: 50 })
    await surface.trigger('pointermove', { pointerId: 3, clientX: 250, clientY: 250 })
    await surface.trigger('pointermove', { pointerId: 3, clientX: 150, clientY: 250 })
    expect(pattern.value).toHaveLength(6)
    await surface.trigger('lostpointercapture', { pointerId: 3 })
    await surface.trigger('pointerup', { pointerId: 3, clientX: 150, clientY: 250 })
    expect(pattern.value).toBe('')
    expect(complete).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledExactlyOnceWith(3)
    await surface.trigger('pointerdown', { pointerId: 4, button: 0, clientX: 250, clientY: 250 })
    expect(pattern.value).toBe('9')
  })

  it('finishes outside the grid when pointer capture is unavailable', async () => {
    const { pattern, complete, surface } = createPad()
    Object.defineProperty(surface.element, 'setPointerCapture', { configurable: true, value: () => { throw new Error('Unsupported') } })
    await surface.trigger('pointerdown', { pointerId: 5, button: 0, clientX: 50, clientY: 50 })
    await surface.trigger('pointermove', { pointerId: 5, clientX: 250, clientY: 50 })
    await surface.trigger('pointermove', { pointerId: 5, clientX: 250, clientY: 250 })
    dispatchWindowPointer('pointerup', 5, -50, 250)
    expect(pattern.value).toBe('1236987')
    expect(complete).toHaveBeenCalledExactlyOnceWith('1236987')
    await surface.trigger('pointermove', { pointerId: 5, clientX: 150, clientY: 150 })
    expect(pattern.value).toBe('1236987')
    await surface.trigger('pointerdown', { pointerId: 6, button: 0, clientX: 150, clientY: 150 })
    expect(pattern.value).toBe('5')
  })

  it.each(['blur', 'pointercancel'] as const)('clears an interrupted stroke on window %s', async type => {
    const { pattern, complete, surface } = createPad()
    const release = vi.fn()
    Object.defineProperty(surface.element, 'releasePointerCapture', { configurable: true, value: release })
    await surface.trigger('pointerdown', { pointerId: 7, button: 0, clientX: 50, clientY: 50 })
    await surface.trigger('pointermove', { pointerId: 7, clientX: 250, clientY: 50 })
    if (type === 'blur') window.dispatchEvent(new Event('blur'))
    else dispatchWindowPointer(type, 7)
    dispatchWindowPointer('pointerup', 7, 150, 250)
    expect(pattern.value).toBe('')
    expect(complete).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledExactlyOnceWith(7)
  })

  it('cancels a stroke disabled midway and does not reuse its pointer after enabling', async () => {
    const { pattern, disabled, complete, surface } = createPad()
    await surface.trigger('pointerdown', { pointerId: 8, button: 0, clientX: 50, clientY: 50 })
    await surface.trigger('pointermove', { pointerId: 8, clientX: 250, clientY: 50 })
    disabled.value = true
    await page!.vm.$nextTick()
    expect(pattern.value).toBe('')
    disabled.value = false
    await page!.vm.$nextTick()
    await surface.trigger('pointerup', { pointerId: 8, clientX: 150, clientY: 250 })
    expect(complete).not.toHaveBeenCalled()
    await surface.trigger('pointerdown', { pointerId: 9, button: 0, clientX: 250, clientY: 250 })
    expect(pattern.value).toBe('9')
  })

  it('releases capture before completion changes the visible enrollment step', async () => {
    const first = ref('')
    const second = ref('')
    const stage = ref(1)
    const complete = vi.fn(() => { stage.value = 2 })
    page = mount(defineComponent({ setup: () => () => h('div', [
      withDirectives(h(GesturePad, { modelValue: first.value, 'onUpdate:modelValue': value => { first.value = value }, onComplete: complete }), [[vShow, stage.value === 1]]),
      withDirectives(h(GesturePad, { modelValue: second.value, 'onUpdate:modelValue': value => { second.value = value } }), [[vShow, stage.value === 2]]),
    ]) }), { attachTo: document.body })
    const surfaces = page.findAll('.gesture-surface')
    for (const surface of surfaces) vi.spyOn(surface.element, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, width: 300, height: 300, right: 300, bottom: 300, toJSON: () => ({}) })
    const release = vi.fn((pointerId: number) => {
      const event = new Event('lostpointercapture')
      Object.assign(event, { pointerId })
      surfaces[0]!.element.dispatchEvent(event)
    })
    Object.defineProperty(surfaces[0]!.element, 'releasePointerCapture', { configurable: true, value: release })
    await surfaces[0]!.trigger('pointerdown', { pointerId: 10, button: 0, clientX: 50, clientY: 50 })
    await surfaces[0]!.trigger('pointermove', { pointerId: 10, clientX: 250, clientY: 50 })
    await surfaces[0]!.trigger('pointermove', { pointerId: 10, clientX: 250, clientY: 250 })
    await surfaces[0]!.trigger('pointerup', { pointerId: 10, clientX: 150, clientY: 250 })
    expect(complete).toHaveBeenCalledExactlyOnceWith('123698')
    expect(first.value).toBe('123698')
    expect(release).toHaveBeenCalledExactlyOnceWith(10)
    window.dispatchEvent(new Event('blur'))
    expect(first.value).toBe('123698')
    expect(second.value).toBe('')
    await surfaces[1]!.trigger('pointerdown', { pointerId: 11, button: 0, clientX: 50, clientY: 50 })
    expect(second.value).toBe('1')
    expect(first.value).toBe('123698')
  })
})
