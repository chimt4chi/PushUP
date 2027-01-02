import { generateKeyPairSync } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { beforeEach, expect, test, vi } from 'vitest'
import { pack, release } from '../scripts/release.mjs'

const keys = () => generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } })
const { ours, phone } = vi.hoisted(() => ({ ours: {}, phone: {} }))
Object.assign(ours, keys())

vi.mock('../capacitor.config.json', () => ({ default: { plugins: { LiveUpdate: { get publicKey() { return ours.publicKey } } } } }))
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => true } }))
vi.mock('@capacitor/app', () => ({ App: { getInfo: async () => ({ version: phone.version }) } }))
vi.mock('@capawesome/capacitor-live-update', () => ({
  LiveUpdate: {
    getNextBundle: async () => ({ bundleId: phone.next }),
    getBlockedBundles: async () => ({ bundleIds: phone.blocked }),
    getDownloadedBundles: async () => ({ bundleIds: phone.downloads.map((d) => d.bundleId) }),
    downloadBundle: async (d) => {
      phone.log.push('download')
      await phone.slow
      phone.downloads.push(d)
    },
    setNextBundle: async ({ bundleId }) => void (phone.next = bundleId),
    ready: async () => void phone.log.push('ready'),
    reload: async () => void phone.log.push('reload'),
  },
}))

/** Supabase Storage in memory, for both the publisher and the phone. */
let stored, bucket
const storage = {
  listBuckets: async () => ({ data: bucket ? [{ name: bucket }] : [] }),
  createBucket: async (name, o) => (expect(o.public).toBe(true), (bucket = name), { data: {} }),
  from: () => ({
    upload: async (p, body, o) => (stored.has(p) && !o.upsert ? { error: { message: 'exists' } } : (stored.set(p, Buffer.from(body)), { data: {} })),
    getPublicUrl: (p) => ({ data: { publicUrl: `https://x/app-updates/${p}` } }),
    list: async (v) => ({ data: [...stored.keys()].filter((k) => k.startsWith(v + '/')).map((k) => ({ name: k.slice(v.length + 1) })) }),
    remove: async (ps) => (ps.forEach((p) => stored.delete(p)), { data: [] }),
  }),
}
const fetchStored = async (url) => {
  const body = stored.get(String(url).split('app-updates/')[1].split('?')[0])
  return body ? new Response(body) : new Response('{}', { status: 400 })
}
const stamp = (msAgo) => Number(new Date(Date.now() - msAgo).toISOString().replace(/\D/g, '').slice(0, 14))
const HOUR = 3_600_000
const put = (o = {}) => release({ storage, zip: Buffer.from('zip'), build: stamp(0), version: '1.1', fetch: fetchStored, ...ours, ...o })

let updates
beforeEach(async () => {
  stored = new Map()
  bucket = null
  Object.assign(phone, { version: '1.1', next: null, blocked: [], downloads: [], log: [], slow: null })
  const kept = new Map()
  vi.stubGlobal('localStorage', { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) })
  vi.stubEnv('VITE_BUILD', String(stamp(48 * HOUR)))
  vi.stubEnv('VITE_SUPABASE_URL', 'https://x')
  vi.stubGlobal('fetch', fetchStored)
  vi.stubGlobal('navigator', { connection: { type: 'wifi' } })
  vi.resetModules()
  updates = await import('../src/updates.ts')
})

test('a silent update is downloaded and set for the next start', async () => {
  await put()
  expect(await updates.checkForUpdate()).toBe('ready')
  expect(phone.downloads).toHaveLength(1)
  expect(phone.downloads[0].url).toBe(`https://x/storage/v1/object/public/app-updates/1.1/${phone.next}.zip`)
  expect(updates.pending.notes).toBe('')
})

test('asks for the new APK only when the installed one is older than the update', async () => {
  vi.stubEnv('VITE_VERSION', '1.2')
  expect(await updates.needsNewApk()).toBe(true)
  phone.version = '1.2'
  expect(await updates.needsNewApk()).toBe(false)
  vi.stubEnv('VITE_VERSION', '')
  phone.version = '1.1'
  expect(await updates.needsNewApk()).toBe(false)
})

test('nothing published, or a server problem', async () => {
  expect(await updates.checkForUpdate()).toBe('current')
  vi.stubGlobal('fetch', async () => new Response('', { status: 503 }))
  await expect(updates.checkForUpdate(true)).rejects.toThrow('503')
})

test('notes reach the phone', async () => {
  await put({ notes: 'New <b>screen</b>' })
  await updates.checkForUpdate()
  expect(updates.pending.notes).toBe('New <b>screen</b>')
})

test('refuses an update signed by someone else or changed after signing', async () => {
  const theirs = keys()
  await put({ ...theirs })
  await expect(updates.checkForUpdate(true)).rejects.toThrow('signature')
  stored.clear()
  await put()
  const latest = JSON.parse(stored.get('1.1/latest.json'))
  stored.set('1.1/latest.json', Buffer.from(JSON.stringify({ ...latest, release: latest.release.replace('"notes":""', '"notes":"x"') })))
  await expect(updates.checkForUpdate(true)).rejects.toThrow('signature')
  expect(phone.downloads).toHaveLength(0)
})

