// Packs, signs and uploads an update. Kept apart from publish.mjs so it can be tested.
import { createHash, createPublicKey, sign, verify } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { zipSync } from 'fflate'

export const BUCKET = 'app-updates'
const KEEP = 5

export function pack(dir) {
  const files = {}
  for (const f of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!f.isFile()) continue
    const path = join(f.parentPath, f.name)
    files[path.slice(dir.length + 1).replaceAll('\\', '/')] = readFileSync(path)
  }
  if (!files['index.html']) throw new Error(`No index.html in ${dir}`)
  return zipSync(files)
}

/** `storage` is a supabase-js storage client that is allowed to write. */
export async function release({ storage, zip, build, version, notes = '', privateKey, publicKey, fetch = globalThis.fetch }) {
  const rsa = (data) => sign('sha256', data, privateKey).toString('base64')
  const body = JSON.stringify({ build, version, zipSignature: rsa(zip), notes })
  const signature = rsa(Buffer.from(body))
  const key = createPublicKey({ key: Buffer.from(publicKey.replace(/-----[A-Z ]+-----|\s/g, ''), 'base64'), format: 'der', type: 'spki' })
  if (!verify('sha256', Buffer.from(body), key, Buffer.from(signature, 'base64'))) {
    throw new Error('The private key does not match the public key in capacitor.config.json, so phones would refuse this update.')
  }

  const must = ({ data, error }, what) => {
    if (error) throw new Error(`${what}: ${error.message}`)
    return data
  }
  const buckets = must(await storage.listBuckets(), 'Could not reach Supabase Storage')
  if (!buckets.some((b) => b.name === BUCKET)) must(await storage.createBucket(BUCKET, { public: true }), 'Could not create the bucket')
  const files = storage.from(BUCKET)

  // The zip goes first. Phones only learn about it once latest.json is replaced.
  const path = `${version}/${build}.zip`
  must(await files.upload(path, zip, { contentType: 'application/zip', cacheControl: '31536000' }), 'Could not upload the update')
  const sha = (b) => createHash('sha256').update(b).digest('hex')
  const back = await fetch(files.getPublicUrl(path).data.publicUrl)
  if (!back.ok || sha(Buffer.from(await back.arrayBuffer())) !== sha(zip)) throw new Error('The uploaded update could not be read back, so it was not released.')
  const latest = JSON.stringify({ release: body, signature })
  must(await files.upload(`${version}/latest.json`, latest, { contentType: 'application/json', cacheControl: '0', upsert: true }), 'Could not release the update')

  const old = must(await files.list(version, { limit: 1000 }), 'Could not list old updates')
    .map((f) => f.name).filter((n) => /^\d{14}\.zip$/.test(n)).sort().slice(0, -KEEP)
  if (old.length) must(await files.remove(old.map((n) => `${version}/${n}`)), 'Released, but could not remove old updates')
}
