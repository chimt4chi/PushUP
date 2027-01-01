// Copies MediaPipe's WASM runtime into public/ so the app works offline.
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'

const from = 'node_modules/@mediapipe/tasks-vision/wasm/'
mkdirSync('public/wasm', { recursive: true })
for (const f of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm']) copyFileSync(from + f, 'public/wasm/' + f)

if (!existsSync('public/models/pose_landmarker_lite.task')) {
  throw new Error('Missing public/models/pose_landmarker_lite.task - see README')
}

// A build without Supabase settings would lock everyone out at the sign-in screen.
if (process.argv.includes('--release')) {
  const file = existsSync('.env.local') ? readFileSync('.env.local', 'utf8') : ''
  for (const k of ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY']) {
    if (!process.env[k] && !new RegExp(`^${k}=\\S+`, 'm').test(file)) throw new Error(`${k} is missing from .env.local - see docs/supabase-setup.md`)
  }
}
