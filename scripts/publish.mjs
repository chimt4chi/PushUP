// Sends the committed code to every phone: npm run ota
// With a message and a restart button on the home screen: npm run ota -- --notes "What changed"
import { createClient } from '@supabase/supabase-js'
import { execSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { checkNative, OLDER_VERSIONS } from './native.mjs'
import { pack, release } from './release.mjs'

const { values } = parseArgs({ options: { notes: { type: 'string', default: process.env.OTA_NOTES ?? '' } } })
for (const f of ['.env.local', '.env.ota.local']) if (existsSync(f)) process.loadEnvFile(f)
const privateKey = process.env.OTA_PRIVATE_KEY || (existsSync('ota-private-key.pem') && readFileSync('ota-private-key.pem', 'utf8'))
if (!privateKey) throw new Error('No signing key: ota-private-key.pem is missing (or OTA_PRIVATE_KEY on GitHub).')
const { VITE_SUPABASE_URL: url, SUPABASE_SECRET_KEY: secret } = process.env
if (!url || !secret) throw new Error('VITE_SUPABASE_URL or SUPABASE_SECRET_KEY is missing - see docs/updates.md')
// Every update matches a commit, so a bad one can be found and undone.
if (execSync('git status --porcelain', { encoding: 'utf8' }).trim()) throw new Error('Commit your changes first, then publish.')

const version = checkNative()
const run = (cmd) => execSync(cmd, { stdio: 'inherit' })
run('npx vitest run')
const build = Number(new Date().toISOString().replace(/\D/g, '').slice(0, 14))
process.env.VITE_BUILD = String(build)
run('node scripts/build.mjs')

const zip = pack('dist')
console.log(`\nPublishing ${build} for app version ${version} (${(zip.length / 1e6).toFixed(1)} MB)`)
const { storage } = createClient(url, secret, { auth: { persistSession: false } })
const { publicKey } = JSON.parse(readFileSync('capacitor.config.json', 'utf8')).plugins.LiveUpdate
for (const v of [version, ...OLDER_VERSIONS]) {
  await release({ storage, zip, build, version: v, notes: values.notes.trim(), privateKey, publicKey })
  console.log(`Released to phones with version ${v}.`)
}
console.log(values.notes.trim() ? 'Phones will show the message on the home screen.' : 'Phones will update silently.')
