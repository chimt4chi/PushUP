import { App } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import { LiveUpdate } from '@capawesome/capacitor-live-update'
import config from '../capacitor.config.json'

/** When this copy of the app was built, as YYYYMMDDhhmmss in UTC. 0 in development. */
export const build = Number(import.meta.env.VITE_BUILD || 0)

export interface Release {
  build: number
  /** The installed app version (versionName) this update was made for. */
  version: string
  /** Signature of the zip, checked by the native plugin before unpacking. */
  zipSignature: string
  /** Shown on the home screen with a restart button. Empty for a silent update. */
  notes: string
}

const CHECK_EVERY_MS = 15 * 60_000
const WIFI_ONLY_MS = 3 * 86_400_000
/** How long opening the app may wait to hear whether there is an update. */
const FIRST_CHECK_MS = 4000

const bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))

/** Reads latest.json. Throws unless it was signed with our private key. */
export async function readRelease(text: string, publicKey = config.plugins.LiveUpdate.publicKey): Promise<Release> {
  const { release, signature } = JSON.parse(text) as { release: string; signature: string }
  const rsa = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }
  const key = await crypto.subtle.importKey('spki', bytes(publicKey.replace(/-----[A-Z ]+-----|\s/g, '')), rsa, false, ['verify'])
  if (!(await crypto.subtle.verify(rsa, key, bytes(signature), new TextEncoder().encode(release)))) throw new Error('Update signature is wrong')
  return JSON.parse(release) as Release
}

/** The newest APK, on the website. */
export const APK_URL = 'https://push-up-wine.vercel.app/pushup-tracker.apk'

/** Whether this update was made for a newer APK than the installed one, so some features are missing. */
export async function needsNewApk(): Promise<boolean> {
  const newest = import.meta.env.VITE_VERSION
  if (!Capacitor.isNativePlatform() || !newest) return false
  // An update is only ever sent to its own version or to older ones, so different means older.
  return App.getInfo().then(({ version }) => version !== newest, () => false)
}

export function buildDate(b: number): Date {
  const [, y, mo, d, h, mi, s] = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/.exec(String(b))!.map(Number)
  return new Date(Date.UTC(y, mo - 1, d, h, mi, s))
}

export type CheckResult = 'current' | 'ready' | 'wifi'

/** The downloaded update that will be used from the next start. */
export let pending: Release | null = null
let lastCheck = 0
let running: Promise<CheckResult> | null = null

/**
 * Looks for a newer update and downloads it. It is used from the next start of the app.
 * `asked` is true when the person tapped the button: check now, and use mobile data if needed.
 * `found` runs before a download starts.
 */
export function checkForUpdate(asked = false, found?: (r: Release) => Promise<void>): Promise<CheckResult> {
  if (running) return asked ? running.then(() => checkForUpdate(true)) : running
  if (!Capacitor.isNativePlatform() || !build) return Promise.resolve('current')
  if (!asked && Date.now() - lastCheck < CHECK_EVERY_MS) return Promise.resolve(pending ? 'ready' : 'current')
  running = check(asked, found).finally(() => (running = null))
  return running
}

async function check(asked: boolean, found?: (r: Release) => Promise<void>): Promise<CheckResult> {
  const { version } = await App.getInfo()
  const folder = `${import.meta.env.VITE_SUPABASE_URL}/storage/v1/object/public/app-updates/${version}`
  const res = await fetch(`${folder}/latest.json?t=${Date.now()}`)
  lastCheck = Date.now()
  if (res.status === 400 || res.status === 404) return 'current' // nothing published for this version yet
  if (!res.ok) throw new Error(`Update check failed: ${res.status}`)

  const release = await readRelease(await res.text())
  const next = Number((await LiveUpdate.getNextBundle()).bundleId ?? 0)
  // Signed but for another version, or older than what is here: never go backwards.
  if (release.version !== version || release.build <= build || release.build < next) return pending ? 'ready' : 'current'
  const bundleId = String(release.build)
  // This one failed to start on this phone and was rolled back.
  if ((await LiveUpdate.getBlockedBundles()).bundleIds.includes(bundleId)) return 'current'

  if (release.build !== next) {
    const { connection } = navigator as { connection?: { type?: string } }
    const fresh = Date.now() - buildDate(release.build).getTime() < WIFI_ONLY_MS
    if (!asked && fresh && connection?.type === 'cellular') {
      lastCheck = 0 // look again as soon as the app is reopened
      return 'wifi'
    }
    await found?.(release)
    if (!(await LiveUpdate.getDownloadedBundles()).bundleIds.includes(bundleId)) {
      await LiveUpdate.downloadBundle({ bundleId, url: `${folder}/${bundleId}.zip`, signature: release.zipSignature })
    }
    await LiveUpdate.setNextBundle({ bundleId })
  }
  pending = release
  return 'ready'
}

/** Tells the plugin this copy started properly. Without it, the phone goes back to the installed version. */
export const started = () => (ready ??= Capacitor.isNativePlatform() ? LiveUpdate.ready().then(() => {}) : Promise.resolve())
let ready: Promise<void> | null = null // once only, as it also deletes downloads that aren't in use yet

/** Restarts the app's screen into the downloaded update. */
export const applyUpdate = () => LiveUpdate.reload()

const TRIED = 'update-tried'

/**
 * The first thing the app does: looks for an update, and if there is one, downloads it and restarts into it.
 * Returns when the app should open as it is: no update, no internet, no answer in time, or the person skipped it.
 * A skipped or slow download carries on, and is used later. `show` is called when a download starts.
 */
export async function updateFirst(show: (r: Release, skip: () => void) => void): Promise<void> {
  if (!Capacitor.isNativePlatform() || !build) return
  let waiting = true
  let skip = () => {}
  const skipped = new Promise<void>((ok) => (skip = ok))
  const timer = setTimeout(skip, FIRST_CHECK_MS)
  try {
    const result = await Promise.race([skipped, checkForUpdate(false, async (r) => {
      clearTimeout(timer)
      // Stops the countdown that undoes a version which doesn't start, as a download can take longer.
      // The new version gets its own countdown. This also lets a broken version fetch its own fix.
      await started()
      if (waiting) show(r, skip)
    })])
    // Restart into each update only once, so a phone that can't switch to it isn't stuck restarting.
    if (result !== 'ready' || localStorage.getItem(TRIED) === String(pending!.build)) return
    localStorage.setItem(TRIED, String(pending!.build))
    await applyUpdate()
    await new Promise((ok) => setTimeout(ok, 5000)) // the restart ends this copy of the app
  } catch (e) {
    console.warn('Will check for updates later', e)
  } finally {
    waiting = false
    clearTimeout(timer)
  }
}
