-- Admin page. Every function here checks private.admins first, so the page itself holds no power.
-- Nobody is an admin until you add yourself in the SQL Editor - see docs/admin.md.
begin;

create table private.admins (
  user_id uuid primary key references auth.users (id) on delete cascade
);
create table private.admin_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  admin_id uuid not null,
  action text not null,
  details jsonb not null
);
alter table private.admins enable row level security;
alter table private.admin_log enable row level security;
revoke all on private.admins, private.admin_log from public, anon, authenticated;

create function private.must_admin() returns void language plpgsql stable set search_path = '' as $$
begin
  if not exists (select 1 from private.admins where user_id = private.me()) then
    raise exception 'This account is not an admin.';
  end if;
end $$;

create function private.note(action text, details jsonb) returns void language sql set search_path = '' as $$
  insert into private.admin_log (admin_id, action, details) values (auth.uid(), action, details)
$$;

create function private.label(uid uuid) returns text language sql stable set search_path = '' as $$
  select coalesce((select name || ' (' || u.email || ')' from public.profiles where user_id = uid), u.email)
  from auth.users u where u.id = uid
$$;

-- ---------- Shared with the app ----------

create function private.group_json(g public.groups) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', g.id, 'name', g.name, 'code', g.code, 'leader', g.leader_id, 'start', g.start_reps,
    'members', (
      select jsonb_agg(jsonb_build_object(
        'id', m.user_id, 'name', p.name, 'joined', m.joined_on,
        'total', d.total, 'run', d.run, 'missed', d.missed, 'days', d.days) order by m.joined_at, m.user_id)
      from public.group_members m
      join public.profiles p on p.user_id = m.user_id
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
    ))
$$;

create or replace function public.my_groups() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(private.group_json(g) order by mine.joined_at, g.id), '[]'::jsonb)
  from public.group_members mine
  join public.groups g on g.id = mine.group_id
  where mine.user_id = auth.uid() and mine.left_at is null
$$;

create function private.allow_back(gid uuid, member uuid, keep_debt boolean) returns void
language plpgsql set search_path = '' as $$
declare m public.group_members; last record;
begin
  select * into m from public.group_members where group_id = gid and user_id = member and left_at is null for update;
  if not found then raise exception 'That person is no longer in the group.'; end if;
  select d.day, d.state into last
  from private.member_days(m, (select g.start_reps from public.groups g where g.id = gid)) d order by d.day desc limit 1;
  if last.state <> 'out' then raise exception 'That person is already back in.'; end if;
  insert into public.group_returns (group_id, user_id, day, keep_debt, allowed_by)
  values (gid, member, last.day, allow_back.keep_debt, auth.uid());
end $$;

create or replace function public.let_back_in(gid uuid, member uuid, keep_debt boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.must_lead(gid);
  perform private.allow_back(gid, member, keep_debt);
end $$;

-- ---------- Reading ----------

create function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.admins where user_id = auth.uid())
$$;

create function public.admin_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.must_admin();
  return jsonb_build_object(
    'people', (select count(*) from auth.users),
    'new_week', (select count(*) from auth.users where created_at > now() - interval '7 days'),
    'active_day', (select count(distinct user_id) from public.push_sets where at > now() - interval '24 hours'),
    'active_week', (select count(distinct user_id) from public.push_sets where at > now() - interval '7 days'),
    'reps_day', (select coalesce(sum(reps), 0) from public.push_sets where at > now() - interval '24 hours'),
    'groups', (select count(*) from public.groups),
    'log', (select coalesce(jsonb_agg(l order by l.id desc), '[]'::jsonb) from (
      select id, at, private.label(admin_id) as who, action, details from private.admin_log order by id desc limit 100) l));
end $$;

-- 50 at a time, newest first.
create function public.admin_people(search text, page integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.must_admin();
  return (select coalesce(jsonb_agg(x order by x.created_at desc, x.id), '[]'::jsonb) from (
    select u.id, u.email, p.name, u.created_at, coalesce(u.banned_until > now(), false) as blocked,
      exists (select 1 from private.admins a where a.user_id = u.id) as admin,
      (select coalesce(sum(s.reps), 0) from public.push_sets s where s.user_id = u.id) as reps,
      (select max(s.at) from public.push_sets s where s.user_id = u.id) as last_set
    from auth.users u left join public.profiles p on p.user_id = u.id
    where trim(search) = '' or strpos(lower(u.email), lower(trim(search))) > 0 or strpos(lower(p.name), lower(trim(search))) > 0
    order by u.created_at desc, u.id limit 50 offset 50 * greatest(page, 0)) x);
end $$;

create function public.admin_person(uid uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.must_admin();
  return (select jsonb_build_object(
    'id', u.id, 'email', u.email, 'name', p.name, 'created_at', u.created_at, 'last_sign_in_at', u.last_sign_in_at,
    'blocked', coalesce(u.banned_until > now(), false),
    'admin', exists (select 1 from private.admins a where a.user_id = u.id),
    'reps', (select coalesce(sum(reps), 0) from public.push_sets where user_id = uid),
    'groups', (select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'leads', g.leader_id = uid) order by m.joined_at), '[]'::jsonb)
      from public.group_members m join public.groups g on g.id = m.group_id where m.user_id = uid and m.left_at is null),
    'sets', (select coalesce(jsonb_agg(s order by s.at desc), '[]'::jsonb) from (
      select id, at, reps, seconds from public.push_sets where user_id = uid order by at desc limit 100) s))
  from auth.users u left join public.profiles p on p.user_id = u.id where u.id = uid);
