// Turns raw pose landmarks into the few numbers the rep counter needs.

export interface Point { x: number; y: number; z: number; visibility?: number }

export interface BodyReading {
  /** Elbow angle in degrees: ~170 with straight arms, ~80 at the bottom. */
  elbow: number
  /** Torso tilt from horizontal in degrees: 0 is flat, 90 is standing. */
  torsoTilt: number
  /** True when the hands are below the shoulders, i.e. holding the body up. */
  handsBelow: boolean
  /** Shoulder-hip-knee angle, or null when the knees are out of view. */
  hip: number | null
}

const MIN_VISIBILITY = 0.5
const L = { shoulder: 11, elbow: 13, wrist: 15, hip: 23, knee: 25 }
const R = { shoulder: 12, elbow: 14, wrist: 16, hip: 24, knee: 26 }

export function angle(a: Point, b: Point, c: Point): number {
  const u = [a.x - b.x, a.y - b.y, a.z - b.z]
  const v = [c.x - b.x, c.y - b.y, c.z - b.z]
  const dot = u[0] * v[0] + u[1] * v[1] + u[2] * v[2]
  const len = Math.hypot(...u) * Math.hypot(...v)
  if (len === 0) return 180
  return (Math.acos(Math.max(-1, Math.min(1, dot / len))) * 180) / Math.PI
}

/**
 * The model's 3D angles are squashed (a true 170 reads ~147, a true 75 reads ~92), while
 * the flat 2D angle is accurate unless the elbow points at the camera. Averaging them
 * lands near the truth from the side; taking the minimum keeps tucked elbows working head-on.
 */
function elbowAngle(world: number, flat: number): number {
  return Math.min(world, (world + flat) / 2)
}

/**
 * @param lm world landmarks (metres, y pointing down)
 * @param px the same landmarks in image pixels
 * @returns null when no arm is clearly visible
 */
export function readBody(lm: Point[], px: Point[]): BodyReading | null {
  const sides = [L, R]
    .map((s) => ({
      s,
      arm: Math.min(...[s.shoulder, s.elbow, s.wrist].map((i) => lm[i]?.visibility ?? 0)),
    }))
    .filter(({ s, arm }) => arm >= MIN_VISIBILITY && (lm[s.hip]?.visibility ?? 0) >= 0.3)
  if (sides.length === 0) return null

  // From the side the far arm is partly hidden, so each arm counts by how clearly it is seen.
  let elbow = 0
  let weight = 0
  for (const { s, arm } of sides) {
    const w = arm ** 4
    const flat = (i: number) => ({ ...px[i], z: 0 })
    elbow += w * elbowAngle(
      angle(lm[s.shoulder], lm[s.elbow], lm[s.wrist]),
      angle(flat(s.shoulder), flat(s.elbow), flat(s.wrist)),
    )
    weight += w
  }

  const { s } = sides.reduce((a, b) => (b.arm > a.arm ? b : a))
  const sh = lm[s.shoulder]
  const hp = lm[s.hip]
  const torso = Math.hypot(sh.x - hp.x, sh.y - hp.y, sh.z - hp.z) || 1
  const knee = lm[s.knee]

  return {
    elbow: elbow / weight,
    torsoTilt: (Math.asin(Math.min(1, Math.abs(sh.y - hp.y) / torso)) * 180) / Math.PI,
    handsBelow: lm[s.wrist].y > sh.y,
    hip: (knee?.visibility ?? 0) >= 0.6 ? angle(sh, hp, knee) : null,
  }
}
