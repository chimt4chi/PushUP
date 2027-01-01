-- Group challenges. Everyone starts on their own day 1 and does one more push-up each day.
--   * Miss a day, or part of it: what is left is added to the next day.
--   * Miss again while owing: out, until the leader lets you back in, with the debt cleared or kept.
-- Status is always worked out from push_sets, so a set that syncs late still counts for its day.
-- The tables are closed. The app can only use the functions at the end of this file.

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table public.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 40),
  code text not null unique,
  leader_id uuid not null,
  start_reps integer not null check (start_reps between 1 and 500),
  created_at timestamptz not null default now()
);

create table public.group_members (
  group_id uuid not null references public.groups (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 30),
  tz text not null, -- fixed when joining, so everyone's day ends at their own midnight
  joined_on date not null,
  joined_at timestamptz not null default now(),
  left_at timestamptz, -- kept after leaving: coming back does not wipe missed days
  primary key (group_id, user_id)
);
create index group_members_user on public.group_members (user_id);

-- The leader letting someone back in, from this day on.
create table public.group_returns (
  group_id uuid not null,
  user_id uuid not null,
  day date not null,
  keep_debt boolean not null,
  allowed_by uuid not null,
  allowed_at timestamptz not null default now(),
  primary key (group_id, user_id, day),
  foreign key (group_id, user_id) references public.group_members on delete cascade
);

alter table public.groups enable row level security;
alter table public.group_members enable row level security;
alter table public.group_returns enable row level security;
revoke all on public.groups, public.group_members, public.group_returns from anon, authenticated;

-- ---------- Rules ----------

-- One row per day since joining. state: done, open (today, not finished), missed, out (waiting for the leader).
create function private.member_days(m public.group_members, start_reps integer)
returns table (day date, target integer, debt integer, done integer, state text)
language plpgsql stable set search_path = '' as $$
declare
  today date := (now() at time zone m.tz)::date;
  owed integer := 0;
  is_out boolean := false;
  kept boolean;
  r record;
begin
  for r in
    select d::date as d, coalesce(x.reps, 0) as reps
    from generate_series(m.joined_on::timestamp, today::timestamp, interval '1 day') d
    left join (
      select (s.at at time zone m.tz)::date as on_day, sum(s.reps)::integer as reps
      from public.push_sets s
      where s.user_id = m.user_id and s.at >= (m.joined_on::timestamp at time zone m.tz)
      group by 1
    ) x on x.on_day = d::date
    order by 1
  loop
    if is_out then
      select g.keep_debt into kept from public.group_returns g
      where g.group_id = m.group_id and g.user_id = m.user_id and g.day = r.d;
      if found then
        is_out := false;
        if not kept then owed := 0; end if;
      end if;
    end if;
    day := r.d;
    target := start_reps + (r.d - m.joined_on);
    debt := owed;
    done := r.reps;
    if is_out then
      state := 'out';
    elsif done >= target + debt then
      state := 'done';
      owed := 0;
    elsif r.d = today then
      state := 'open';
    else
      state := 'missed';
      is_out := owed > 0; -- second miss in a row
      owed := target + debt - done;
    end if;
    return next;
  end loop;
end $$;

create function private.new_code() returns text
language sql volatile set search_path = '' as $$
  -- No 0/O or 1/I/L, so a code can be read out loud.
  select string_agg(substr('ABCDEFGHJKMNPQRSTUVWXYZ23456789', 1 + (get_byte(b, i) % 31), 1), '')
  from (select decode(replace(gen_random_uuid()::text, '-', ''), 'hex') as b) x, unnest(array[0,1,2,3,4,5,10,11]) i
$$;

-- When the leader goes, the longest-standing member takes over. An empty group is deleted.
create function private.replace_leader(gid uuid, gone uuid) returns void
language plpgsql set search_path = '' as $$
declare heir uuid;
begin
  if not exists (select 1 from public.groups where id = gid and leader_id = gone) then return; end if;
  select user_id into heir from public.group_members
  where group_id = gid and left_at is null and user_id <> gone order by joined_at, user_id limit 1;
  if heir is null then delete from public.groups where id = gid;
  else update public.groups set leader_id = heir where id = gid;
  end if;
end $$;

-- Covers deleted accounts.
create function private.on_member_deleted() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.replace_leader(old.group_id, old.user_id);
  return null;
end $$;
create trigger member_deleted after delete on public.group_members
  for each row execute function private.on_member_deleted();

create function private.me() returns uuid language plpgsql stable set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  return auth.uid();
end $$;

create function private.must_lead(gid uuid) returns void language plpgsql stable set search_path = '' as $$
begin
  if not exists (select 1 from public.groups where id = gid and leader_id = private.me()) then
    raise exception 'Only the group leader can do that.';
  end if;
end $$;

