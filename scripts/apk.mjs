// Builds the installable app and copies it to pushup-tracker.apk.
// With --play, builds pushup-tracker.aab to upload to Google Play instead - see docs/play-store.md.
import { execSync } from 'node:child_process'
import { copyFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { recordNative } from './native.mjs'

const play = process.argv.includes('--play')
const windows = process.platform === 'win32'
// Java can fail with "Unable to establish loopback connection" when its temp folder path is too long.
if (windows) process.env.JAVA_TOOL_OPTIONS ||= '-Djdk.net.unixdomain.tmpdir=C:/Users/Public'

// Phones only accept a new APK signed with the same key as the one they have, and the first ones went out
// signed with this PC's debug key. Losing this file means everyone must uninstall first, so keep a backup.
let key = { file: join(homedir(), '.android', 'debug.keystore'), alias: 'androiddebugkey', password: 'android' }
if (play) {
  if (existsSync('.env.play.local')) process.loadEnvFile('.env.play.local')
  key = { file: resolve('play-upload-key.jks'), alias: 'upload', password: process.env.PLAY_KEY_PASSWORD }
  if (!key.password) throw new Error('PLAY_KEY_PASSWORD is missing from .env.play.local - see docs/play-store.md')
}
if (!existsSync(key.file)) throw new Error(`${key.file} is missing. Restore it from your backup: an app signed with another key is refused.`)
// Passed in the environment, so the password is not on the command line.
const signing = { 'store.file': key.file, 'store.password': key.password, 'key.alias': key.alias, 'key.password': key.password }
for (const [k, v] of Object.entries(signing)) process.env[`ORG_GRADLE_PROJECT_android.injected.signing.${k}`] = v

const run = (cmd, cwd) => execSync(cmd, { stdio: 'inherit', cwd })
run('node scripts/build.mjs')
run('npx cap sync android')
const version = recordNative()
// A release build: shrunk and renamed, and nobody can attach a debugger to it or to its web view.
run(`${windows ? '.\\gradlew.bat' : './gradlew'} ${play ? 'bundleRelease' : 'assembleRelease'}`, 'android')
if (play) {
  copyFileSync('android/app/build/outputs/bundle/release/app-release.aab', 'pushup-tracker.aab')
  console.log(`\npushup-tracker.aab is ready (version ${version}). Upload it in Play Console.`)
} else {
  copyFileSync('android/app/build/outputs/apk/release/app-release.apk', 'pushup-tracker.apk')
  copyFileSync('pushup-tracker.apk', 'site/public/pushup-tracker.apk') // the website's download button
  console.log(`\npushup-tracker.apk is ready (version ${version}). Commit native-versions.json and site/public/pushup-tracker.apk.`)
}
