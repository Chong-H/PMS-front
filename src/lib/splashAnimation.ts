export const SPLASH_DURATION_MS = 2200

export interface Point { x: number; y: number }

function smoothstep(value: number) {
  const t = Math.max(0, Math.min(value, 1))
  return t * t * (3 - 2 * t)
}

/** The shield and the opening share one clock and one pixel coordinate system. */
export function getSplashFrame(progress: number, width: number, height: number) {
  const p = Math.max(0, Math.min(progress, 1))
  const diagonal = Math.hypot(width, height)
  const markSize = Math.max(52, Math.min(Math.min(width, height) * 0.16, 104))
  const flight = smoothstep((p - 0.08) / 0.64)
  const position = 1.14 - 1.28 * flight
  const x = width * position
  const y = height * position
  const forward = { x: -width / diagonal, y: -height / diagonal }
  const normal = { x: height / diagonal, y: -width / diagonal }
  const tip = { x: x + forward.x * markSize * 0.36, y: y + forward.y * markSize * 0.36 }

  // The slit trails the shield, then its two torn edges spread apart. The final
  // width clears every corner in both portrait and landscape.
  const opening = smoothstep((p - 0.62) / 0.25)
  const halfWidth = diagonal * (0.3 * flight + 4.2 * opening)
  const length = diagonal * 2.4
  const jaggedness = Math.min(markSize * 0.07, halfWidth * 0.025) * (1 - opening)
  const samples = [0.025, 0.06, 0.11, 0.18, 0.27, 0.39, 0.55, 0.75, 1]

  function edge(side: number) {
    return samples.map((distance, index) => {
      const offset = halfWidth * distance + (index % 2 === 0 ? 1 : -0.6) * jaggedness
      return {
        x: tip.x - forward.x * length * distance + normal.x * offset * side,
        y: tip.y - forward.y * length * distance + normal.y * offset * side,
      }
    })
  }

  const tearPoints: Point[] = [tip, ...edge(1), ...edge(-1).reverse()]
  // Set a non-degenerate SVG path directly instead of relying on CSS d:path.
  const tearPath = flight > 0
    ? `${tearPoints.map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x.toFixed(2)} ${point.y.toFixed(2)}`).join(' ')} Z`
    : ''

  return { x, y, tilt: Math.atan2(height, width) * 180 / Math.PI, markSize, tearPath, tearPoints }
}
