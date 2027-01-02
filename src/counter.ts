import type { BodyLine, BodyReading, Spot } from './pose'

export type Phase = 'searching' | 'up' | 'down'
export type Cue = 'none' | 'get-in-frame' | 'get-in-position' | 'show-body' | 'hold' | 'lower' | 'push-up' | 'hips' | 'knees'
/** Why a push-up was not counted. */
export type Fault =
  | 'shallow' // did not go low enough
  | 'lockout' // went down again before the arms were straight
  | 'knees' // knees on the floor or bent
  | 'hips' // hips sagging, or up in the air
  | 'still' // the arms bent, but the body did not move over the hands
  | 'unseen' // the legs could not be seen, so it can't be judged
export type RepEvent = { type: 'ready' } | { type: 'rep'; count: number } | { type: 'fault'; why: Fault }

export interface CounterState {
  phase: Phase
  reps: number
  /** 0 with arms straight, 1 at the required depth. Can go a little past 1. */
  depth: number
  cue: Cue
}

const MIN_TOP = 134 // arms must read at least this straight to begin a set
const TOP_MARGIN = 17 // back within this of your own straightest counts as up
const DIP = 12 // bending this far past "up" means a rep was attempted
const MAX_TILT = 45 // steeper than this is standing, sitting, or hands on something high
const READY_MS = 400 // hold the top position this long to begin
const MAX_GAP = 250
const LOST_MS = 1200 // tolerate this much bad tracking mid-set
const MIN_REP_MS = 450 // faster than this is tracking noise
const SMOOTH_MS = 45
const SETTLE_MS = 700
const FORM_MS = 150 // the straightness of the body is averaged over about this long
// Bending the arms is not enough: the shoulders must come down to this part of their height with
// straight arms. Right-angled elbows give about 0.6, a chest just above the floor about 0.4.
const LOW = 0.6
const LOW_STRICT = 0.5
// Elbows that point at the camera read straighter than they are, so the angle has some room.
const NEARLY = 8
const MIN_HIP_DROP = 0.3 // the hips come down with the shoulders, in a straight body about 0.6 times as far

// Form. Judged over a whole rep, because single readings can be wrong.
const STRAIGHT_HIP = 145 // hips bent more than this are sagging or in the air
const STRAIGHT_KNEE = 140
// In a straight body the knees are about 0.3 times as high as the shoulders. On the knees, about 0.
const MIN_KNEE_LIFT = 0.13
const TELLING = 0.6 // but near the floor everything is low, so only compare them above this height
const MAX_KNEES = 0.35 // part of the rep that may look like kneeling
const MAX_BAD = 0.5 // the same for knees that are too low
const MAX_HIPS = 0.35 // and for the hips, which look straighter near the floor
const MIN_SEEN = 0.3 // part of the rep in which the legs must be visible
const MIN_TRAVEL = 0.12 // how far the shoulders must move, in torso lengths
const MAX_SLIDE = 0.9 // how far the hands may move, compared to the shoulders

const median = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1]
const gap = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y)

interface Heights { shoulder: number; hip: number }

/** What was seen during the current rep, in milliseconds. */
interface Attempt {
  start: number
  total: number
  seen: number
  /** When the height of the knees could be judged. */
  telling: number
  low: number
  knees: number
  hips: number
  /** Where the shoulders and hands started. */
  shoulder: Spot
  hand: Spot
  /** The deepest moment, and how far shoulders and hands had moved by then, in torso lengths. */
  lowest: number
  highest: number
  bottom: number // lowest shoulder height
  drop: number // how far the shoulders and hips had come down there, in torso lengths
  hipDrop: number
  travel: number
  slide: number
}

/**
 * Counts a rep when the arms go straight -> past the target depth -> straight again, with the
 * body in a straight line on hands and feet, and the shoulders moving over hands that stay put.
 * All timing uses the timestamps passed in, so it behaves the same at 10 or 60 fps.
 */
