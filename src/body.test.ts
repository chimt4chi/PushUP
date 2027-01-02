import { describe, expect, it } from 'vitest'
import { PushupCounter, type RepEvent } from './counter'
import { readBody, type Point } from './pose'

/**
 * A person with real proportions, in centimetres, filmed from the side. The body turns around the feet, as in a real
 * push-up, and the readings are as rough as the pose model's: noisy, and 3D angles that are squashed.
 */
const ARM = [30, 26], TORSO = 50, THIGH = 42, SHIN = 42
interface Person { fps?: number; period?: number; noise?: number; bottom?: number; top?: number; flare?: number; hips?: number; kneeling?: boolean; ankle?: number; seed?: number; turn?: number }

function play({ fps = 15, period = 1800, noise = 1.5, bottom = 26, top = 58, flare = 0.5, hips = 0, kneeling = false, ankle = 11, seed = 3, turn = 0.3 }: Person, target = 100) {
  const c = new PushupCounter(target)
  const ev: RepEvent[] = []
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2
  const length = TORSO + THIGH + (kneeling ? 0 : SHIN)
  const pivot = kneeling ? 6 : ankle
  const px = Math.sqrt(length ** 2 - (top - pivot) ** 2)
  for (let t = 0; t < 1500 + 5 * period + 600; t += 1000 / fps) {
    const p = Math.max(0, Math.min(5, (t - 1500) / period))
    const y = top - ((top - bottom) * (1 - Math.cos(p * 2 * Math.PI))) / 2
    const cheat = kneeling && t > 1400
    const long = cheat || !kneeling ? length : length + SHIN
    const foot = cheat || !kneeling ? pivot : ankle
    const reach = Math.sqrt(long ** 2 - (y - foot) ** 2)
    const fx = cheat || !kneeling ? px : Math.sqrt(long ** 2 - (top - foot) ** 2)
    const at = (d: number): [number, number, number] => [fx - reach + (reach * d) / long, y + ((foot - y) * d) / long, 0]
    const sh = at(0), hip = at(TORSO), knee = at(TORSO + THIGH)
    hip[1] -= hips
    const ank: [number, number, number] = cheat ? [knee[0] + SHIN, 8, 0] : [fx, foot, 0]
    // The elbow goes partly back and partly out to the side, towards the camera
    const wrist: [number, number, number] = [0, 3, 0]
    const d = Math.min(ARM[0] + ARM[1] - 0.5, Math.hypot(sh[0], sh[1] - 3))
    const a = (ARM[0] ** 2 - ARM[1] ** 2 + d * d) / (2 * d)
    const h = Math.sqrt(Math.max(0, ARM[0] ** 2 - a * a))
    const u = [(wrist[0] - sh[0]) / d, (wrist[1] - sh[1]) / d]
    const el: [number, number, number] = [sh[0] + u[0] * a - u[1] * h * Math.sqrt(1 - flare ** 2), sh[1] + u[1] * a + u[0] * h * Math.sqrt(1 - flare ** 2), h * flare]
    const world: Point[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0 }))
    const flat: Point[] = world.map((w) => ({ ...w }))
    ;[sh, el, wrist, hip, knee, ank].forEach(([x, yy, z], i) => {
      for (const side of [0, 1]) {
        const k = [11, 13, 15, 23, 25, 27][i] + side
        const w = side ? 36 : 0
        const q = [x + rnd() * noise * (1 + side), yy + rnd() * noise * (1 + side), z + w]
        const sx = q[0] * Math.cos(turn) - q[2] * Math.sin(turn), sz = q[0] * Math.sin(turn) + q[2] * Math.cos(turn)
        flat[k] = { x: sx * 2, y: -q[1] * 2, z: 0 }
        world[k] = { x: sx / 100, y: -q[1] / 100, z: (sz * 1.0) / 100, visibility: side ? 0.55 : 0.9 }
      }
    })
    // The model squashes 3D elbow angles: a true 170 reads about 147, a true 75 about 92
    const real = Math.acos(Math.max(-1, Math.min(1, (ARM[0] ** 2 + ARM[1] ** 2 - d * d) / (2 * ARM[0] * ARM[1])))) * 180 / Math.PI
    const reads = ((92 + (real - 75) * (55 / 95)) * Math.PI) / 180
    for (const side of [0, 1]) {
      const [s, w] = [world[11 + side], world[15 + side]]
      const out = Math.hypot(s.x - w.x, s.y - w.y, s.z - w.z) / 2 / Math.tan(reads / 2)
      world[13 + side] = { ...world[13 + side], x: (s.x + w.x) / 2 + rnd() * noise / 100, y: (s.y + w.y) / 2 + rnd() * noise / 100, z: (s.z + w.z) / 2 + out }
    }
    ev.push(...c.update(readBody(world, flat), t))
  }
  return { reps: c.current.reps, faults: ev.flatMap((e) => (e.type === 'fault' ? [e.why] : [])), ready: ev.some((e) => e.type === 'ready'), cue: c.current.cue }
}

const seeds = [3, 17, 99, 2024]
const people: [string, Person][] = [
  ['normal', {}], ['chest to the floor', { bottom: 19 }], ['just low enough', { bottom: 32 }], ['elbows wide', { flare: 0.9 }], ['elbows tucked', { flare: 0.1 }],
  ['fast on a slow phone', { period: 1000, fps: 10 }], ['slow', { period: 4500 }], ['30 fps', { fps: 30 }], ['rough readings', { noise: 3 }],
  ['hips a little high', { hips: -6 }], ['hips a little low', { hips: 5 }], ['arms not quite locked', { top: 57.2 }], ['at an angle', { turn: 0.6 }], ['high heels', { ankle: 15 }],
]

describe('a real body', () => {
  it.each(people)('counts: %s', (_, p) => {
    expect(seeds.map((seed) => play({ ...p, seed }))).toEqual(seeds.map(() => expect.objectContaining({ reps: 5, faults: [] })))
  })
  it.each([['half', { bottom: 48 }], ['not quite low enough', { bottom: 41 }], ['knees', { kneeling: true }], ['sagging', { hips: 20 }], ['hips in the air', { hips: -28 }]] as [string, Person][])('does not count: %s', (_, p) => {
    expect(seeds.map((seed) => play({ ...p, seed }).reps)).toEqual([0, 0, 0, 0])
  })
})