end $$;

create function public.admin_groups(search text, page integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.must_admin();
  return (select coalesce(jsonb_agg(x order by x.created_at desc, x.id), '[]'::jsonb) from (
    select g.id, g.name, g.code, g.created_at, p.name as leader,
      (select count(*) from public.group_members m where m.group_id = g.id and m.left_at is null) as members
    from public.groups g left join public.profiles p on p.user_id = g.leader_id
    where trim(search) = '' or strpos(lower(g.name), lower(trim(search))) > 0
      or g.code = upper(regexp_replace(search, '[^a-zA-Z0-9]', '', 'g'))
    order by g.created_at desc, g.id limit 50 offset 50 * greatest(page, 0)) x);
end $$;

create function public.admin_group(gid uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.must_admin();
  return (select private.group_json(g) from public.groups g where g.id = gid);
end $$;

-- ---------- Changing. Each one is written to the log. ----------

create function public.admin_rename_person(uid uuid, new_name text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.must_admin();
  if coalesce(char_length(trim(new_name)), 0) not between 1 and 30 then raise exception 'Enter a name of up to 30 letters.'; end if;
  perform private.note('Renamed person', jsonb_build_object('person', private.label(uid), 'to', trim(new_name)));
  insert into public.profiles (user_id, name) values (uid, trim(new_name))
  on conflict (user_id) do update set name = excluded.name;
end $$;

-- A blocked person is signed out within the hour, when their current access runs out.
create function public.admin_block(uid uuid, blocked boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.must_admin();
  if exists (select 1 from private.admins where user_id = uid) then raise exception 'Admins cannot be blocked here.'; end if;
  update auth.users set banned_until = case when blocked then now() + interval '100 years' end where id = uid;
  if not found then raise exception 'That person no longer exists.'; end if;
  if blocked then delete from auth.sessions where user_id = uid; end if;
  perform private.note(case when blocked then 'Blocked person' else 'Unblocked person' end, jsonb_build_object('person', private.label(uid)));
end $$;

create function public.admin_delete_person(uid uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.must_admin();
  if exists (select 1 from private.admins where user_id = uid) then raise exception 'Admins cannot be deleted here.'; end if;
  perform private.note('Deleted person', jsonb_build_object('person', private.label(uid)));
  delete from auth.users where id = uid;
  if not found then raise exception 'That person no longer exists.'; end if;
end $$;

create function public.admin_delete_set(set_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.push_sets;
begin
  perform private.must_admin();
  delete from public.push_sets where id = set_id returning * into s;
  if s.id is null then raise exception 'That set no longer exists.'; end if;
  perform private.note('Deleted set', jsonb_build_object('person', private.label(s.user_id), 'reps', s.reps, 'done', s.at));
end $$;

create function private.group_label(gid uuid) returns text language plpgsql stable set search_path = '' as $$
declare n text;
begin
  select name || ' (' || code || ')' into n from public.groups where id = gid;
  if n is null then raise exception 'That group no longer exists.'; end if;
  return n;
end $$;

create function public.admin_let_back_in(gid uuid, member uuid, keep_debt boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.must_admin();
  perform private.allow_back(gid, member, keep_debt);
  perform private.note('Let back in', jsonb_build_object('group', private.group_label(gid), 'person', private.label(member), 'still owes', keep_debt));
end $$;

create function public.admin_remove_member(gid uuid, member uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.must_admin();
  perform private.note('Removed from group', jsonb_build_object('group', private.group_label(gid), 'person', private.label(member)));
  delete from public.group_members where group_id = gid and user_id = member; -- hands over leadership if needed
  if not found then raise exception 'That person is no longer in the group.'; end if;
  update public.groups set code = private.new_code() where id = gid;
end $$;

create function public.admin_set_leader(gid uuid, member uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.must_admin();
  if not exists (select 1 from public.group_members where group_id = gid and user_id = member and left_at is null) then
    raise exception 'That person is no longer in the group.';
  end if;
  update public.groups set leader_id = member where id = gid;
  perform private.note('Changed leader', jsonb_build_object('group', private.group_label(gid), 'person', private.label(member)));
end $$;

create function public.admin_rename_group(gid uuid, new_name text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.must_admin();
  if coalesce(char_length(trim(new_name)), 0) not between 1 and 40 then raise exception 'Enter a group name of up to 40 letters.'; end if;
  perform private.note('Renamed group', jsonb_build_object('group', private.group_label(gid), 'to', trim(new_name)));
  update public.groups set name = trim(new_name) where id = gid;
end $$;

create function public.admin_delete_group(gid uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.must_admin();
  perform private.note('Deleted group', jsonb_build_object('group', private.group_label(gid)));
  delete from public.groups where id = gid;
end $$;

revoke all on all functions in schema private from public, anon, authenticated;
do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and (p.proname = 'is_admin' or p.proname like 'admin\_%') loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

commit;
