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
    downloadBundle: async (d) => void phone.downloads.push(d),
    setNextBundle: async ({ bundleId }) => void (phone.next = bundleId),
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
  Object.assign(phone, { version: '1.1', next: null, blocked: [], downloads: [] })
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
