// An update can only replace the web part of the app. If it needs native code that the installed
// APK doesn't have, it breaks. So each versionName is tied to a fingerprint of the native side.
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

/**
 * Older APKs that still get updates, with a notice asking people to install the new APK.
 * Only list a version if the app runs without the native code added since, and if it was never on
 * Google Play: the notice links to the website's APK, which can't replace a copy from Play.
 */
export const OLDER_VERSIONS = ['1.1', '1.2']

const FILE = 'native-versions.json'
const known = () => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : {})

export const nativeVersion = () => /versionName "([\w.]+)"/.exec(readFileSync('android/app/build.gradle', 'utf8'))[1]

function fingerprint() {
  const hash = createHash('sha256')
  const files = execSync('git ls-files -co --exclude-standard android capacitor.config.json', { encoding: 'utf8' }).trim().split('\n').sort()
  for (const f of files) {
    if (/src\/(test|androidTest)\//.test(f) || !existsSync(f)) continue
    // Ignore Windows line endings, so a PC and GitHub get the same answer.
    hash.update(f).update(readFileSync(f).toString('latin1').replaceAll('\r\n', '\n'), 'latin1')
  }
  const { packages } = JSON.parse(readFileSync('package-lock.json', 'utf8'))
  for (const [name, p] of Object.entries(packages).sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (/capacitor/.test(name) && !p.dev) hash.update(`${name}@${p.version}`)
  }
  return hash.digest('hex')
}

/** Called when an APK is built. */
export function recordNative() {
  const version = nativeVersion()
  const all = known()
  const now = fingerprint()
  if (all[version] && all[version] !== now) throw new Error(`Native code or plugins changed since version ${version}. Raise versionName in android/app/build.gradle, then build again.`)
  writeFileSync(FILE, JSON.stringify({ ...all, [version]: now }, null, 2) + '\n')
  return version
}

/** Called before an update is published. */
export function checkNative() {
  const version = nativeVersion()
  const recorded = known()[version]
  if (!recorded) throw new Error(`No APK has been built for version ${version}. Run "npm run apk" and install it first.`)
  if (recorded !== fingerprint()) throw new Error('Native code or plugins changed, which an update cannot deliver. Raise versionName in android/app/build.gradle, run "npm run apk", and install that APK.')
  return version
}
