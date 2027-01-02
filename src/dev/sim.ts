// Draws a person doing push-ups. Used as a stand-in camera in development, and on the website's front page.
type P = [number, number]
type Shade = [string, string]

/** knees: on the knees, shins on the floor. feetup: on the knees, feet in the air. sag: hips low. still: only the arms move. */
export type Style = 'good' | 'knees' | 'feetup' | 'sag' | 'still'

/** Draws on a 640 x 480 canvas, with the arms at this elbow angle. Returns the joints. */
export function drawPerson(g: CanvasRenderingContext2D, elbow: number, style: Style = 'good') {
  const skin: Shade = ['#e3b08c', '#a86f4c']
  const far: Shade = ['#a86f4c', '#7c4f35']
  const shirt: Shade = ['#b5383a', '#7c1f24']
  const pants: Shade = ['#3a3f4d', '#1b1e28']

  const limb = (a: P, b: P, r1: number, r2: number, [light, dark]: Shade) => {
    const t = Math.atan2(b[1] - a[1], b[0] - a[0])
    const [s, k] = [Math.sin(t), Math.cos(t)]
    const fill = g.createLinearGradient(a[0] + s * r1, a[1] - k * r1, a[0] - s * r1, a[1] + k * r1)
    fill.addColorStop(0, light)
    fill.addColorStop(1, dark)
    g.fillStyle = fill
    g.beginPath()
    g.arc(a[0], a[1], r1, t + Math.PI / 2, t - Math.PI / 2)
    g.arc(b[0], b[1], r2, t - Math.PI / 2, t + Math.PI / 2)
    g.fill()
  }
  const blob = (x: number, y: number, rx: number, ry: number, color: string) => {
    g.fillStyle = color
    g.beginPath()
    g.ellipse(x, y, rx, ry, 0, 0, 7)
    g.fill()
  }

  g.fillStyle = '#cfd3d6'
  g.fillRect(0, 0, 640, 480)
  g.fillStyle = '#8c7a66'
  g.fillRect(0, 375, 640, 105)

  const [upper, fore] = [72, 68]
  let wrist: P = [205, 385]
  const d = Math.sqrt(upper ** 2 + fore ** 2 - 2 * upper * fore * Math.cos((elbow * Math.PI) / 180))
  if (style === 'still') wrist = [205, 246 + d]
  const sh: P = [wrist[0] + 6, wrist[1] - d]
  const a = Math.acos((upper ** 2 + d ** 2 - fore ** 2) / (2 * upper * d))
  const el: P = [sh[0] + Math.sin(a) * upper, sh[1] + Math.cos(a) * upper]
  const kneeling = style === 'knees' || style === 'feetup'
  const ankle: P = style === 'feetup' ? [500, 300] : [545, 372]
  const end: P = kneeling ? [440, 374] : ankle // where the straight part of the body ends
  const along = (f: number): P => [sh[0] + (end[0] - sh[0]) * f, sh[1] + (end[1] - sh[1]) * f]
  const hip = along(kneeling ? 0.6 : 0.43)
  const knee = kneeling ? end : along(0.71)
  if (style === 'sag') hip[1] = 368
  const mid: P = [(sh[0] + el[0]) / 2, (sh[1] + el[1]) / 2]
  const head: P = [sh[0] - 54, sh[1] - 20]

  limb([sh[0] + 8, sh[1]], [el[0] + 8, el[1]], 14, 11, far)
  limb([el[0] + 8, el[1]], [wrist[0] + 10, wrist[1] - 4], 11, 8, far)
  limb(hip, knee, 25, 18, pants)
  limb(knee, ankle, 17, 10, pants)
  limb(ankle, [ankle[0] + 4, ankle[1] + 18], 10, 8, ['#eee', '#999'])
  limb([sh[0] + 4, sh[1] + 4], hip, 32, 25, shirt)
  limb([sh[0] - 6, sh[1] - 6], [sh[0] - 34, sh[1] - 16], 14, 12, skin)
  blob(head[0] + 3, head[1] - 6, 27, 23, '#2b1d14')
  blob(head[0] - 5, head[1] + 5, 22, 19, '#d79f7a')
  blob(head[0] - 8, head[1] + 25, 5, 6, '#c48a66')
  blob(head[0] - 18, head[1] + 8, 2.5, 2.5, '#222')
  limb(sh, mid, 19, 16, shirt)
  limb(mid, el, 14, 12, skin)
  limb(el, wrist, 12, 8, skin)
  limb(wrist, [wrist[0] - 20, wrist[1] + 3], 8, 6, skin)
  return { shoulder: sh, elbow: el, wrist, hip, knee, ankle }
}

// Development only: open /?sim
// Options: &bottom=75 (elbow angle at the lowest point) &period=2400 (ms per rep) &reps=5
//          &style=knees, feetup, sag or still, none of which should count
export function simulatedCamera(): MediaStream {
  const q = new URLSearchParams(location.search)
  const num = (k: string, d: number) => Number(q.get(k) ?? d)
  const bottom = num('bottom', 75)
  const period = num('period', 2400)
  const reps = num('reps', 5)
  const style = (q.get('style') ?? 'good') as Style // after starting in a proper plank

  const c = document.createElement('canvas')
  c.width = 640
  c.height = 480
  const g = c.getContext('2d')!

  const start = performance.now()
  const draw = () => {
    const done = Math.min(reps, Math.max(0, performance.now() - start - 3500) / period)
    const elbow = 170 - ((170 - bottom) * (1 - Math.cos(done * 2 * Math.PI))) / 2
    drawPerson(g, elbow, done > 0 ? style : 'good')
  }
  draw()
  const timer = setInterval(() => {
    draw()
    if (stream.getTracks().every((t) => t.readyState === 'ended')) clearInterval(timer)
  }, 33)
  const stream = c.captureStream(30)
  return stream
}
