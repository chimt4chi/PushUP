// Builds the installable app and copies it to pushup-tracker.apk.
import { execSync } from 'node:child_process'
import { copyFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { recordNative } from './native.mjs'

const windows = process.platform === 'win32'
// Java can fail with "Unable to establish loopback connection" when its temp folder path is too long.
if (windows) process.env.JAVA_TOOL_OPTIONS ||= '-Djdk.net.unixdomain.tmpdir=C:/Users/Public'
// Phones only accept a new APK signed with the same key as the one they have, and the first ones went out
// signed with this PC's debug key. Losing this file means everyone must uninstall first, so keep a backup.
const keystore = join(homedir(), '.android', 'debug.keystore')
if (!existsSync(keystore)) throw new Error(`${keystore} is missing. Restore it from your backup: phones refuse an APK signed with another key.`)
const signing = Object.entries({ 'store.file': keystore, 'store.password': 'android', 'key.alias': 'androiddebugkey', 'key.password': 'android' })
  .map(([k, v]) => `"-Pandroid.injected.signing.${k}=${v}"`).join(' ')
const run = (cmd, cwd) => execSync(cmd, { stdio: 'inherit', cwd })
run('node scripts/build.mjs')
run('npx cap sync android')
const version = recordNative()
// A release build: shrunk and renamed, and nobody can attach a debugger to it or to its web view.
run(`${windows ? '.\\gradlew.bat' : './gradlew'} assembleRelease ${signing}`, 'android')
copyFileSync('android/app/build/outputs/apk/release/app-release.apk', 'pushup-tracker.apk')
copyFileSync('pushup-tracker.apk', 'site/public/pushup-tracker.apk') // the website's download button
console.log(`\npushup-tracker.apk is ready (version ${version}). Commit native-versions.json and site/public/pushup-tracker.apk.`)