export class PushupCounter {
  private elbow: number | null = null
  private recent: number[] = []
  private shoulder: Spot = { x: 0, y: 0 }
  private hand: Spot = { x: 0, y: 0 }
  private lastT = 0
  private lastGood = -Infinity
  private readySince: number | null = null
  private attempt: Attempt | null = null
  /** Where shoulders and hands were when the arms were last straight. */
  private from = { shoulder: this.shoulder, hand: this.hand }
  /** Straightest point since the bottom of this rep, to notice going down again too early. */
  private risen = 0
  private kneesOff = 0
  private hipsOff = 0
  private form: BodyLine | null = null
  /** Shoulder height with straight arms. */
  private tall: Heights = { shoulder: 0, hip: 0 }
  /** The heights now. Follows faster than the rest of the form, to catch the lowest point. */
  private height: Heights | null = null
  private readonly low: number
  private held = 0 // the same, while waiting to begin
  private unseenSince: number | null = null
  /** How straight the arms get for this person. Everyone reads differently, so "up" is relative to it. */
  private top = MIN_TOP
  private base = MIN_TOP // the same, when the set began
  private state: CounterState = { phase: 'searching', reps: 0, depth: 0, cue: 'get-in-frame' }

  /** @param targetAngle elbow angle that must be reached for a rep to count */
  constructor(private targetAngle = 100) {
    this.low = targetAngle <= 90 ? LOW_STRICT : LOW
  }

  /** What was measured, for finding out why a real push-up is not counted. Shown in test builds only. */
  readonly log: string[] = []
  private waited: Partial<Record<Cue, number>> = {}
  private frames = 0
  private firstT = 0
  get report(): string {
    const pct = Object.entries(this.waited).map(([cue, ms]) => `${cue} ${(ms / 1000).toFixed(1)}s`).join(', ')
    const fps = (this.frames * 1000) / Math.max(1, this.seenT - this.firstT)
    return [`${fps.toFixed(0)} fps, straight ${this.base.toFixed(0)}, goal ${this.targetAngle}`, `waited: ${pct || 'no'}`, ...this.log].join('\n')
  }
  private seenT = 0

  private note(a: Attempt, result: string, t: number) {
    const part = (n: number, of: number) => Math.round((100 * n) / (of || 1))
    this.log.push(`${result}: arm ${a.lowest.toFixed(0)}-${a.highest.toFixed(0)}, height ${part(a.bottom, this.tall.shoulder)}%, seen ${part(a.seen, a.total)}, knee ${part(a.knees, a.seen)}/${part(a.low, a.telling)}, hip ${part(a.hips, a.seen)}, drop ${a.drop.toFixed(2)}/${a.hipDrop.toFixed(2)}, move ${a.travel.toFixed(2)}/${a.slide.toFixed(2)}, ${((t - a.start) / 1000).toFixed(1)}s`)
  }

  get current(): CounterState {
    return this.state
  }

  update(body: BodyReading | null, t: number): RepEvent[] {
    const events = this.step(body, t)
    if (!this.frames++) this.firstT = this.seenT = t
    if (this.state.phase === 'searching') this.waited[this.state.cue] = (this.waited[this.state.cue] ?? 0) + t - this.seenT
    this.seenT = t
    return events
  }

