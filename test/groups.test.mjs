import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { asUser, createDb, migrate } from './db.mjs'

let db
beforeAll(async () => { db = await createDb() }, 30000)
afterAll(() => db.close())

const TZ = 'Asia/Kolkata'
const user = async () => {
  const id = randomUUID()
  await db.query('insert into auth.users values ($1, $2)', [id, `${id}@example.com`])
  return id
}
const rpc = async (uid, fn, ...args) =>
  (await asUser(db, uid, `select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(',')}) as r`, args)).rows[0].r
const groups = (uid) => rpc(uid, 'my_groups')
const code = async (uid) => (await groups(uid))[0].code

/** A leader and a member who joined `ago` days ago. `reps` are the member's push-ups from the first day on. */
async function challenge(ago, reps = [], start = 10) {
  const [leader, member] = [await user(), await user()]
  const gid = await rpc(leader, 'create_group', 'Crew', start, 'Lee', TZ)
  await rpc(member, 'join_group', await code(leader), 'Mo', TZ)
  await db.query('update group_members set joined_on = joined_on - $1::int where group_id = $2 and user_id = $3', [ago, gid, member])
  for (const [i, n] of reps.entries()) if (n) await push(member, ago - i, n)
  const me = async (viewer = leader) => (await groups(viewer))[0].members.find((m) => m.id === member)
  return { leader, member, gid, me, today: async () => (await me()).days.at(-1), states: async () => (await me()).days.map((d) => d.state).join(' ') }
}
/** Noon in the member's time zone, `ago` days before today. */
const push = (uid, ago, reps, tz = TZ) =>
  db.query(`insert into push_sets values ($1, $2, (((now() at time zone $3)::date - $4::int) + time '12:00') at time zone $3, $5, 30)`, [randomUUID(), uid, tz, ago, reps])

test('the target goes up by one a day, from each person\'s own first day', async () => {
  const c = await challenge(3, [10, 11, 12])
  expect((await c.me()).days.map((d) => d.target)).toEqual([10, 11, 12, 13])
  expect(await c.states()).toBe('done done done open')
  expect((await groups(c.member))[0].members.find((m) => m.id === c.leader).days.map((d) => d.target)).toEqual([10])
  await push(c.member, 0, 13)
  expect(await c.states()).toBe('done done done done')
  expect(await c.me()).toMatchObject({ run: 4, total: 46, missed: 0 })
})

test('a missed day is added to the next, and clearing it keeps you in', async () => {
  const c = await challenge(2, [0, 21])
  expect((await c.me()).days[1]).toMatchObject({ target: 11, debt: 10, done: 21, state: 'done' })
  expect(await c.today()).toMatchObject({ target: 12, debt: 0, state: 'open' })
})

test('only the missing part of a day is owed', async () => {
  const c = await challenge(1, [7])
  expect(await c.today()).toMatchObject({ target: 11, debt: 3, done: 0, state: 'open' })
  await push(c.member, 0, 13)
  expect((await c.today()).state).toBe('open')
  await push(c.member, 0, 1)
  expect((await c.today()).state).toBe('done')
})

test('extra push-ups do not count towards another day', async () => {
  const c = await challenge(1, [100])
  expect(await c.today()).toMatchObject({ debt: 0, done: 0, state: 'open' })
})

test('missing again while owing puts you out, and push-ups alone do not bring you back', async () => {
  const c = await challenge(3, [0, 20, 500]) // day 2 needed 21
  expect(await c.states()).toBe('missed missed out out')
  expect((await c.today()).debt).toBe(1)
  await push(c.member, 0, 500)
  expect((await c.today()).state).toBe('out')
})

test('the leader lets someone back in with the debt cleared', async () => {
  const c = await challenge(2)
  expect(await c.today()).toMatchObject({ state: 'out', debt: 21 })
  await rpc(c.leader, 'let_back_in', c.gid, c.member, false)
  expect(await c.today()).toMatchObject({ state: 'open', target: 12, debt: 0 })
  expect((await c.me()).missed).toBe(2)
  await expect(rpc(c.leader, 'let_back_in', c.gid, c.member, false)).rejects.toThrow('already back')
})

