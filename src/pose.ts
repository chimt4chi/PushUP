// Turns raw pose landmarks into the few numbers the rep counter needs.

export interface Point { x: number; y: number; z: number; visibility?: number }

export interface BodyReading {
  /** Elbow angle in degrees: ~170 with straight arms, ~80 at the bottom. */
  elbow: number
  /** Torso tilt from horizontal in degrees: 0 is flat, 90 is standing. */
  torsoTilt: number
  /** True when the hands are below the shoulders, i.e. holding the body up. */
  handsBelow: boolean
  /** The body from shoulders to feet, or null when the legs are hidden or it is not seen from the side. */
  line: BodyLine | null
  /** Where the shoulders and hands are in the picture, and the torso length there, in pixels. */
  shoulder: Spot
  hand: Spot
  torso: number
}

export interface Spot { x: number; y: number }

/** Measured in the flat picture: a straight body looks straight from every side, and a tilted phone doesn't matter. */
export interface BodyLine {
  /** Shoulder-hip-knee angle. About 175 in a good plank. */
  hip: number
  /** Hip-knee-ankle angle. About 175 with straight legs. */
  knee: number
  /** How far the knee is above the line from hand to foot, in torso lengths. About 0 when kneeling. */
  kneeLift: number
  /** The same for the shoulders. About 1 with straight arms, and less than half with the chest near the floor. */
  height: number
  hipHeight: number
}

const MIN_VISIBILITY = 0.5
const MIN_LEG_VISIBILITY = 0.35 // feet are small and far away, so the model is less sure of them
/** Shoulder width over torso length in the picture. Near 0 from the side, above 1 from the front, where bent knees can't be seen. */
const MAX_WIDTH = 0.9
const L = { shoulder: 11, elbow: 13, wrist: 15, hip: 23, knee: 25, ankle: 27 }
const R = { shoulder: 12, elbow: 14, wrist: 16, hip: 24, knee: 26, ankle: 28 }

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

const flat = (p: Point): Point => ({ x: p.x, y: p.y, z: 0 })
const middle = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: 0 })
const distance = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y)

function readLine(lm: Point[], px: Point[]): BodyLine | null {
  const seen = (s: typeof L) => Math.min(...[s.hip, s.knee, s.ankle].map((i) => lm[i]?.visibility ?? 0))
  const s = seen(R) > seen(L) ? R : L
  if (seen(s) < MIN_LEG_VISIBILITY) return null
  const [shoulder, hip, knee, ankle, hand] = [s.shoulder, s.hip, s.knee, s.ankle, s.wrist].map((i) => flat(px[i]))
  const torso = distance(shoulder, hip)
  if (!torso || distance(px[L.shoulder], px[R.shoulder]) / torso > MAX_WIDTH) return null
  // Distance from the line hand-foot. Positive on the side where the shoulder is.
  const floor = distance(hand, ankle) || 1
  const above = (p: Point) => ((ankle.x - hand.x) * (p.y - hand.y) - (ankle.y - hand.y) * (p.x - hand.x)) / floor
  return {
    hip: angle(shoulder, hip, knee),
    knee: angle(hip, knee, ankle),
    kneeLift: (above(knee) * Math.sign(above(shoulder))) / torso,
    height: Math.abs(above(shoulder)) / torso,
    hipHeight: (above(hip) * Math.sign(above(shoulder))) / torso,
  }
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
    elbow += w * elbowAngle(
      angle(lm[s.shoulder], lm[s.elbow], lm[s.wrist]),
      angle(flat(px[s.shoulder]), flat(px[s.elbow]), flat(px[s.wrist])),
    )
    weight += w
  }

  const { s } = sides.reduce((a, b) => (b.arm > a.arm ? b : a))
  const sh = lm[s.shoulder]
  const hp = lm[s.hip]
  const torso = Math.hypot(sh.x - hp.x, sh.y - hp.y, sh.z - hp.z) || 1
  const shoulder = middle(px[L.shoulder], px[R.shoulder])

  return {
    elbow: elbow / weight,
    torsoTilt: (Math.asin(Math.min(1, Math.abs(sh.y - hp.y) / torso)) * 180) / Math.PI,
    handsBelow: lm[s.wrist].y > sh.y,
    line: readLine(lm, px),
    shoulder,
    hand: middle(px[L.wrist], px[R.wrist]),
    torso: distance(shoulder, middle(px[L.hip], px[R.hip])) || 1,
  }
}
