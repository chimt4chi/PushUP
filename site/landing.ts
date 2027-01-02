import { drawPerson } from '../src/dev/sim'

const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(s)!

const bars = (n: number, height: (i: number) => number) =>
  Array.from({ length: n }, (_, i) => `<i style="height:${height(i).toFixed(1)}%;--i:${i}"></i>`).join('')

// ---------- The ramp ----------

const slider = $<HTMLInputElement>('#start')
const days = $('.days')
days.innerHTML = bars(30, () => 0)
function ramp() {
  const first = Number(slider.value)
  $('output').textContent = slider.value
  $('#d7').textContent = String(first + 6)
  $('#d30').textContent = String(first + 29)
  $('#sum').textContent = (30 * first + 435).toLocaleString()
  ;[...days.children].forEach((el, i) => ((el as HTMLElement).style.height = `${((first + i) / 79) * 100}%`))
}
slider.addEventListener('input', ramp)
ramp()

// ---------- Solid shapes ----------

const REPS = 12 // one step of the staircase each
const climb = $('.climb')
climb.innerHTML = bars(REPS, (i) => 36 + 64 * (i / (REPS - 1)))

const live = $('#live')
const group = $('#group')
for (const phone of [live, group])
  phone.insertAdjacentHTML('afterbegin', Array.from({ length: 11 }, (_, i) => `<i class="edge" style="--z:${11 - i}"></i>`).join(''))

// ---------- Movement ----------

const PERIOD = 2200 // ms per push-up
const START = 1200
const REST = 3000 // after the last one, before starting over

/** Builds the app's workout screen on the phone. Returns a function that draws it, given the ms since it began. */
function workout() {
  live.querySelector('img')!.style.visibility = 'hidden' // still gives the phone its height
  live.insertAdjacentHTML('beforeend', `<div class="face"><canvas width="640" height="480"></canvas></div>
    <b class="float n"></b><span class="float gauge"><i></i></span><span class="float cue"></span>
    <span class="float foot"><span></span><u></u><b>Finish</b></span>`)
  const part = <T extends Element = HTMLElement>(s: string) => live.querySelector<T>(s)!
  const g = part<HTMLCanvasElement>('canvas').getContext('2d')!
  const [n, gauge, marker, cue, time, togo] = ['.n', '.gauge', '.gauge i', '.cue', '.foot span', '.foot u'].map((s) => part(s))
  const steps = [...climb.children]
  let shown = -1

  const line = (color: string, points: [number, number][]) => {
    g.strokeStyle = color
    g.beginPath()
    points.forEach(([x, y]) => g.lineTo(x, y))
    g.stroke()
  }

  return (ms: number) => {
    const t = ms % (START + REPS * PERIOD + REST)
    const done = Math.min(REPS, Math.max(0, t - START) / PERIOD)
    const depth = (1 - Math.cos(done * 2 * Math.PI)) / 2
    const reps = Math.floor(done)

    g.setTransform(-1, 0, 0, 1, 640, 0) // the front camera is a mirror
    const j = drawPerson(g, 170 - 95 * depth)
    g.lineWidth = 6
    g.lineJoin = 'round'
    line('rgba(255,255,255,.75)', [j.shoulder, j.hip, j.knee, j.ankle])
    line('#ffd02e', [j.shoulder, j.elbow, j.wrist])

    marker.style.top = `${depth * 87}%`
    gauge.classList.toggle('low', depth > 0.95)
    const say = (el: HTMLElement, text: string) => { if (el.textContent !== text) el.textContent = text }
    say(cue, done === 0 ? 'Go' : reps === REPS ? 'Challenge done' : done % 1 < 0.5 ? 'Lower' : 'Push up')
    say(time, `0:${String(Math.floor((done * PERIOD) / 1000)).padStart(2, '0')}`)
    if (reps === shown) return
    shown = reps
    n.textContent = String(reps)
    n.classList.remove('pop')
    if (reps) requestAnimationFrame(() => n.classList.add('pop'))
    togo.textContent = reps < REPS ? `${REPS - reps} to go` : ''
    steps.forEach((el, i) => el.classList.toggle('lit', i < reps))
  }
}