test('or still owing it, and then missing once more puts them out again', async () => {
  const c = await challenge(3)
  await db.query(`insert into group_returns select group_id, user_id, joined_on + 2, true, $1 from group_members where user_id = $2`, [c.leader, c.member])
  const days = (await c.me()).days
  expect(days[2]).toMatchObject({ target: 12, debt: 21, state: 'missed' })
  expect(days[3]).toMatchObject({ debt: 33, state: 'out' })
})

test('a set that syncs late still counts for its day', async () => {
  const c = await challenge(2)
  expect((await c.today()).state).toBe('out')
  await push(c.member, 2, 10)
  expect(await c.today()).toMatchObject({ state: 'open', debt: 11 })
})

test('days end at midnight where the member lives', async () => {
  const [a, b] = [await user(), await user()]
  const gid = await rpc(a, 'create_group', 'World', 5, 'A', 'Pacific/Kiritimati')
  await rpc(b, 'join_group', await code(a), 'B', 'Pacific/Pago_Pago')
  const { rows } = await db.query('select user_id, joined_on::text as d from group_members where group_id = $1', [gid])
  const day = (u) => Date.parse(rows.find((r) => r.user_id === u).d)
  expect(day(a)).toBeGreaterThan(day(b)) // 25 hours apart
})

test('only the leader can let people in or remove them', async () => {
  const c = await challenge(2)
  const outsider = await user()
  for (const who of [c.member, outsider]) {
    await expect(rpc(who, 'let_back_in', c.gid, c.member, false)).rejects.toThrow('Only the group leader')
    await expect(rpc(who, 'remove_member', c.gid, c.leader)).rejects.toThrow('Only the group leader')
  }
  expect((await c.today()).state).toBe('out')
  expect(await groups(outsider)).toEqual([])
})

test('the tables and inner functions are closed, and so is everything when signed out', async () => {
  const c = await challenge(0)
  for (const t of ['groups', 'group_members', 'group_returns', 'profiles'])
    for (const u of [c.leader, null]) await expect(asUser(db, u, `select * from ${t}`)).rejects.toThrow(/permission denied/)
  await expect(asUser(db, c.leader, 'select private.new_code()')).rejects.toThrow(/permission denied/)
  await expect(asUser(db, c.leader, `select private.replace_leader($1, $2)`, [c.gid, c.leader])).rejects.toThrow(/permission denied/)
  for (const [fn, ...args] of [['my_groups'], ['my_name'], ['set_name', 'X']]) await expect(rpc(null, fn, ...args)).rejects.toThrow(/permission denied/)
  expect(JSON.stringify(await groups(c.member))).not.toContain('@example.com')
})

test('leaving and rejoining does not wipe missed days', async () => {
  const c = await challenge(2)
  const invite = await code(c.leader)
  await rpc(c.member, 'leave_group', c.gid)
  expect(await c.me()).toBeUndefined()
  await rpc(c.member, 'join_group', ` ${invite.slice(0, 4).toLowerCase()}-${invite.slice(4)}`, 'Mo', TZ)
  expect((await c.today()).state).toBe('out')
})

test('a removed person needs the new code, and starts over', async () => {
  const c = await challenge(2)
  const old = await code(c.leader)
  await rpc(c.leader, 'remove_member', c.gid, c.member)
  await expect(rpc(c.member, 'join_group', old, 'Mo', TZ)).rejects.toThrow('No group has that code')
  await rpc(c.member, 'join_group', await code(c.leader), 'Mo', TZ)
  expect((await c.me()).days).toHaveLength(1)
})

test('leadership passes on when the leader leaves or deletes their account', async () => {
  const c = await challenge(0)
  await rpc(c.leader, 'leave_group', c.gid)
  expect((await groups(c.member))[0].leader).toBe(c.member)
  await db.query('delete from auth.users where id = $1', [c.member])
  expect((await db.query('select * from groups where id = $1', [c.gid])).rows).toHaveLength(0)
  const d = await challenge(0)
  await db.query('delete from auth.users where id = $1', [d.leader])
  expect((await groups(d.member))[0].leader).toBe(d.member)
})

