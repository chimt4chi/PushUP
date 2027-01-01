import type { SupabaseClient } from '@supabase/supabase-js'
import { merge, type Session, type Vault } from './store'

const PAGE = 500
interface Row { id: string; at: string; reps: number; seconds: number }

/**
 * Sends local changes, then fetches the account's sets. Safe to repeat or interrupt:
 * a change only leaves the queue once the server has accepted it.
 * Sets added or deleted while this runs stay queued for the next run.
 */
export async function sync(db: SupabaseClient, uid: string, v: Vault): Promise<void> {
  const { data } = await db.auth.getSession()
  if (data.session?.user.id !== uid) throw new Error('No session for this account')

  const sending = v.sessions.filter((s) => v.unsent.includes(s.id))
  for (let i = 0; i < sending.length; i += PAGE) {
    const part = sending.slice(i, i + PAGE)
    const rows = part.map((s) => ({ id: s.id, at: new Date(s.at).toISOString(), reps: s.reps, seconds: s.seconds }))
    const { error } = await db.from('push_sets').upsert(rows)
    if (error) throw error
    const sent = new Set(part.map((s) => s.id))
    v.unsent = v.unsent.filter((id) => !sent.has(id))
  }

  const removing = [...v.deleted]
  for (let i = 0; i < removing.length; i += 100) {
    const { error } = await db.from('push_sets').delete().in('id', removing.slice(i, i + 100))
    if (error) throw error
  }

  const server: Session[] = []
  for (let from = 0; ; from += PAGE) {
    const { data: rows, error } = await db
      .from('push_sets').select('id,at,reps,seconds').order('at').order('id').range(from, from + PAGE - 1)
    if (error) throw error
    server.push(...(rows as Row[]).map((r) => ({ ...r, at: Date.parse(r.at) })))
    if (rows.length < PAGE) break
  }
  merge(v, server)
  v.deleted = v.deleted.filter((id) => !removing.includes(id))
}
