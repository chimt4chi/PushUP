import { describe, expect, it, vi } from 'vitest'
import { PushupCounter, type RepEvent } from './counter'
import { drawPerson, type Style } from './dev/sim'
import { readBody as read, type BodyReading, type Point } from './pose'
import { Preferences } from '@capacitor/preferences'
import { dayKey, lastSevenDays, loadVault, streak } from './store'

const readBody = (lm: Point[], px = lm) => read(lm, px)
const body = (elbow: number, o: Partial<BodyReading> = {}): BodyReading =>
  ({ elbow, torsoTilt: 15, handsBelow: true, line: { hip: 172, knee: 174, kneeLift: 0.25, height: Math.sin((elbow * Math.PI) / 360) ** 2, hipHeight: 0.6 * Math.sin((elbow * Math.PI) / 360) ** 2 }, torso: 100,
    shoulder: { x: 0, y: -elbow / 2 }, hand: { x: 0, y: 0 }, ...o })

/** Plays `reps` push-ups between 165 and `bottom` degrees, after a one second hold at the top. */
function play(c: PushupCounter, { reps = 5, top = 165, bottom = 80, period = 1800, fps = 20, noise = 0, over = {} } = {}) {
  const ev: RepEvent[] = []
  let seed = 7
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2
  for (let t = 0; t <= 1000 + reps * period + 500; t += 1000 / fps) {
    const p = Math.max(0, Math.min(reps, (t - 1000) / period))
    const e = top - ((top - bottom) * (1 - Math.cos(p * 2 * Math.PI))) / 2
    ev.push(...c.update(body(e + rnd() * noise, over), t))
  }
  return ev
}

describe('PushupCounter', () => {
  it.each([8, 15, 30, 60])('counts full reps at %i fps', (fps) => {
    const c = new PushupCounter()
    play(c, { fps })
    expect(c.current.reps).toBe(5)
  })
  it('counts slow, fast and noisy reps', () => {
    for (const o of [{ period: 5000 }, { period: 1000 }, { noise: 10 }]) {
      const c = new PushupCounter()
      play(c, o)
      expect(c.current.reps).toBe(5)
    }
  })
  it('does not count shallow reps, and says so', () => {
    const c = new PushupCounter()
    const ev = play(c, { bottom: 115 })
    expect(c.current.reps).toBe(0)
    expect(ev.filter((e) => e.type === 'fault' && e.why === 'shallow')).toHaveLength(5)
  })
  it('works when straight arms read well below 180', () => {
    const c = new PushupCounter()
    play(c, { top: 147, bottom: 83, noise: 6 })
    expect(c.current.reps).toBe(5)
    const shallow = new PushupCounter()
    play(shallow, { top: 147, bottom: 112 })
    expect(shallow.current.reps).toBe(0)
  })
  it('respects the depth setting', () => {
    const easy = new PushupCounter(110)
    const strict = new PushupCounter(90)
    play(easy, { bottom: 98 })
    play(strict, { bottom: 98 })
    expect([easy.current.reps, strict.current.reps]).toEqual([5, 0])
  })
  it('ignores arm bends while standing or with hands raised', () => {
    for (const over of [{ torsoTilt: 85 }, { handsBelow: false }]) {
      const c = new PushupCounter()
      play(c, { over })
      expect(c.current.reps).toBe(0)
    }
  })
  it('does not count holding still', () => {
    const c = new PushupCounter()
    play(c, { bottom: 165, noise: 10 })
    expect(c.current.reps).toBe(0)
  })
  it('survives a short tracking dropout mid-rep', () => {
    const c = new PushupCounter()
    let t = 0
    const feed = (e: number | null, ms: number) => {
      for (const end = t + ms; t < end; t += 50) c.update(e === null ? null : body(e), t)
    }
    feed(165, 800); feed(80, 400); feed(null, 600); feed(80, 300); feed(165, 400)
    expect(c.current.reps).toBe(1)
  })
  it('keeps the count but drops a half-finished rep after leaving the frame', () => {
    const c = new PushupCounter()
    play(c, { reps: 2 })
    let t = 20000
    const feed = (e: number | null, ms: number) => {
      for (const end = t + ms; t < end; t += 50) c.update(e === null ? null : body(e), t)
    }
    feed(165, 600); feed(80, 600); feed(null, 3000)
    expect(c.current.phase).toBe('searching')
    feed(165, 800)
    expect(c.current.reps).toBe(2)
  })
})

