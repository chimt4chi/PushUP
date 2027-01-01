import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addSet, removeSet } from '../src/store'
import { sync } from '../src/sync'
import { asUser } from './db.mjs'
import { startFake } from './fake-supabase.mjs'

let fake
beforeAll(async () => { fake = await startFake(0, true) }, 30000)
afterAll(() => fake.close())

const phone = async (email) => {
  const c = createClient(fake.url, 'k', { auth: { persistSession: false, autoRefreshToken: false } })
  await c.auth.signInWithOtp({ email })
  const { data, error } = await c.auth.verifyOtp({ email, token: fake.codes.get(email).token, type: 'email' })
  if (error) throw error
  return { c, uid: data.user.id, v: { sessions: [], unsent: [], deleted: [] } }
}
const run = (p) => sync(p.c, p.uid, p.v)
const set = (reps, at = Date.now()) => ({ id: randomUUID(), at, reps, seconds: 30 })
const reps = (p) => p.v.sessions.map((s) => s.reps)

describe('access rules', () => {
  it('keeps accounts apart and shuts out signed-out visitors', async () => {
    const a = await phone('rls-a@example.com')
    const b = await phone('rls-b@example.com')
    const mine = set(10)
    addSet(a.v, mine)
    await run(a)

    const q = (uid, sql, p) => asUser(fake.db, uid, sql, p)
    expect((await q(b.uid, 'select * from push_sets')).rows).toHaveLength(0)
    await q(b.uid, 'delete from push_sets where id = $1', [mine.id])
    await q(b.uid, 'update push_sets set reps = 1 where id = $1', [mine.id])
    expect((await q(a.uid, 'select reps from push_sets')).rows).toEqual([{ reps: 10 }])
    await expect(q(b.uid, 'insert into push_sets values ($1, $2, now(), 5, 5)', [randomUUID(), a.uid])).rejects.toThrow(/row-level security/)
    await expect(q(a.uid, 'update push_sets set user_id = $1', [b.uid])).rejects.toThrow(/row-level security/)
    for (const sql of ['select * from push_sets', 'delete from push_sets'])
      await expect(q(null, sql)).rejects.toThrow(/permission denied/)
  })
})

describe('sync', () => {
  it('shares adds and deletes between two phones', async () => {
    const one = await phone('two@example.com')
    const two = await phone('two@example.com')
    addSet(one.v, set(10, 1000))
    addSet(two.v, set(20, 2000))
    await run(one); await run(two); await run(one)
    expect([reps(one), reps(two)]).toEqual([[10, 20], [10, 20]])
    expect(one.v.unsent).toEqual([])
    removeSet(one.v, one.v.sessions[0].id)
    await run(one); await run(two)
    expect([reps(one), reps(two)]).toEqual([[20], [20]])
    expect(one.v.deleted).toEqual([])
  })
  it('keeps changes made while a sync is running', async () => {
    const p = await phone('race@example.com')
    const first = set(1, 1000)
    addSet(p.v, first)
    await run(p)
    const going = run(p)
    addSet(p.v, set(2, 2000))
    removeSet(p.v, first.id)
    await going
    expect(reps(p)).toEqual([2])
    await run(p)
    expect([reps(p), p.v.unsent, p.v.deleted]).toEqual([[2], [], []])
  })
  it('keeps everything queued when the server is unreachable', async () => {
    const p = await phone('offline@example.com')
    addSet(p.v, set(7))
    const dead = createClient('http://127.0.0.1:9', 'k', { auth: { persistSession: false, autoRefreshToken: false } })
    dead.auth.getSession = () => p.c.auth.getSession()
    await expect(sync(dead, p.uid, p.v)).rejects.toBeTruthy()
    expect([reps(p), p.v.unsent.length]).toEqual([[7], 1])
  })
  it('never syncs one account with another account signed in', async () => {
    const a = await phone('x@example.com')
    const b = await phone('y@example.com')
    await expect(sync(b.c, a.uid, a.v)).rejects.toThrow(/No session/)
  })
  it('reads more sets than fit in one page', async () => {
    const p = await phone('many@example.com')
    for (let i = 1; i <= 1203; i++) addSet(p.v, set(i, i * 1000))
    await run(p)
    const other = await phone('many@example.com')
    await run(other)
    expect(other.v.sessions).toHaveLength(1203)
  })
})