  private step(body: BodyReading | null, t: number): RepEvent[] {
    const inPosition = !!body && body.torsoTilt <= MAX_TILT && body.handsBelow
    if (!inPosition) {
      this.readySince = null
      if (t - this.lastGood > LOST_MS) {
        this.elbow = null
        this.recent = []
        this.attempt = null
        this.state = { ...this.state, phase: 'searching', depth: 0, cue: body ? 'get-in-position' : 'get-in-frame' }
      }
      return []
    }

    const elbow = this.smooth(body, t)
    const dt = Math.min(LOST_MS, t - this.lastGood)
    this.lastGood = t

    const line = this.smoothForm(body.line, dt)
    this.height = this.smoothHeight(body.line, dt)
    const { height, tall } = this
    const telling = !!line && line.height > TELLING
    const low = telling && line.kneeLift < line.height * MIN_KNEE_LIFT
    // Sagging hips bend the knees a little too, so go by whichever is bent more.
    const bent = !!line && line.knee < STRAIGHT_KNEE && line.knee <= line.hip
    const knees = low || bent
    const hips = !!line && !knees && (line.hip < STRAIGHT_HIP || line.knee < STRAIGHT_KNEE)
    this.kneesOff = knees ? this.kneesOff + 1 : 0
    this.hipsOff = hips ? this.hipsOff + 1 : 0
    if (line) this.unseenSince = null
    else this.unseenSince ??= t

    const up = Math.min(150, Math.max(MIN_TOP - 6, this.top - TOP_MARGIN))
    // The gauge shows whichever is furthest behind, the arms or the body.
    const bend = (this.top - elbow) / (this.top - this.targetAngle - NEARLY)
    const sink = height && tall.shoulder ? (1 - height.shoulder / tall.shoulder) / (1 - this.low) : bend
    const depth = Math.max(0, Math.min(1.15, bend, sink))
    const events: RepEvent[] = []
    let { phase, reps } = this.state
    let cue: Cue = 'none'

    if (phase === 'searching') {
      cue = !line ? 'show-body' : knees ? 'knees' : hips ? 'hips' : 'hold'
      if (cue === 'hold' && elbow >= MIN_TOP) {
        this.held = Math.max(this.held, line!.height)
        // The first readings can be a second apart while the model warms up. That is not holding still.
        if (this.readySince === null || dt > MAX_GAP) this.readySince = t
        if (t - this.readySince >= READY_MS) {
          phase = 'up'
          cue = 'none'
          this.attempt = null
          this.from = { shoulder: this.shoulder, hand: this.hand }
          this.top = this.base = elbow
          this.tall = { shoulder: this.held, hip: height!.hip }
          events.push({ type: 'ready' })
        }
      } else {
        this.readySince = null
        this.held = 0
      }
      this.state = { phase, reps, depth, cue }
      return events
    }

    // Follow the person's own straightest arms: up at once, then slowly back to where they
    // began, so that wrong readings don't make every later rep harder.
    this.top = Math.max(elbow, this.base + (this.top - this.base) * Math.exp(-dt / SETTLE_MS))
    if (elbow >= up) {
      this.from = { shoulder: this.shoulder, hand: this.hand }
      if (height) {
        const k = Math.min(1, dt / SETTLE_MS)
        this.tall = { shoulder: tall.shoulder + (height.shoulder - tall.shoulder) * k, hip: tall.hip + (height.hip - tall.hip) * k }
      }
    }
    const deep = !!height && elbow <= this.targetAngle + NEARLY && height.shoulder <= this.tall.shoulder * this.low
    if (elbow < up - DIP && !this.attempt) {
      this.attempt = { ...this.from, start: t, total: 0, seen: 0, telling: 0, low: 0, knees: 0, hips: 0, lowest: 180, highest: 0, bottom: 9, drop: 0, hipDrop: 0, travel: 0, slide: 0 }
    }
    const a = this.attempt
    if (a) {
      a.total += dt
      a.highest = Math.max(a.highest, elbow)
      if (height && height.shoulder < a.bottom) {
        a.bottom = height.shoulder
        a.drop = this.tall.shoulder - height.shoulder
        a.hipDrop = this.tall.hip - height.hip
      }
      if (line) a.seen += dt
      if (telling) a.telling += dt
      if (low) a.low += dt
      if (bent) a.knees += dt
      if (hips) a.hips += dt
      if (elbow <= a.lowest) {
        a.lowest = elbow
        a.travel = gap(this.shoulder, a.shoulder) / body.torso
        a.slide = gap(this.hand, a.hand) / body.torso
      }
    }

    if (phase === 'up') {
      if (deep) {
        phase = 'down'
        this.risen = elbow
      } else if (elbow >= up && a) {
        if (t - a.start >= MIN_REP_MS / 2) {
          this.note(a, 'shallow', t)
          events.push({ type: 'fault', why: 'shallow' })
        }
        this.attempt = null
      }
      if (this.attempt) cue = 'lower'
    } else if (elbow >= up) {
      if (a && t - a.start >= MIN_REP_MS) {
        const why = judge(a)
        this.note(a, why ?? 'ok', t)
        if (why) events.push({ type: 'fault', why })
        else events.push({ type: 'rep', count: ++reps })
      }
      this.attempt = null
      phase = 'up'
    } else {
      cue = 'push-up'
      this.risen = Math.max(this.risen, elbow)
      // Halfway up and down again: say so, and go on waiting for straight arms.
      if (this.risen > this.targetAngle + NEARLY + DIP && deep) {
        if (a) this.note(a, 'lockout', t)
        events.push({ type: 'fault', why: 'lockout' })
        this.risen = elbow
      }
    }

    if (this.unseenSince !== null && t - this.unseenSince > 600) cue = 'show-body'
    else if (this.kneesOff > 8) cue = 'knees'
    else if (this.hipsOff > 8) cue = 'hips'
    this.state = { phase, reps, depth, cue }
    return events
  }