/** The drawn figure, as the pose model would see it, with some jitter. */
describe('form', () => {
  const canvas = new Proxy({}, { get: () => () => ({ addColorStop() {} }), set: () => true }) as CanvasRenderingContext2D
  const draw = (elbow: number, style: Style, { noise = 0, seen = 0.95, width = 10, lean = 0 } = {}, rnd = () => 0) => {
    const j = drawPerson(canvas, elbow, style)
    const lm: Point[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0 }))
    const joints = [j.shoulder, j.elbow, j.wrist, j.hip, j.knee, j.ankle]
    joints.forEach(([x, y], i) => {
      for (const side of [0, 1]) {
        const at = { x: x + side * width + rnd() * noise, y: y + rnd() * noise }
        lm[[11, 13, 15, 23, 25, 27][i] + side] = {
          x: at.x * Math.cos(lean) - at.y * Math.sin(lean), y: at.x * Math.sin(lean) + at.y * Math.cos(lean), z: 0, visibility: i > 3 ? seen : 0.95 }
      }
    })
    return read(lm.map((p) => ({ ...p, x: p.x / 300, y: p.y / 300 })), lm)
  }
  const set = (style: Style | ((rep: number) => Style), o: Parameters<typeof draw>[2] & { bottom?: number; low?: number } = {}) => {
    const c = new PushupCounter()
    const ev: RepEvent[] = []
    let seed = 11
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2
    for (let t = 0; t < 1000 + 5 * 1800 + 500; t += 50) {
      const p = Math.max(0, Math.min(5, (t - 1000) / 1800))
      const e = 168 - ((168 - (o.bottom ?? 55)) * (1 - Math.cos(p * 2 * Math.PI))) / 2
      const now = typeof style === 'string' ? style : t < 1000 ? 'good' : style(Math.min(4, Math.floor(p)))
      ev.push(...c.update(draw(e, now, o, rnd), t))
    }
    return { reps: c.current.reps, cue: c.current.cue, faults: ev.flatMap((e) => (e.type === 'fault' ? [e.why] : [])) }
  }

  it.each([{}, { noise: 6 }, { lean: 0.15 }, { lean: -0.15 }])('counts proper push-ups %o', (o) => {
    expect(set('good', o)).toMatchObject({ reps: 5, faults: [] })
  })
  it('does not count half push-ups', () => {
    expect(set('good', { bottom: 118 })).toMatchObject({ reps: 0, faults: Array(5).fill('shallow') })
  })
  it.each([['knees', 'knees'], ['feetup', 'knees'], ['sag', 'hips']] as const)('does not start with bad form: %s', (style, cue) => {
    expect(set(style, { noise: 4 })).toMatchObject({ reps: 0, cue })
  })
  it.each([['knees', 'knees'], ['feetup', 'knees'], ['sag', 'hips'], ['still', 'still']] as const)('does not count %s after a proper start', (style, why) => {
    for (const noise of [0, 4]) {
      const { reps, faults } = set(() => style, { noise })
      expect(reps).toBe(0)
      expect(faults).toContain(why)
      if (style !== 'sag') expect(faults).toEqual(Array(5).fill(why)) // sagging a lot may not look like a push-up at all
    }
  })
  it('counts only the proper ones in a mixed set', () => {
    expect(set((rep) => (rep === 1 || rep === 3 ? 'knees' : 'good'))).toMatchObject({ reps: 3, faults: ['knees', 'knees'] })
  })
  it('asks to see the legs, and from the side', () => {
    expect(set('good', { seen: 0.2 })).toMatchObject({ reps: 0, cue: 'show-body' })
    expect(set('good', { width: 200 })).toMatchObject({ reps: 0, cue: 'show-body' })
  })

  const feed = (c: PushupCounter, steps: [elbow: number, ms: number][]) => {
    const ev: (RepEvent & { t: number })[] = []
    let t = 0
    let e = steps[0][0]
    for (const [to, ms] of steps) {
      const from = e
      for (let s = 33; s <= ms; s += 33) ev.push(...c.update(body((e = from + ((to - from) * s) / ms)), (t += 33)).map((x) => ({ ...x, t })))
      e = to
    }
    return ev
  }
  it('needs straight arms between reps', () => {
    const c = new PushupCounter()
    const ev = feed(c, [[165, 1000], [80, 600], [135, 400], [80, 400], [165, 600], [165, 300]])
    expect(c.current.reps).toBe(1)
    expect(ev.filter((e) => e.type === 'fault')).toMatchObject([{ why: 'lockout' }])
  })
  it('counts the moment the arms are straight', () => {
    const ev = feed(new PushupCounter(), [[165, 990], [80, 660], [165, 660], [165, 600]])
    const rep = ev.find((e) => e.type === 'rep')!
    expect(rep.t).toBeLessThanOrEqual(990 + 660 + 660 + 34)
  })
  it('a pause in the camera picture is not holding still', () => {
    const c = new PushupCounter()
    expect(c.update(body(165), 0)).toEqual([])
    expect(c.update(body(160), 1000)).toEqual([])
    expect(c.current.phase).toBe('searching')
  })
  it('one wrong reading does not stop later reps from counting', () => {
    const c = new PushupCounter()
    const cycle: [number, number][] = [[80, 600], [150, 600], [150, 200]]
    feed(c, [[150, 1000], [180, 34], [180, 66], [150, 34], [150, 300], ...cycle, ...cycle, ...cycle])
    expect(c.current.reps).toBe(3)
  })
})