test('never goes back to an older release, or takes one for another app version', async () => {
  await put({ build: stamp(72 * HOUR) })
  expect(await updates.checkForUpdate(true)).toBe('current')
  await put({ version: '1.2' })
  stored.set('1.1/latest.json', stored.get('1.2/latest.json'))
  expect(await updates.checkForUpdate(true)).toBe('current')
  expect(phone.downloads).toHaveLength(0)
})

test('a release that was rolled back on this phone is not tried again', async () => {
  const build = stamp(0)
  await put({ build })
  phone.blocked = [String(build)]
  expect(await updates.checkForUpdate(true)).toBe('current')
  expect(phone.downloads).toHaveLength(0)
})

test('waits for Wi-Fi, unless asked or the update is over 3 days old', async () => {
  vi.stubGlobal('navigator', { connection: { type: 'cellular' } })
  await put({ build: stamp(HOUR) })
  expect(await updates.checkForUpdate()).toBe('wifi')
  expect(phone.downloads).toHaveLength(0)
  expect(await updates.checkForUpdate(true)).toBe('ready')

  Object.assign(phone, { next: null, downloads: [] })
  vi.stubEnv('VITE_BUILD', String(stamp(200 * HOUR)))
  vi.resetModules()
  updates = await import('../src/updates.ts')
  await put({ build: stamp(73 * HOUR) })
  expect(await updates.checkForUpdate()).toBe('ready')
})

test('checks at most every 15 minutes and does not download twice', async () => {
  await put()
  await Promise.all([updates.checkForUpdate(), updates.checkForUpdate()])
  await updates.checkForUpdate(true)
  expect(phone.downloads).toHaveLength(1)
  const seen = vi.fn(fetchStored)
  vi.stubGlobal('fetch', seen)
  expect(await updates.checkForUpdate()).toBe('ready')
  expect(seen).not.toHaveBeenCalled()
})

// Checking a signature takes real time, so the fake clock has to stand still meanwhile. Otherwise a slow
// computer runs into the 4 second limit, and the download carries on into the next test.
let checking = 0
for (const name of ['importKey', 'verify']) {
  const real = crypto.subtle[name].bind(crypto.subtle)
  crypto.subtle[name] = (...args) => (checking++, real(...args).finally(() => checking--))
}

// Opening the app. Skips the real waiting, such as the pause after a restart.
const open = async (show = () => phone.log.push('show')) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let opened = false
  const done = updates.updateFirst(show).then(() => (opened = true))
  for (let i = 0; i < 400 && !opened; i++) {
    do await new Promise((ok) => setImmediate(ok))
    while (checking)
    await vi.advanceTimersByTimeAsync(50)
  }
  vi.useRealTimers()
  expect(opened).toBe(true)
  await done
}

test('opening the app updates it first, and stops the undo countdown before downloading', async () => {
  await put({ notes: 'Faster' })
  await open((r) => phone.log.push(r.notes))
  expect(phone.log).toEqual(['ready', 'Faster', 'download', 'reload'])
})

test('a phone that cannot switch to an update does not keep restarting', async () => {
  await put()
  await open()
  const kept = globalThis.localStorage
  vi.resetModules() // the app starts again, still on the old version
  updates = await import('../src/updates.ts')
  vi.stubGlobal('localStorage', kept)
  await open()
  expect(phone.log.filter((l) => l === 'reload')).toHaveLength(1)
})

test('the app opens as it is with no update, no internet, no answer, or on mobile data', async () => {
  await open()
  vi.stubGlobal('fetch', async () => { throw new TypeError('offline') })
  await open()
  await put()
  vi.stubGlobal('navigator', { connection: { type: 'cellular' } })
  vi.stubGlobal('fetch', fetchStored)
  vi.resetModules()
  updates = await import('../src/updates.ts')
  await open()
  vi.stubGlobal('fetch', () => new Promise(() => {}))
  vi.resetModules()
  updates = await import('../src/updates.ts')
  await open()
  expect(phone.log).toEqual([])
})

test('"Not now" opens the app, and the download is kept for later', async () => {
  await put()
  let arrive
  phone.slow = new Promise((ok) => (arrive = ok))
  await open((_, skip) => skip())
  expect(phone.log).toEqual(['ready', 'download'])
  arrive()
  expect(await updates.checkForUpdate()).toBe('ready')
  expect(phone.log).not.toContain('reload')
  expect(phone.next).toBe(String(updates.pending.build))
})

test('publishing keeps the five newest and refuses a mismatched key', async () => {
  for (let i = 7; i > 0; i--) await put({ build: stamp(i * HOUR) })
  expect([...stored.keys()].filter((k) => k.endsWith('.zip'))).toHaveLength(5)
  await expect(put({ privateKey: keys().privateKey })).rejects.toThrow('does not match')
})

test('an upload that cannot be read back is not released', async () => {
  await expect(put({ fetch: async () => new Response('broken') })).rejects.toThrow('read back')
  expect(stored.has('1.1/latest.json')).toBe(false)
})

test('the zip holds the site with forward-slash paths', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ota-'))
  expect(() => pack(dir)).toThrow('index.html')
  mkdirSync(join(dir, 'assets'))
  writeFileSync(join(dir, 'index.html'), 'hi')
  writeFileSync(join(dir, 'assets', 'a.js'), '1')
  expect(Object.keys(unzipSync(pack(dir))).sort()).toEqual(['assets/a.js', 'index.html'])
})
