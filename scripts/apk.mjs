// Builds the installable app and copies it to pushup-tracker.apk.
import { execSync } from 'node:child_process'
import { copyFileSync } from 'node:fs'
import { recordNative } from './native.mjs'

const windows = process.platform === 'win32'
// Java can fail with "Unable to establish loopback connection" when its temp folder path is too long.
if (windows) process.env.JAVA_TOOL_OPTIONS ||= '-Djdk.net.unixdomain.tmpdir=C:/Users/Public'
const run = (cmd, cwd) => execSync(cmd, { stdio: 'inherit', cwd })
run('node scripts/build.mjs')
run('npx cap sync android')
const version = recordNative()
run(`${windows ? '.\\gradlew.bat' : './gradlew'} assembleDebug`, 'android')
copyFileSync('android/app/build/outputs/apk/debug/app-debug.apk', 'pushup-tracker.apk')
copyFileSync('pushup-tracker.apk', 'site/public/pushup-tracker.apk') // the website's download button
console.log(`\npushup-tracker.apk is ready (version ${version}). Commit native-versions.json and site/public/pushup-tracker.apk.`)
