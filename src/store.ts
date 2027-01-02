import { Preferences } from '@capacitor/preferences'

export interface Session { id: string; at: number; reps: number; seconds: number }
export interface Settings { goal: number; depth: 100 | 90; voice: boolean; camera: 'user' | 'environment'; theme: 'auto' | 'light' | 'dark'
  /** Whether this phone's owner has been asked about reminders. */
  asked: boolean
  remind: boolean
  /** HH:MM */
  remindAt: string
  /** Notify when today's push-ups are done. */
  cheer: boolean }

export const DEFAULTS: Settings = { goal: 50, depth: 100, voice: true, camera: 'user', theme: 'auto', asked: false, remind: false, remindAt: '18:00', cheer: false }

async function load<T>(key: string, fallback: T): Promise<T> {
  const { value } = await Preferences.get({ key })
  if (!value) return fallback
  try {
    return JSON.parse(value) as T
  } catch {
    return fallback
  }
}

/** Everything this phone knows about one account's sets, including changes the server hasn't seen. */
export interface Vault { sessions: Session[]; unsent: string[]; deleted: string[] }

const byTime = (a: Session, b: Session) => a.at - b.at

export const saveVault = (uid: string, v: Vault) => Preferences.set({ key: `sets:${uid}`, value: JSON.stringify(v) })

export async function loadVault(uid: string): Promise<Vault> {
  const v = await load<Vault>(`sets:${uid}`, { sessions: [], unsent: [], deleted: [] })
  // Sets recorded before accounts existed go to the first account that signs in.
  const old = await load<Session[]>('sessions', [])
  if (old.length > 0) {
    const known = new Set(v.sessions.map((s) => s.id))
    const fresh = old.filter((s) => !known.has(s.id))
    v.sessions = [...v.sessions, ...fresh].sort(byTime)
    v.unsent.push(...fresh.map((s) => s.id))
    await saveVault(uid, v)
  }
  await Preferences.remove({ key: 'sessions' })
  return v
}

/** Removes what this phone keeps about a deleted account. */
export async function forget(uid: string) {
  for (const key of [`sets:${uid}`, `groups:${uid}`]) await Preferences.remove({ key })
}

export function addSet(v: Vault, s: Session) {
  v.sessions.push(s)
  v.unsent.push(s.id)
}

export function removeSet(v: Vault, id: string) {
  v.sessions = v.sessions.filter((s) => s.id !== id)
  v.unsent = v.unsent.filter((x) => x !== id)
  v.deleted.push(id)
}

/** The server's list wins, except for changes made here that it has not received yet. */
export function merge(v: Vault, server: Session[]) {
  const unsent = new Set(v.unsent)
  const deleted = new Set(v.deleted)
  const have = new Set(server.map((s) => s.id))
  v.sessions = [
    ...server.filter((s) => !deleted.has(s.id)),
    ...v.sessions.filter((s) => unsent.has(s.id) && !have.has(s.id)),
  ].sort(byTime)
}
export async function loadSettings(): Promise<Settings> {
  const s = { ...DEFAULTS, ...(await load<Partial<Settings>>('settings', {})) }
  // There used to be an easy setting, 110, that let half push-ups count.
  return { ...s, depth: s.depth === 90 ? 90 : 100 }
}
export const saveSettings = (s: Settings) => Preferences.set({ key: 'settings', value: JSON.stringify(s) })

/** Local calendar day, so a late-night set lands on the right date. */
export function dayKey(t: number | Date): string {
  const d = new Date(t)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function daysAgo(now: number, n: number): Date {
  const d = new Date(now)
  d.setHours(12, 0, 0, 0)
  d.setDate(d.getDate() - n)
  return d
}

export function repsByDay(sessions: Session[]): Map<string, number> {
  const m = new Map<string, number>()
  for (const s of sessions) m.set(dayKey(s.at), (m.get(dayKey(s.at)) ?? 0) + s.reps)
  return m
}

/** Consecutive days with push-ups. Today not being done yet does not break it. */
export function streak(sessions: Session[], now: number): number {
  const days = repsByDay(sessions)
  let n = 0
  for (let i = days.get(dayKey(now)) ? 0 : 1; days.get(dayKey(daysAgo(now, i))); i++) n++
  return n
}

export function lastSevenDays(sessions: Session[], now: number) {
  const days = repsByDay(sessions)
  return Array.from({ length: 7 }, (_, i) => {
    const date = daysAgo(now, 6 - i)
    return { date, reps: days.get(dayKey(date)) ?? 0 }
  })
}
