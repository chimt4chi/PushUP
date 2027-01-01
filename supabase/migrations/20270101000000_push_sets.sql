-- One row per finished set. The phone picks the id, so re-sending a set is harmless.
create table public.push_sets (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  at timestamptz not null,
  reps integer not null check (reps between 1 and 10000),
  seconds integer not null check (seconds between 0 and 86400)
);

create index push_sets_user_at on public.push_sets (user_id, at);

alter table public.push_sets enable row level security;

-- Signed-in people can only see and change their own sets. Signed-out visitors get nothing.
revoke all on public.push_sets from anon, authenticated;
grant select, insert, update, delete on public.push_sets to authenticated;

create policy "read own sets" on public.push_sets
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "add own sets" on public.push_sets
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "change own sets" on public.push_sets
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "delete own sets" on public.push_sets
  for delete to authenticated using ((select auth.uid()) = user_id);
