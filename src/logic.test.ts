import { describe, expect, it, vi } from 'vitest'
import { PushupCounter, type RepEvent } from './counter'
import { readBody as read, type BodyReading, type Point } from './pose'
import { Preferences } from '@capacitor/preferences'
import { dayKey, lastSevenDays, loadVault, streak } from './store'

const readBody = (lm: Point[], px = lm) => read(lm, px)
const body = (elbow: number, o: Partial<BodyReading> = {}): BodyReading =>
  ({ elbow, torsoTilt: 15, handsBelow: true, hip: 172, ...o })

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
    expect(ev.filter((e) => e.type === 'shallow')).toHaveLength(5)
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

describe('readBody', () => {
  const pose = (pts: Record<number, [number, number, number]>, vis = 0.95) => {
    const lm: Point[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0 }))
    for (const [i, [x, y, z]] of Object.entries(pts)) lm[+i] = { x, y, z, visibility: vis }
    return lm
  }
  it('reads a plank from the side', () => {
    const b = readBody(pose({ 11: [0, 0, 0], 13: [0, 0.3, 0], 15: [0, 0.55, 0], 23: [0.5, 0.1, 0], 25: [0.9, 0.18, 0] }))!
    expect(b.elbow).toBeCloseTo(180)
    expect(b.torsoTilt).toBeLessThan(15)
    expect(b.handsBelow).toBe(true)
    expect(b.hip).toBeGreaterThan(170)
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
