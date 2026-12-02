import { describe, expect, it } from 'vitest'
import { getSplashFrame, type Point } from '@/lib/splashAnimation'

function polygonArea(points: Point[]) {
  return Math.abs(points.reduce((area, point, index) => {
    const next = points[(index + 1) % points.length]
    return area + point.x * next.y - next.x * point.y
  }, 0)) / 2
}

function contains(points: Point[], point: Point) {
  let inside = false
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i]
    const b = points[j]
    if ((a.y > point.y) !== (b.y > point.y) &&
      point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

describe('splash tear geometry', () => {
  it.each([[1280, 800], [390, 844], [844, 390], [320, 1080]])(
    'reveals the image behind the shield, then clears all corners at %i × %i',
    (width, height) => {
      expect(getSplashFrame(0, width, height).tearPath).toBe('')
      const middle = getSplashFrame(0.45, width, height)
      // Regression: the old three collinear vertices had zero area.
      expect(polygonArea(middle.tearPoints)).toBeGreaterThan(width * height * 0.05)
      expect(contains(middle.tearPoints, { x: width * 0.9, y: height * 0.9 })).toBe(true)
      expect(contains(middle.tearPoints, { x: width * 0.05, y: height * 0.05 })).toBe(false)
      const end = getSplashFrame(0.9, width, height)
      for (const point of [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: 0, y: height }, { x: width, y: height }]) {
        expect(contains(end.tearPoints, point)).toBe(true)
      }
    },
  )

  it('keeps the cut at the shield tip throughout the flight', () => {
    for (const progress of [0.2, 0.35, 0.5, 0.65]) {
      const frame = getSplashFrame(progress, 1280, 800)
      expect(Math.hypot(frame.tearPoints[0].x - frame.x, frame.tearPoints[0].y - frame.y))
        .toBeCloseTo(frame.markSize * 0.36)
      expect(frame.tearPoints[0].x).toBeLessThan(frame.x)
      expect(frame.tearPoints[0].y).toBeLessThan(frame.y)
    }
  })
})
