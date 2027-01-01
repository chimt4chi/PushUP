// Makes the key pair that signs updates. Run once. The public half goes into the app.
import { generateKeyPairSync } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

if (existsSync('ota-private-key.pem')) throw new Error('ota-private-key.pem already exists. Phones only accept updates signed with it, so it is not replaced.')
const { publicKey, privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 3072,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
})
writeFileSync('ota-private-key.pem', privateKey, { mode: 0o600 })
const config = JSON.parse(readFileSync('capacitor.config.json', 'utf8'))
config.plugins ??= {}
config.plugins.LiveUpdate = { autoBlockRolledBackBundles: true, autoDeleteBundles: true, readyTimeout: 15000, ...config.plugins.LiveUpdate, publicKey: publicKey.replaceAll('\n', '') }
writeFileSync('capacitor.config.json', JSON.stringify(config, null, 2) + '\n')
console.log('Saved ota-private-key.pem (keep a backup, never share it) and put the public key in capacitor.config.json.')