test('one name is shown in every group, and a new one replaces it everywhere', async () => {
  const c = await challenge(0)
  await rpc(c.member, 'create_group', 'Second', 5, 'Mo', TZ)
  const names = async () => (await groups(c.member)).map((g) => g.members.find((m) => m.id === c.member).name)
  expect(await names()).toEqual(['Mo', 'Mo'])
  await rpc(c.member, 'set_name', '  Mona ')
  expect(await names()).toEqual(['Mona', 'Mona'])
  expect((await c.me()).name).toBe('Mona')
  expect(await rpc(c.member, 'my_name')).toBe('Mona')
  expect(await rpc(c.leader, 'my_name')).toBe('Lee')
  for (const bad of ['  ', 'x'.repeat(31), null]) await expect(rpc(c.member, 'set_name', bad)).rejects.toThrow('Enter a name')
  expect(await rpc(await user(), 'my_name')).toBeNull()
})

test('names already in use are carried over when profiles are added', async () => {
  const old = await createDb('20270103')
  const [a, b] = [randomUUID(), randomUUID()]
  for (const u of [a, b]) await old.query('insert into auth.users values ($1, $2)', [u, u])
  const as = async (u, sql, p = []) => (await asUser(old, u, sql, p)).rows[0].r
  await as(a, `select create_group('One', 10, 'Ana', 'UTC') as r`)
  await as(a, `select create_group('Two', 20, 'Ana Maria', 'UTC') as r`)
  const one = (await as(a, 'select my_groups() as r')).find((g) => g.name === 'One')
  await as(b, 'select join_group($1, $2, $3) as r', [one.code, 'Ben', 'UTC'])
  await old.query(`update group_members set joined_on = joined_on - 2, joined_at = joined_at - interval '2 days' where group_id = $1`, [one.id])
  const before = (await as(a, 'select my_groups() as r')).find((g) => g.name === 'One')
  await migrate(old, '20270103')
  const after = (await as(a, 'select my_groups() as r')).find((g) => g.name === 'One')
  expect(after.members.map((m) => m.name).sort()).toEqual(['Ana Maria', 'Ben'])
  const rest = (g) => ({ ...g, members: g.members.map(({ name, ...m }) => m) })
  expect(rest(after)).toEqual(rest(before))
  expect(after.members[0].days.at(-1).state).toBe('out')
  await as(a, 'select let_back_in($1, $2, false) as r', [one.id, b])
  await old.close()
}, 30000)

test('bad input is refused with a clear message', async () => {
  const u = await user()
  await expect(rpc(u, 'create_group', '  ', 5, 'A', TZ)).rejects.toThrow('group name')
  await expect(rpc(u, 'create_group', 'G', 0, 'A', TZ)).rejects.toThrow('1 to 500')
  await expect(rpc(u, 'create_group', 'G', 5, '', TZ)).rejects.toThrow('Enter a name')
  await expect(rpc(u, 'create_group', 'G', 5, 'A', 'Mars/Base')).rejects.toThrow()
  await expect(rpc(u, 'join_group', 'nope', 'A', TZ)).rejects.toThrow('No group')
  expect(await groups(u)).toEqual([])
})

test('a full group of 50, a year in, still loads quickly', async () => {
  const c = await challenge(365)
  for (let i = 0; i < 48; i++) await rpc(await user(), 'join_group', await code(c.leader), `P${i}`, TZ)
  await db.query('update group_members set joined_on = joined_on - 365 where group_id = $1 and user_id <> $2', [c.gid, c.member])
  const t = performance.now()
  const [g] = await groups(c.leader)
  expect(g.members).toHaveLength(50)
  expect(g.members[5].days).toHaveLength(14)
  expect(performance.now() - t).toBeLessThan(3000)
  await expect(rpc(await user(), 'join_group', g.code, 'Late', TZ)).rejects.toThrow('full')
}, 30000)
