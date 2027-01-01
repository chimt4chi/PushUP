import type { BodyReading } from './pose'

export type Phase = 'searching' | 'up' | 'down'
export type Cue = 'none' | 'get-in-frame' | 'get-in-position' | 'hold' | 'lower' | 'push-up' | 'hips'
export type RepEvent = { type: 'ready' } | { type: 'rep'; count: number } | { type: 'shallow' }

export interface CounterState {
  phase: Phase
  reps: number
  /** 0 with arms straight, 1 at the required depth. Can go a little past 1. */
  depth: number
  cue: Cue
}

const MIN_TOP = 138 // arms must read at least this straight to begin a set
const TOP_MARGIN = 14 // back within this of your own straightest counts as up
const DIP = 12 // bending this far past "up" means a rep was attempted
const MAX_TILT = 50 // steeper than this is standing or sitting
const READY_MS = 400 // hold the top position this long to begin
const LOST_MS = 1200 // tolerate this much bad tracking mid-set
const MIN_REP_MS = 450 // faster than this is tracking noise
const SMOOTH_MS = 70

/**
 * Counts a rep when the arms go straight -> past the target depth -> straight again.
 * All timing uses the timestamps passed in, so it behaves the same at 10 or 60 fps.
 */
export class PushupCounter {
  private elbow: number | null = null
  private lastT = 0
  private lastGood = -Infinity
  private readySince: number | null = null
  private dipStart: number | null = null
  private hipsOff = 0
  /** Straightest arms seen this set. Everyone reads differently, so "up" is relative to it. */
  private top = MIN_TOP
  private state: CounterState = { phase: 'searching', reps: 0, depth: 0, cue: 'get-in-frame' }

  /** @param targetAngle elbow angle that must be reached for a rep to count */
  constructor(private targetAngle = 100) {}

  get current(): CounterState {
    return this.state
  }

  update(body: BodyReading | null, t: number): RepEvent[] {
    const inPosition = !!body && body.torsoTilt <= MAX_TILT && body.handsBelow
    if (!inPosition) {
      this.readySince = null
      if (t - this.lastGood > LOST_MS) {
        this.elbow = null
        this.dipStart = null
        this.state = { ...this.state, phase: 'searching', depth: 0, cue: body ? 'get-in-position' : 'get-in-frame' }
      }
      return []
    }

    this.lastGood = t
    const k = this.elbow === null ? 1 : 1 - Math.exp(-(t - this.lastT) / SMOOTH_MS)
    this.elbow = this.elbow === null ? body.elbow : this.elbow + (body.elbow - this.elbow) * k
    this.lastT = t
    const elbow = this.elbow
    if (this.state.phase !== 'searching') this.top = Math.max(this.top, elbow)
    const up = Math.min(155, Math.max(MIN_TOP - 6, this.top - TOP_MARGIN))

    this.hipsOff = body.hip !== null && body.hip < 145 ? this.hipsOff + 1 : 0
    const depth = Math.max(0, Math.min(1.15, (this.top - elbow) / (this.top - this.targetAngle)))
    const events: RepEvent[] = []
    let { phase, reps } = this.state
    let cue: Cue = 'none'

    if (phase === 'searching') {
      cue = 'hold'
      if (elbow >= MIN_TOP) {
        this.readySince ??= t
        if (t - this.readySince >= READY_MS) {
          phase = 'up'
          cue = 'none'
          this.dipStart = null
          this.top = elbow
          events.push({ type: 'ready' })
        }
      } else this.readySince = null
    } else if (phase === 'up') {
      if (elbow < up - DIP) this.dipStart ??= t
      if (elbow <= this.targetAngle) {
        phase = 'down'
      } else if (elbow >= up && this.dipStart !== null) {
        if (t - this.dipStart >= MIN_REP_MS / 2) events.push({ type: 'shallow' })
        this.dipStart = null
      }
      if (this.dipStart !== null) cue = 'lower'
    } else if (elbow >= up) {
      if (this.dipStart !== null && t - this.dipStart >= MIN_REP_MS) {
        reps++
        events.push({ type: 'rep', count: reps })
      }
      this.dipStart = null
      phase = 'up'
    } else cue = 'push-up'

    if (phase !== 'searching' && this.hipsOff > 8) cue = 'hips'
    this.state = { phase, reps, depth, cue }
    return events
  }
}
