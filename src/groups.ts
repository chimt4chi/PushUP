import type { SupabaseClient } from '@supabase/supabase-js'
import { Preferences } from '@capacitor/preferences'
import { dayKey } from './store'

/** done; open = today, not finished; missed; out = waiting for the leader. The rules live in the database. */
export type DayState = 'done' | 'open' | 'missed' | 'out'
export interface Day { day: string; target: number; debt: number; done: number; state: DayState }
export interface Member { id: string; name: string; joined: string; total: number; run: number; missed: number; days: Day[] }
export interface Group { id: string; name: string; code: string; leader: string; start: number; members: Member[] }
/** What the phone last heard from the server. */
export interface Board { groups: Group[]; name: string; at: number }

const key = (uid: string) => `groups:${uid}`

export async function loadBoard(uid: string): Promise<Board | null> {
  const { value } = await Preferences.get({ key: key(uid) })
  return value ? (JSON.parse(value) as Board) : null
}

export async function call<T = void>(db: SupabaseClient, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await db.rpc(fn, args)
  if (!error) return data as T
  console.warn(fn, error)
  if (error.code === 'P0001') throw new Error(error.message) // written for people, in the migration
  if (error.code === 'PGRST202') throw new Error('Groups are not switched on yet. Run the groups migration in Supabase.')
  if (!error.code) throw new Error('Cannot reach the server. Check your internet connection.')
  throw new Error('Something went wrong. Try again.')
}

export async function fetchBoard(db: SupabaseClient, uid: string): Promise<Board> {
  const { data } = await db.auth.getSession()
  if (data.session?.user.id !== uid) throw new Error('Sign in again to see your groups.')
  const [groups, name] = await Promise.all([call<Group[]>(db, 'my_groups'), call<string | null>(db, 'my_name')])
  const board = { groups, name: name ?? '', at: Date.now() }
  await Preferences.set({ key: key(uid), value: JSON.stringify(board) })
  return board
}

export const latest = (m: Member) => m.days[m.days.length - 1]
export const due = (d: Day) => d.target + d.debt
export const left = (d: Day) => Math.max(0, due(d) - d.done)

/** Counts push-ups on this phone that the server hasn't seen yet towards today. */
export function withLocal(groups: Group[], uid: string, repsToday: number, now = Date.now()): Group[] {
  return groups.map((g) => ({
    ...g,
    members: g.members.map((m) => {
      const d = latest(m)
      if (m.id !== uid || d.day !== dayKey(now) || repsToday <= d.done) return m
      const today = { ...d, done: repsToday }
      if (today.state === 'open' && left(today) === 0) today.state = 'done'
      return { ...m, total: m.total + repsToday - d.done, days: [...m.days.slice(0, -1), today] }
    }),
  }))
}

/** From yesterday or earlier, so today's target isn't known yet. */
export const outdated = (b: Board, now = Date.now()) => dayKey(b.at) !== dayKey(now)
export const waiting = (g: Group) => g.members.filter((m) => latest(m).state === 'out')
export const codeText = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`
