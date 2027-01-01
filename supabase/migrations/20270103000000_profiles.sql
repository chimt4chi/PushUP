-- One name per person, shown in all their groups. Replaces the name kept with each membership.
-- create_group and join_group still take a name, so phones with an older app keep working.
begin;

create table public.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 30)
);
-- Closed like the other group tables: the app uses the functions below.
alter table public.profiles enable row level security;
revoke all on public.profiles from anon, authenticated;

-- People who used several names keep the one from the group they joined last.
insert into public.profiles (user_id, name)
select distinct on (user_id) user_id, name from public.group_members order by user_id, joined_at desc, group_id;

-- A member always has a profile.
alter table public.group_members
  add constraint group_members_profile foreign key (user_id) references public.profiles (user_id) on delete cascade;

create function public.my_name() returns text
language sql stable security definer set search_path = '' as $$
  select name from public.profiles where user_id = auth.uid()
$$;

create function public.set_name(new_name text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(char_length(trim(new_name)), 0) not between 1 and 30 then raise exception 'Enter a name of up to 30 letters.'; end if;
  insert into public.profiles (user_id, name) values (private.me(), trim(new_name))
  on conflict (user_id) do update set name = excluded.name;
end $$;

create or replace function private.add_me(gid uuid, my_name text, my_tz text) returns void
language plpgsql set search_path = '' as $$
declare uid uuid := private.me();
begin
  if (select count(*) from public.group_members where user_id = uid and left_at is null) >= 20 then
    raise exception 'You are already in 20 groups. Leave one first.';
  end if;
  perform public.set_name(my_name);
  insert into public.group_members (group_id, user_id, tz, joined_on)
  values (gid, uid, my_tz, (now() at time zone my_tz)::date)
  on conflict (group_id, user_id) do update set left_at = null;
end $$;

create or replace function public.my_groups() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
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
    )) order by mine.joined_at, g.id), '[]'::jsonb)
  from public.group_members mine
  join public.groups g on g.id = mine.group_id
  where mine.user_id = auth.uid() and mine.left_at is null
$$;

alter table public.group_members drop column name;

revoke all on function public.my_name(), public.set_name(text) from public, anon;
grant execute on function public.my_name(), public.set_name(text) to authenticated;

commit;
