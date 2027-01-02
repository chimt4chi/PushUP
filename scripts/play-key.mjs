// Makes the key that signs uploads to Google Play. Run once: npm run play:key
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

if (existsSync('play-upload-key.jks')) throw new Error('play-upload-key.jks already exists. Google Play only accepts uploads signed with it, so it is not replaced.')
const password = randomBytes(24).toString('base64url')
const keytool = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', 'keytool') : 'keytool'
execFileSync(keytool, ['-genkeypair', '-keystore', 'play-upload-key.jks', '-storetype', 'PKCS12', '-alias', 'upload', '-keyalg', 'RSA',
  '-keysize', '4096', '-validity', '10950', '-dname', 'CN=Pushup Tracker', '-storepass:env', 'PLAY_KEY_PASSWORD'],
  { stdio: 'inherit', env: { ...process.env, PLAY_KEY_PASSWORD: password } })
writeFileSync('.env.play.local', `PLAY_KEY_PASSWORD=${password}\n`, { mode: 0o600 })
console.log('Saved play-upload-key.jks and its password in .env.play.local. Back up both, and never share them.')
