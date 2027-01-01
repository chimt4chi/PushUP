// Draws a person doing push-ups. Used as a stand-in camera in development, and on the website's front page.
type P = [number, number]
type Shade = [string, string]

/** Draws on a 640 x 480 canvas, with the arms at this elbow angle. Returns the joints. */
export function drawPerson(g: CanvasRenderingContext2D, elbow: number) {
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
  const wrist: P = [205, 385]
  const d = Math.sqrt(upper ** 2 + fore ** 2 - 2 * upper * fore * Math.cos((elbow * Math.PI) / 180))
  const sh: P = [wrist[0] + 6, wrist[1] - d]
  const a = Math.acos((upper ** 2 + d ** 2 - fore ** 2) / (2 * upper * d))
  const el: P = [sh[0] + Math.sin(a) * upper, sh[1] + Math.cos(a) * upper]
  const ankle: P = [545, 372]
  const along = (f: number): P => [sh[0] + (ankle[0] - sh[0]) * f, sh[1] + (ankle[1] - sh[1]) * f]
  const mid: P = [(sh[0] + el[0]) / 2, (sh[1] + el[1]) / 2]
  const head: P = [sh[0] - 54, sh[1] - 20]

  limb([sh[0] + 8, sh[1]], [el[0] + 8, el[1]], 14, 11, far)
  limb([el[0] + 8, el[1]], [wrist[0] + 10, wrist[1] - 4], 11, 8, far)
  limb(along(0.43), along(0.71), 25, 18, pants)
  limb(along(0.71), ankle, 17, 10, pants)
  limb(ankle, [ankle[0] + 4, ankle[1] + 18], 10, 8, ['#eee', '#999'])
  limb([sh[0] + 4, sh[1] + 4], along(0.43), 32, 25, shirt)
  limb([sh[0] - 6, sh[1] - 6], [sh[0] - 34, sh[1] - 16], 14, 12, skin)
  blob(head[0] + 3, head[1] - 6, 27, 23, '#2b1d14')
  blob(head[0] - 5, head[1] + 5, 22, 19, '#d79f7a')
  blob(head[0] - 8, head[1] + 25, 5, 6, '#c48a66')
  blob(head[0] - 18, head[1] + 8, 2.5, 2.5, '#222')
  limb(sh, mid, 19, 16, shirt)
  limb(mid, el, 14, 12, skin)
  limb(el, wrist, 12, 8, skin)
  limb(wrist, [wrist[0] - 20, wrist[1] + 3], 8, 6, skin)
  return { shoulder: sh, elbow: el, wrist, hip: along(0.43), knee: along(0.71), ankle }
}

// Development only: open /?sim
// Options: &bottom=75 (elbow angle at the lowest point) &period=2400 (ms per rep) &reps=5
export function simulatedCamera(): MediaStream {
  const q = new URLSearchParams(location.search)
  const num = (k: string, d: number) => Number(q.get(k) ?? d)
  const bottom = num('bottom', 75)
  const period = num('period', 2400)
  const reps = num('reps', 5)

  const c = document.createElement('canvas')
  c.width = 640
  c.height = 480
  const g = c.getContext('2d')!

  const start = performance.now()
  const draw = () => {
    const done = Math.min(reps, Math.max(0, performance.now() - start - 3500) / period)
    const elbow = 170 - ((170 - bottom) * (1 - Math.cos(done * 2 * Math.PI))) / 2
    drawPerson(g, elbow)
  }
  draw()
  const timer = setInterval(() => {
    draw()
    if (stream.getTracks().every((t) => t.readyState === 'ended')) clearInterval(timer)
  }, 33)
  const stream = c.captureStream(30)
  return stream
}