  private smoothHeight(now: BodyLine | null, dt: number): Heights | null {
    const old = this.height
    if (!now) return dt > MAX_GAP ? null : old
    if (!old || dt > MAX_GAP) return { shoulder: now.height, hip: now.hipHeight }
    const k = 1 - Math.exp(-dt / SMOOTH_MS)
    return { shoulder: old.shoulder + (now.height - old.shoulder) * k, hip: old.hip + (now.hipHeight - old.hip) * k }
  }

  private smoothForm(now: BodyLine | null, dt: number): BodyLine | null {
    const old = this.form
    if (!now || !old || dt > MAX_GAP) return (this.form = now)
    const k = 1 - Math.exp(-dt / FORM_MS)
    const mix = (key: keyof BodyLine) => old[key] + (now[key] - old[key]) * k
    return (this.form = { hip: mix('hip'), knee: mix('knee'), kneeLift: mix('kneeLift'), height: mix('height'), hipHeight: mix('hipHeight') })
  }

  /** The middle of the last three readings drops single wrong ones. Then a short average evens out the rest. */
  private smooth(body: BodyReading, t: number): number {
    this.recent = [...this.recent.slice(-2), body.elbow]
    const first = this.elbow === null
    const k = first ? 1 : 1 - Math.exp(-(t - this.lastT) / SMOOTH_MS)
    const mix = (a: Spot, b: Spot) => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k })
    // Not on slow phones, where three readings take so long that the lowest point would be lost.
    const now = t - this.lastT < 50 ? median(this.recent) : body.elbow
    this.elbow = first ? body.elbow : this.elbow! + (now - this.elbow!) * k
    this.shoulder = mix(this.shoulder, body.shoulder)
    this.hand = mix(this.hand, body.hand)
    this.lastT = t
    return this.elbow
  }
}

/** What was wrong with a rep that went low enough and back up. Null if it was a proper push-up. */
function judge(a: Attempt): Fault | null {
  if (a.seen < a.total * MIN_SEEN) return 'unseen'
  if (a.knees > a.seen * MAX_KNEES || a.low > a.telling * MAX_BAD) return 'knees'
  if (a.hips > a.seen * MAX_HIPS) return 'hips'
  if (a.travel < MIN_TRAVEL || a.slide > a.travel * MAX_SLIDE || a.hipDrop < a.drop * MIN_HIP_DROP) return 'still'
  return null
}
