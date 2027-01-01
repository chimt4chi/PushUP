import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { asUser, createDb } from './db.mjs'

let db, boss, ann
const send = (uid, message, reply = null) => asUser(db, uid, 'select public.send_feedback($1, $2)', [message, reply])
const list = async (search = '') => (await asUser(db, boss, 'select public.admin_feedback($1, 0) as r', [search])).rows[0].r
beforeAll(async () => {
  db = await createDb()
  ;[boss, ann] = [randomUUID(), randomUUID()]
  await db.query(`insert into auth.users values ($1, 'boss@example.com'), ($2, 'ann@example.com')`, [boss, ann])
  await db.query('insert into private.admins values ($1)', [boss])
}, 30000)
afterAll(() => db.close())

test('feedback from the app and the website reaches admins only', async () => {
  await send(ann, '  Voice is too quiet  ', 'someone-else@example.com')
  await send(null, 'Love it', 'visitor@example.com')
  await send(null, 'No reply needed', '')
  expect(await list('quiet')).toMatchObject([{ message: 'Voice is too quiet', user_id: ann, email: 'ann@example.com' }])
  expect(await list('visitor@')).toMatchObject([{ message: 'Love it', user_id: null }])
  expect(await list('no reply')).toMatchObject([{ email: null }])
  for (const uid of [ann, null]) await expect(asUser(db, uid, 'select * from private.feedback')).rejects.toThrow(/permission denied/)
})

test('refuses empty or long messages and bad addresses', async () => {
  for (const m of ['   ', null, 'x'.repeat(2001)]) await expect(send(ann, m)).rejects.toThrow('Write a message')
  await expect(send(null, 'hi', 'not an email')).rejects.toThrow('Check the email')
})

test('admins can delete it, and it goes with the account', async () => {
  const [{ id }] = await list('Love it')
  await asUser(db, boss, 'select public.admin_delete_feedback($1)', [id])
  expect(await list('Love it')).toEqual([])
  const { rows } = await db.query('select action, details from private.admin_log')
  expect(rows).toEqual([{ action: 'Deleted feedback', details: { from: 'visitor@example.com' } }])
  await db.query('delete from auth.users where id = $1', [ann])
  expect(await list('quiet')).toEqual([])
})

test('limits how much can be sent in a day', async () => {
  for (let i = 0; i < 20; i++) await send(boss, `message ${i}`)
  await expect(send(boss, 'one more')).rejects.toThrow('Too much feedback')
  await send(null, 'others still can')
  await db.query(`update private.feedback set at = at - interval '25 hours'`)
  await send(boss, 'the next day')
})
