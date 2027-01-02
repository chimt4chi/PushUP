// Development stand-in for Supabase: `npm run dev:fake`. Sign-in is simplified, but sets go
// through real Postgres with the real migrations and access rules. Nothing is kept on exit.
// Codes that would be emailed are printed, and served at GET /inbox?email=...
import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { asUser, createDb } from './db.mjs'

export async function startFake(port = 54321, quiet = false) {
  const db = await createDb()
  const users = new Map() // email -> { id, email, password, confirmed }
  const codes = new Map() // email -> { token, type }
  const refresh = new Map() // refresh token -> email
  const pkce = new Map() // auth code -> { email, challenge }

  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const publicUser = (u) => ({ id: u.id, aud: 'authenticated', email: u.email, identities: [{ id: u.id }], app_metadata: {}, user_metadata: {}, created_at: '2027-01-01T00:00:00Z' })
  const session = (u) => {
    const exp = Math.floor(Date.now() / 1000) + 3600
    const token = randomUUID()
    refresh.set(token, u.email)
    return { access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: u.id, email: u.email, exp })}.c2ln`, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: token, user: publicUser(u) }
  }
  const addUser = async (email, password = null, confirmed = false) => {
    const u = { id: randomUUID(), email, password, confirmed }
    users.set(email, u)
    await db.query('insert into auth.users values ($1, $2)', [u.id, email])
    return u
  }
  const mail = (email, type) => {
    const token = String(Math.floor(1e5 + Math.random() * 9e5))
    codes.set(email, { token, type })
    if (!quiet) console.log(`code for ${email}: ${token}`)
  }
  const fail = (status, error_code, msg = error_code) => ({ status, body: { code: status, error_code, msg } })
  const ok = (body = {}) => ({ status: 200, body })

  async function handle(req, url, body) {
    const path = url.pathname
    const jwt = req.headers.authorization?.split(' ')[1]?.split('.')[1]
    let uid = null
    try { uid = JSON.parse(Buffer.from(jwt, 'base64url')).sub ?? null } catch {}

    if (path === '/inbox') return ok(codes.get(url.searchParams.get('email')) ?? null)
    if (path === '/auth/v1/signup') {
      const old = users.get(body.email)
      if (old?.confirmed) return ok({ ...publicUser(old), identities: [] })
      if (body.password.length < 8) return fail(422, 'weak_password')
      const u = old ?? (await addUser(body.email))
      u.password = body.password
      mail(u.email, 'email')
      return ok(publicUser(u))
    }
    if (path === '/auth/v1/otp') {
      if (!users.has(body.email) && body.create_user === false) return fail(422, 'otp_disabled')
      if (!users.has(body.email)) await addUser(body.email)
      return mail(body.email, 'email'), ok()
    }
    if (path === '/auth/v1/resend') return mail(body.email, 'email'), ok()
    if (path === '/auth/v1/recover') return users.has(body.email) && mail(body.email, 'recovery'), ok()
    if (path === '/auth/v1/verify') {
      const c = codes.get(body.email)
      if (!c || c.token !== body.token || c.type !== body.type) return fail(403, 'otp_expired')
      codes.delete(body.email)
      const u = users.get(body.email)
      u.confirmed = true
      return ok(session(u))
    }
    if (path === '/auth/v1/token') {
      const grant = url.searchParams.get('grant_type')
      if (grant === 'password') {
        const u = users.get(body.email)
        if (!u || !u.password || u.password !== body.password) return fail(400, 'invalid_credentials')
        return u.confirmed ? ok(session(u)) : fail(400, 'email_not_confirmed')
      }
      if (grant === 'pkce') {
        const p = pkce.get(body.auth_code)
        pkce.delete(body.auth_code)
        const good = p && createHash('sha256').update(body.code_verifier).digest('base64url') === p.challenge
        return good ? ok(session(users.get(p.email))) : fail(400, 'bad_code_verifier')
      }
      const email = refresh.get(body.refresh_token)
      return email ? ok(session(users.get(email))) : fail(400, 'refresh_token_not_found')
    }
    if (path === '/auth/v1/authorize') {
      const u = users.get('google.user@example.com') ?? (await addUser('google.user@example.com', null, true))
      const code = randomUUID()
      pkce.set(code, { email: u.email, challenge: url.searchParams.get('code_challenge') })
      return { status: 302, location: `${url.searchParams.get('redirect_to')}?code=${code}` }
    }
    if (path === '/auth/v1/logout') return { status: 204 }
    if (path === '/auth/v1/user') {
      const u = [...users.values()].find((x) => x.id === uid)
      if (!u) return fail(401, 'bad_jwt')
      if (req.method === 'PUT' && body.password) {
        if (body.password === u.password) return fail(422, 'same_password')
        u.password = body.password
      }
      return ok(publicUser(u))
    }
    const fn = /^\/rest\/v1\/rpc\/(\w+)$/.exec(path)?.[1]
    if (fn) {
      const args = Object.entries(body).filter(([k]) => /^\w+$/.test(k))
      try {
        const r = await asUser(db, uid, `select public.${fn}(${args.map(([k], i) => `${k} => $${i + 1}`).join(', ')}) as r`, args.map(([, v]) => v))
        if (fn === 'delete_account') for (const u of [...users.values()]) if (u.id === uid) users.delete(u.email)
        return ok(r.rows[0].r)
      } catch (e) {
        return { status: e.code === '42883' ? 404 : 400, body: { code: e.code === '42883' ? 'PGRST202' : e.code, message: e.message } }
      }
    }
    if (path === '/rest/v1/push_sets') {
      try {
        if (req.method === 'POST') {
          await asUser(db, uid, `insert into push_sets (id, at, reps, seconds)
            select id, at, reps, seconds from json_populate_recordset(null::push_sets, $1)
            on conflict (id) do update set at = excluded.at, reps = excluded.reps, seconds = excluded.seconds`, [JSON.stringify(body)])
          return { status: 201 }
        }
        if (req.method === 'DELETE') {
          const ids = url.searchParams.get('id').match(/[0-9a-f-]{36}/g)
          await asUser(db, uid, 'delete from push_sets where id = any($1::uuid[])', [ids])
          return { status: 204 }
        }
        const r = await asUser(db, uid, 'select id, at, reps, seconds from push_sets order by at, id limit $1 offset $2',
          [url.searchParams.get('limit') ?? 1000, url.searchParams.get('offset') ?? 0])
        return ok(r.rows)
      } catch (e) {
        return { status: 403, body: { code: e.code, message: e.message } }
      }
    }
    return fail(404, 'not_found')
  }

  const server = createServer(async (req, res) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*, authorization', 'access-control-allow-methods': '*' }
    if (req.method === 'OPTIONS') return res.writeHead(204, cors).end()
    let raw = ''
    for await (const c of req) raw += c
    const r = await handle(req, new URL(req.url, 'http://localhost'), raw ? JSON.parse(raw) : {})
      .catch((e) => (console.error(e), fail(500, 'unexpected_failure')))
    res.writeHead(r.status, { ...cors, 'content-type': 'application/json', ...(r.location && { location: r.location }) })
    res.end(r.body === undefined ? undefined : JSON.stringify(r.body))
  })
  await new Promise((done) => server.listen(port, '127.0.0.1', done))
  return { url: `http://127.0.0.1:${server.address().port}`, db, codes, close: () => (server.closeAllConnections(), server.close(), db.close()) }
}

if (process.argv[1]?.endsWith('fake-supabase.mjs')) console.log('fake Supabase at', (await startFake()).url)
