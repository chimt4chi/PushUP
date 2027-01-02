// Release build of the web part of the app, stamped with the time so phones can tell which is newer.
import { execSync } from 'node:child_process'
import { nativeVersion } from './native.mjs'

const run = (cmd) => execSync(cmd, { stdio: 'inherit' })
process.env.VITE_BUILD ||= new Date().toISOString().replace(/\D/g, '').slice(0, 14)
process.env.VITE_VERSION = nativeVersion() // phones with an older APK are asked to install this one
run('node scripts/assets.mjs --release')
run('npx tsc --noEmit')
run('npx vite build')