function move() {
  const draw = workout()
  const began = performance.now()
  const hero = $('.hero')
  const visible = new Set<Element>()
  let [x, y, toX, toY] = [0, 0, 0, 0] // the pointer, -1 to 1 from the middle, and where it is heading
  addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return
    toX = (e.clientX / innerWidth) * 2 - 1
    toY = (e.clientY / innerHeight) * 2 - 1
  })
  // A phone has no pointer to follow, so the shapes lean as it is tilted. However it is being held counts as level.
  let level: [number, number] | null = null
  addEventListener('deviceorientation', (e) => {
    if (e.beta === null || e.gamma === null) return
    level ??= [e.gamma, e.beta]
    const lean = (now: number, from: number) => Math.max(-1, Math.min(1, (now - from) / 22))
    toX = lean(e.gamma, level[0])
    toY = lean(e.beta, level[1])
    level = [level[0] + (e.gamma - level[0]) * 0.004, level[1] + (e.beta - level[1]) * 0.004]
  })

  // Dragging turns a shape. Let go and it swings back.
  const pulls = new Map<Element, { x: number; y: number; toX: number; toY: number; held: boolean }>()
  const pullable = (el: HTMLElement) => {
    const pull = { x: 0, y: 0, toX: 0, toY: 0, held: false }
    let from = [0, 0]
    pulls.set(el, pull)
    el.classList.add('turns')
    el.addEventListener('dragstart', (e) => e.preventDefault()) // the browser would drag the picture instead
    el.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary || e.button) return
      el.setPointerCapture(e.pointerId)
      from = [e.clientX - pull.x * 2, e.clientY + pull.y * 2]
      pull.held = true
      el.classList.add('held')
    })
    el.addEventListener('pointermove', (e) => {
      if (!pull.held || !e.isPrimary) return
      pull.toX = Math.max(-80, Math.min(80, (e.clientX - from[0]) / 2)) // degrees
      pull.toY = Math.max(-30, Math.min(30, (from[1] - e.clientY) / 2))
    })
    for (const end of ['pointerup', 'pointercancel', 'lostpointercapture'])
      el.addEventListener(end, () => {
        pull.held = false
        pull.toX = pull.toY = 0
        el.classList.remove('held')
      })
  }
  for (const el of [live, group, days]) pullable(el)

  const turn = (el: HTMLElement, rx: number, ry: number) => {
    const pull = pulls.get(el)
    if (pull) {
      rx += pull.y
      ry = Math.max(-50, Math.min(50, ry + pull.x)) // further round there is no back to show
    }
    el.style.setProperty('--rx', `${rx.toFixed(2)}deg`)
    el.style.setProperty('--ry', `${ry.toFixed(2)}deg`)
  }
  /** Where something is on the screen: 1 entering at the bottom, 0 in the middle, -1 leaving at the top. */
  const place = (el: HTMLElement) => {
    const r = el.parentElement!.getBoundingClientRect() // the parent isn't turned, so its box is steady
    return Math.max(-1, Math.min(1, ((r.top + r.height / 2) / innerHeight) * 2 - 1))
  }

  let frame = 0
  let last = 0
  const tick = (now: number) => {
    frame = visible.size ? requestAnimationFrame(tick) : 0
    const ease = 1 - Math.exp(-Math.min(100, now - last) / 140)
    last = now
    x += (toX - x) * ease
    y += (toY - y) * ease
    for (const pull of pulls.values()) {
      const follow = pull.held ? 1 - (1 - ease) ** 4 : ease / 2
      pull.x += (pull.toX - pull.x) * follow
      pull.y += (pull.toY - pull.y) * follow
    }
    if (visible.has(hero)) {
      const sway = Math.sin(now / 1900)
      const away = Math.min(1, scrollY / hero.offsetHeight)
      turn(live, 4 - y * 9 + Math.cos(now / 2300) * 2 + away * 22, -20 + x * 14 + sway * 4)
      turn(climb, -16 + y * 4 - away * 14, 20 + x * 6)
      draw(now - began)
    }
    if (visible.has(days)) turn(days, -18 + y * 4, 22 + place(days) * 22 + x * 5)
    if (visible.has(group)) turn(group, 3 - y * 6 - place(group) * 14, 20 + place(group) * 26 + x * 8)
  }

  days.classList.add('wait')
  const seen = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (e.isIntersecting) visible.add(e.target)
      else visible.delete(e.target)
      if (e.target === days && e.isIntersecting) days.classList.replace('wait', 'in')
    }
    if (visible.size && !frame) frame = requestAnimationFrame(tick)
  })
  for (const el of [hero, days, group]) seen.observe(el)
}

// Without movement, the page still shows the solid shapes and a picture of the workout screen.
if (!matchMedia('(prefers-reduced-motion: reduce)').matches) move()
