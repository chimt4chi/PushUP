import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { asUser, createDb } from './db.mjs'

let db, boss
const user = async (name) => {
  const id = randomUUID()
  await db.query('insert into auth.users values ($1, $2)', [id, `${name}@example.com`])
  return id
}
const rpc = async (uid, fn, ...args) =>
  (await asUser(db, uid, `select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(',')}) as r`, args)).rows[0].r
const log = async () => (await rpc(boss, 'admin_overview')).log
beforeAll(async () => {
  db = await createDb()
  boss = await user('boss')
  await db.query('insert into private.admins values ($1)', [boss])
}, 30000)
afterAll(() => db.close())

/** A group led by `a`, with `b` two days in and out. */
async function group(tag) {
  const [a, b] = [await user(`${tag}-a`), await user(`${tag}-b`)]
  const gid = await rpc(a, 'create_group', `${tag} crew`, 10, `${tag} Ann`, 'UTC')
  await rpc(b, 'join_group', (await rpc(a, 'my_groups'))[0].code, `${tag} Bob`, 'UTC')
  await db.query('update group_members set joined_on = joined_on - 2 where group_id = $1 and user_id = $2', [gid, b])
  return { a, b, gid, bob: async () => (await rpc(boss, 'admin_group', gid)).members.find((m) => m.id === b) }
}

test('every admin function refuses ordinary people and signed-out visitors', async () => {
  const { a, b, gid } = await group('guard')
  const { rows } = await db.query(`select proname as n, pronargs as c, proargtypes::regtype[]::text[] as t from pg_proc where pronamespace = 'public'::regnamespace and proname like 'admin\\_%'`)
  expect(rows).toHaveLength(14)
  for (const { n, t } of rows) {
    const args = t.map((x) => ({ uuid: b, text: 'x', integer: 0, boolean: false })[x])
    await expect(rpc(a, n, ...args), n).rejects.toThrow('not an admin')
    await expect(rpc(null, n, ...args), n).rejects.toThrow(/permission denied/)
  }
  expect(await rpc(a, 'is_admin')).toBe(false)
  expect(await rpc(boss, 'is_admin')).toBe(true)
  await expect(asUser(db, a, 'insert into private.admins values ($1)', [a])).rejects.toThrow(/permission denied/)
  await expect(asUser(db, boss, 'delete from private.admin_log')).rejects.toThrow(/permission denied/)
  expect((await rpc(a, 'my_groups'))[0].id).toBe(gid)
})

test('finds people by name or email, and treats % as plain text', async () => {
  const { a } = await group('find')
  await db.query('insert into push_sets values ($1, $2, now(), 12, 30)', [randomUUID(), a])
  const [p] = await rpc(boss, 'admin_people', 'FIND ann', 0)
  expect(p).toMatchObject({ id: a, email: 'find-a@example.com', reps: 12, blocked: false, admin: false })
  expect(await rpc(boss, 'admin_people', 'find-', 0)).toHaveLength(2)
  expect(await rpc(boss, 'admin_people', '%', 0)).toHaveLength(0)
  expect(await rpc(boss, 'admin_people', 'find-', 1)).toHaveLength(0)
  expect(await rpc(boss, 'admin_person', a)).toMatchObject({ groups: [{ name: 'find crew', leads: true }], sets: [{ reps: 12 }] })
  expect(await rpc(boss, 'admin_groups', 'find', 0)).toMatchObject([{ leader: 'find Ann', members: 2 }])
})

test('lets people back in, changes the leader, renames and removes', async () => {
  const g = await group('edit')
  expect((await g.bob()).days.at(-1).state).toBe('out')
  await rpc(boss, 'admin_let_back_in', g.gid, g.b, true)
  expect((await g.bob()).days.at(-1)).toMatchObject({ state: 'open', debt: 21 })
  await rpc(boss, 'admin_set_leader', g.gid, g.b)
  await rpc(boss, 'admin_rename_group', g.gid, 'New name')
  await rpc(boss, 'admin_rename_person', g.b, 'Robert')
  const now = (await rpc(g.a, 'my_groups'))[0]
  expect(now).toMatchObject({ leader: g.b, name: 'New name' })
  expect(now.members.map((m) => m.name)).toContain('Robert')
  await rpc(boss, 'admin_remove_member', g.gid, g.b)
  const after = (await rpc(g.a, 'my_groups'))[0]
  expect(after.leader).toBe(g.a)
  expect(after.code).not.toBe(now.code)
  await rpc(boss, 'admin_delete_group', g.gid)
  expect(await rpc(g.a, 'my_groups')).toEqual([])
  expect((await log()).slice(0, 6).map((l) => l.action)).toEqual(
    ['Deleted group', 'Removed from group', 'Renamed person', 'Renamed group', 'Changed leader', 'Let back in'])
})

test('blocks, unblocks and deletes people, and removes their sets', async () => {
  const { a } = await group('gone')
  const set = randomUUID()
  await db.query('insert into push_sets values ($1, $2, now(), 900, 30)', [set, a])
  await db.query('insert into auth.sessions (user_id) values ($1)', [a])
  await rpc(boss, 'admin_block', a, true)
  expect((await rpc(boss, 'admin_person', a)).blocked).toBe(true)
  expect((await db.query('select * from auth.sessions where user_id = $1', [a])).rows).toHaveLength(0)
  await rpc(boss, 'admin_block', a, false)
  expect((await rpc(boss, 'admin_person', a)).blocked).toBe(false)
  await rpc(boss, 'admin_delete_set', set)
  expect((await rpc(boss, 'admin_person', a)).reps).toBe(0)
  await rpc(boss, 'admin_delete_person', a)
  expect(await rpc(boss, 'admin_person', a)).toBeNull()
  expect((await log())[0]).toMatchObject({ action: 'Deleted person', details: { person: 'gone Ann (gone-a@example.com)' } })
})

test('an admin cannot be blocked or deleted, and failed actions are not logged', async () => {
  const before = (await log()).length
  await expect(rpc(boss, 'admin_block', boss, true)).rejects.toThrow('Admins cannot')
  await expect(rpc(boss, 'admin_delete_person', boss)).rejects.toThrow('Admins cannot')
  await expect(rpc(boss, 'admin_delete_person', randomUUID())).rejects.toThrow('no longer exists')
  await expect(rpc(boss, 'admin_rename_group', randomUUID(), 'x')).rejects.toThrow('no longer exists')
  expect(await log()).toHaveLength(before)
})
