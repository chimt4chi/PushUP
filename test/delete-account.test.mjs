import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { asUser, createDb } from './db.mjs'

let db, ann, bob, boss
const rpc = async (uid, fn, ...args) =>
  (await asUser(db, uid, `select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(',')}) as r`, args)).rows[0].r
const count = async (table, uid) => (await db.query(`select count(*)::int as n from ${table} where user_id = $1`, [uid])).rows[0].n
beforeAll(async () => {
  db = await createDb()
  ;[ann, bob, boss] = [randomUUID(), randomUUID(), randomUUID()]
  await db.query(`insert into auth.users values ($1, 'ann@example.com'), ($2, 'bob@example.com'), ($3, 'boss@example.com')`, [ann, bob, boss])
  await db.query('insert into private.admins values ($1)', [boss])
}, 30000)
afterAll(() => db.close())

test('removes everything of that person, and nothing of anyone else', async () => {
  await rpc(ann, 'create_group', 'Crew', 10, 'Ann', 'UTC')
  await rpc(bob, 'join_group', (await rpc(ann, 'my_groups'))[0].code, 'Bob', 'UTC')
  for (const uid of [ann, bob]) {
    await asUser(db, uid, 'insert into push_sets (id, at, reps, seconds) values ($1, now(), 12, 30)', [randomUUID()])
    await rpc(uid, 'send_feedback', 'hello', null)
  }
  const tables = ['public.push_sets', 'public.profiles', 'public.group_members', 'private.feedback']
  await rpc(ann, 'delete_account')
  for (const t of tables) expect([t, await count(t, ann), await count(t, bob)]).toEqual([t, 0, 1])
  expect((await db.query('select email from auth.users order by email')).rows).toEqual([{ email: 'bob@example.com' }, { email: 'boss@example.com' }])
  const [crew] = await rpc(bob, 'my_groups')
  expect(crew).toMatchObject({ leader: bob, members: [{ name: 'Bob' }] })
  expect((await db.query('select * from private.admin_log')).rows).toEqual([])
})

test('can be repeated, and the old sign-in can no longer save anything', async () => {
  await rpc(ann, 'delete_account')
  await expect(asUser(db, ann, 'insert into push_sets (id, at, reps, seconds) values ($1, now(), 1, 1)', [randomUUID()])).rejects.toThrow(/foreign key/)
})

test('refuses signed-out visitors and admins', async () => {
  await expect(rpc(null, 'delete_account')).rejects.toThrow(/permission denied/)
  await expect(rpc(boss, 'delete_account')).rejects.toThrow('is an admin')
  expect((await db.query('select 1 from auth.users where id = $1', [boss])).rows).toHaveLength(1)
})
