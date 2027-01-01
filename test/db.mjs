// A real Postgres (in-process) with just enough of Supabase's setup to run our migrations.
import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'

/** `before` stops ahead of that migration, to test it on existing data. */
export async function createDb(before = '~') {
  const db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth;
    create table auth.users (id uuid primary key, email text unique, created_at timestamptz default now(), last_sign_in_at timestamptz, banned_until timestamptz);
    create table auth.sessions (id uuid primary key default gen_random_uuid(), user_id uuid references auth.users on delete cascade);
    create function auth.uid() returns uuid language sql stable as
      $$ select (nullif(current_setting('request.jwt.claims', true), '')::json ->> 'sub')::uuid $$;
    grant usage on schema auth, public to anon, authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated;`)
  await migrate(db, '', before)
  return db
}

export async function migrate(db, from = '', before = '~') {
  const dir = new URL('../supabase/migrations/', import.meta.url)
  for (const f of readdirSync(dir).sort()) if (f >= from && f < before) await db.exec(readFileSync(new URL(f, dir), 'utf8'))
}

/** Runs a query the way Supabase's API would for this user (null = signed out). */
export const asUser = (db, uid, sql, params = []) =>
  db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [uid ? JSON.stringify({ sub: uid }) : ''])
    await tx.exec(`set local role ${uid ? 'authenticated' : 'anon'}`)
    return tx.query(sql, params)
  })