describe('readBody', () => {
  const pose = (pts: Record<number, [number, number, number]>, vis = 0.95) => {
    const lm: Point[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0 }))
    for (const [i, [x, y, z]] of Object.entries(pts)) lm[+i] = { x, y, z, visibility: vis }
    return lm
  }
  it('reads a plank from the side', () => {
    const b = readBody(pose({ 11: [0, 0, 0], 13: [0, 0.3, 0], 15: [0, 0.55, 0], 23: [0.5, 0.15, 0], 25: [0.9, 0.27, 0], 27: [1.3, 0.39, 0], 12: [0, 0, 0.3], 16: [0, 0.55, 0.3], 24: [0.5, 0.15, 0.3] }))!
    expect(b.elbow).toBeCloseTo(180)
    expect(b.torsoTilt).toBeLessThan(20)
    expect(b.handsBelow).toBe(true)
    expect(b.line!.hip).toBeGreaterThan(170)
    expect(b.line!.knee).toBeGreaterThan(170)
    expect(b.line!.kneeLift).toBeGreaterThan(0.15)
  })
  it('reads standing as upright', () => {
    expect(readBody(pose({ 11: [0, 0, 0], 13: [0, 0.3, 0], 15: [0, 0.5, 0], 23: [0, 0.5, 0] }))!.torsoTilt).toBeCloseTo(90)
  })
  it('sees tucked elbows that look straight in the flat image', () => {
    const world = pose({ 11: [0, 0, 0], 13: [0, 0, 0.3], 15: [0, 0.3, 0.3], 23: [0.5, 0, 0] })
    expect(readBody(world)!.elbow).toBeCloseTo(90)
  })
  it('returns null when the arms are hidden', () => {
    expect(readBody(pose({ 11: [0, 0, 0], 13: [0, 0.3, 0], 15: [0, 0.5, 0], 23: [0.5, 0, 0] }, 0.2))).toBeNull()
  })
})

describe('history', () => {
  const now = new Date(2026, 2, 10, 9).getTime()
  const s = (daysBack: number, reps = 10) => {
    const d = new Date(2026, 2, 10 - daysBack, 23, 30)
    return { id: String(daysBack), at: d.getTime(), reps, seconds: 60 }
  }
  it('keeps a streak alive until today is over', () => {
    expect(streak([s(1), s(2), s(4)], now)).toBe(2)
    expect(streak([s(0), s(1), s(2)], now)).toBe(3)
    expect(streak([s(2)], now)).toBe(0)
  })
  it('groups by local day, oldest first', () => {
    const w = lastSevenDays([s(0, 5), { ...s(0, 7), id: 'b' }, s(6, 3)], now)
    expect(w.map((d) => d.reps)).toEqual([3, 0, 0, 0, 0, 0, 12])
    expect(dayKey(w[6].date)).toBe('2026-03-10')
  })
})

describe('sets from before accounts', () => {
  it('go to the first account that signs in, once', async () => {
    const mem = new Map<string, string>()
    vi.stubGlobal('window', { localStorage: {
      getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => mem.set(k, v), removeItem: (k: string) => mem.delete(k),
    } })
    const old = [{ id: 'a', at: 1, reps: 12, seconds: 20 }]
    await Preferences.set({ key: 'sessions', value: JSON.stringify(old) })
    expect(await loadVault('first')).toEqual({ sessions: old, unsent: ['a'], deleted: [] })
    expect((await loadVault('second')).sessions).toEqual([])
    expect((await loadVault('first')).sessions).toEqual(old)
    vi.unstubAllGlobals()
  })
})