create function private.add_me(gid uuid, my_name text, my_tz text) returns void
language plpgsql set search_path = '' as $$
declare uid uuid := private.me();
begin
  if char_length(trim(my_name)) not between 1 and 30 then raise exception 'Enter a name of up to 30 letters.'; end if;
  if (select count(*) from public.group_members where user_id = uid and left_at is null) >= 20 then
    raise exception 'You are already in 20 groups. Leave one first.';
  end if;
  insert into public.group_members (group_id, user_id, name, tz, joined_on)
  values (gid, uid, trim(my_name), my_tz, (now() at time zone my_tz)::date)
  on conflict (group_id, user_id) do update set left_at = null, name = excluded.name;
end $$;

-- ---------- What the app can call ----------

create function public.my_groups() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', g.id, 'name', g.name, 'code', g.code, 'leader', g.leader_id, 'start', g.start_reps,
    'members', (
      select jsonb_agg(jsonb_build_object(
        'id', m.user_id, 'name', m.name, 'joined', m.joined_on,
        'total', d.total, 'run', d.run, 'missed', d.missed, 'days', d.days) order by m.joined_at, m.user_id)
      from public.group_members m
      cross join lateral (
        select sum(x.done) as total,
          count(*) filter (where x.state = 'missed') as missed,
          count(*) filter (where x.state = 'done' and x.day > coalesce(x.last_miss, '-infinity')) as run,
          jsonb_agg(jsonb_build_object('day', x.day, 'target', x.target, 'debt', x.debt, 'done', x.done, 'state', x.state)
            order by x.day) filter (where x.n <= 14) as days
        from (
          select md.*, row_number() over (order by md.day desc) as n,
            max(md.day) filter (where md.state in ('missed', 'out')) over () as last_miss
          from private.member_days(m, g.start_reps) md
        ) x
      ) d
      where m.group_id = g.id and m.left_at is null
    )) order by mine.joined_at, g.id), '[]'::jsonb)
  from public.group_members mine
  join public.groups g on g.id = mine.group_id
  where mine.user_id = auth.uid() and mine.left_at is null
$$;

create function public.create_group(group_name text, start_reps integer, my_name text, my_tz text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare gid uuid;
begin
  if char_length(trim(group_name)) not between 1 and 40 then raise exception 'Enter a group name of up to 40 letters.'; end if;
  if create_group.start_reps not between 1 and 500 then raise exception 'Start with 1 to 500 push-ups.'; end if;
  insert into public.groups (name, code, leader_id, start_reps)
  values (trim(group_name), private.new_code(), private.me(), create_group.start_reps) returning id into gid;
  perform private.add_me(gid, my_name, my_tz);
  return gid;
end $$;

create function public.join_group(invite_code text, my_name text, my_tz text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare gid uuid;
begin
  perform private.me();
  select id into gid from public.groups
  where code = upper(regexp_replace(invite_code, '[^a-zA-Z0-9]', '', 'g')) for update;
  if gid is null then raise exception 'No group has that code. Check it with whoever invited you.'; end if;
  if exists (select 1 from public.group_members where group_id = gid and user_id = auth.uid() and left_at is null) then
    return gid;
  end if;
  if (select count(*) from public.group_members where group_id = gid and left_at is null) >= 50 then
    raise exception 'That group is full.';
  end if;
  perform private.add_me(gid, my_name, my_tz);
  return gid;
end $$;

create function public.leave_group(gid uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.group_members set left_at = now() where group_id = gid and user_id = private.me() and left_at is null;
  if found then perform private.replace_leader(gid, auth.uid()); end if;
end $$;

-- Changes the invite code too, so the person can't come straight back.
create function public.remove_member(gid uuid, member uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.must_lead(gid);
  if member = auth.uid() then raise exception 'Use Leave group instead.'; end if;
  delete from public.group_members where group_id = gid and user_id = member;
  update public.groups set code = private.new_code() where id = gid;
end $$;

create function public.let_back_in(gid uuid, member uuid, keep_debt boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare m public.group_members; last record;
begin
  perform private.must_lead(gid);
  select * into m from public.group_members where group_id = gid and user_id = member and left_at is null for update;
  if not found then raise exception 'That person is no longer in the group.'; end if;
  select d.day, d.state into last
  from private.member_days(m, (select g.start_reps from public.groups g where g.id = gid)) d order by d.day desc limit 1;
  if last.state <> 'out' then raise exception 'That person is already back in.'; end if;
  insert into public.group_returns (group_id, user_id, day, keep_debt, allowed_by)
  values (gid, member, last.day, let_back_in.keep_debt, auth.uid());
end $$;

revoke all on all functions in schema private from public, anon, authenticated;
revoke all on function public.my_groups(), public.create_group(text, integer, text, text), public.join_group(text, text, text),
  public.leave_group(uuid), public.remove_member(uuid, uuid), public.let_back_in(uuid, uuid, boolean) from public, anon;
grant execute on function public.my_groups(), public.create_group(text, integer, text, text), public.join_group(text, text, text),
  public.leave_group(uuid), public.remove_member(uuid, uuid), public.let_back_in(uuid, uuid, boolean) to authenticated;
