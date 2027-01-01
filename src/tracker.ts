import { FilesetResolver, PoseLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision'
import { readBody, type BodyReading } from './pose'

let landmarker: Promise<PoseLandmarker> | null = null

async function create(): Promise<PoseLandmarker> {
  const fileset = await FilesetResolver.forVisionTasks('/wasm')
  const make = (delegate: 'GPU' | 'CPU') =>
    PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: '/models/pose_landmarker_lite.task', delegate },
      runningMode: 'VIDEO',
      numPoses: 1,
    })
  // Some phones have no usable WebGL in the web view, so fall back to the CPU.
  return make('GPU').catch(() => make('CPU'))
}

export function loadModel(): Promise<PoseLandmarker> {
  landmarker ??= create().catch((e) => {
    landmarker = null
    throw e
  })
  return landmarker
}

const toPixels = (lm: NormalizedLandmark[], v: HTMLVideoElement) =>
  lm.map((p) => ({ x: p.x * v.videoWidth, y: p.y * v.videoHeight, z: 0 }))

const BONES = [[11, 13], [13, 15], [12, 14], [14, 16], [11, 12], [11, 23], [12, 24], [23, 24], [23, 25], [24, 26], [25, 27], [26, 28]]
const ARMS = 4 // the first four bones are the arms

export class CameraTracker {
  private stream: MediaStream | null = null
  private raf = 0
  private stopped = false

  constructor(
    private video: HTMLVideoElement,
    private canvas: HTMLCanvasElement,
    private onBody: (body: BodyReading | null, t: number) => void,
    private onError: (e: unknown) => void,
  ) {}

  get running() {
    return !this.stopped && this.stream !== null
  }

  async start(camera: 'user' | 'environment') {
    const stream = await this.open(camera)
    if (this.stopped) return stream.getTracks().forEach((t) => t.stop())
    this.stream = stream
    this.video.srcObject = stream
    const [model] = await Promise.all([loadModel(), this.video.play()])
    if (!this.stopped) this.loop(model)
  }

  private async open(camera: 'user' | 'environment'): Promise<MediaStream> {
    if (import.meta.env.DEV && new URLSearchParams(location.search).has('sim')) {
      return (await import('./dev/sim')).simulatedCamera()
    }
    if (!navigator.mediaDevices) throw new DOMException('No camera API', 'NotFoundError')
    return navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: camera, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } },
    })
  }

  stop() {
    this.stopped = true
    cancelAnimationFrame(this.raf)
    this.stream?.getTracks().forEach((t) => t.stop())
    this.video.srcObject = null
  }

  private loop(model: PoseLandmarker) {
    let lastFrame = -1
    const tick = () => {
      if (this.stopped) return
      const v = this.video
      if (v.readyState >= 2 && v.currentTime !== lastFrame) {
        lastFrame = v.currentTime
        const t = performance.now()
        try {
          const r = model.detectForVideo(v, t)
          this.draw(r.landmarks[0])
          this.onBody(r.worldLandmarks[0] ? readBody(r.worldLandmarks[0], toPixels(r.landmarks[0], v)) : null, t)
        } catch (e) {
          this.stop()
          this.onError(e)
          return
        }
      }
      this.raf = requestAnimationFrame(tick)
    }
    tick()
  }

  private draw(lm?: NormalizedLandmark[]) {
    const { videoWidth: w, videoHeight: h } = this.video
    if (this.canvas.width !== w || this.canvas.height !== h) Object.assign(this.canvas, { width: w, height: h })
    const g = this.canvas.getContext('2d')!
    g.clearRect(0, 0, w, h)
    if (!lm) return
    g.lineCap = 'round'
    g.lineWidth = Math.max(w, h) / 110
    BONES.forEach(([a, b], i) => {
      if (Math.min(lm[a].visibility ?? 0, lm[b].visibility ?? 0) < 0.4) return
      g.strokeStyle = i < ARMS ? '#ffd02e' : 'rgba(255,255,255,.75)'
      g.beginPath()
      g.moveTo(lm[a].x * w, lm[a].y * h)
      g.lineTo(lm[b].x * w, lm[b].y * h)
      g.stroke()
    })
  }
}
