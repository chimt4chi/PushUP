-- Feedback from the app and the website. Anyone can send it. Only admins can read it, on the admin page.
begin;

create table private.feedback (
  id uuid primary key default gen_random_uuid(),
  at timestamptz not null default now(),
  user_id uuid references auth.users (id) on delete cascade, -- null when sent from the website
  email text, -- typed on the website, to get a reply
  message text not null
);
create index on private.feedback (at);
create index on private.feedback (user_id, at);
alter table private.feedback enable row level security;
revoke all on private.feedback from public, anon, authenticated;

-- The daily limits keep a script from filling the database. Website visitors share one.
create function public.send_feedback(message text, reply_to text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  body text := trim(send_feedback.message);
  address text := case when uid is null then nullif(trim(reply_to), '') end;
begin
  if coalesce(char_length(body), 0) not between 1 and 2000 then raise exception 'Write a message of up to 2,000 letters.'; end if;
  if address is not null and (char_length(address) > 320 or address !~ '^[^\s@]+@[^\s@]+$') then raise exception 'Check the email address.'; end if;
  if (select count(*) from private.feedback f where f.user_id is not distinct from uid and f.at > now() - interval '24 hours')
    >= (case when uid is null then 200 else 20 end) then
    raise exception 'Too much feedback was sent today. Try again tomorrow.';
  end if;
  insert into private.feedback (user_id, email, message) values (uid, address, body);
end $$;

-- 50 at a time, newest first.
create function public.admin_feedback(search text, page integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.must_admin();
  return (select coalesce(jsonb_agg(x order by x.at desc, x.id), '[]'::jsonb) from (
    select f.id, f.at, f.message, f.user_id, p.name, coalesce(u.email, f.email) as email
    from private.feedback f
    left join auth.users u on u.id = f.user_id
    left join public.profiles p on p.user_id = f.user_id
    where trim(search) = '' or strpos(lower(f.message), lower(trim(search))) > 0
      or strpos(lower(coalesce(u.email, f.email)), lower(trim(search))) > 0 or strpos(lower(p.name), lower(trim(search))) > 0
    order by f.at desc, f.id limit 50 offset 50 * greatest(page, 0)) x);
end $$;

create function public.admin_delete_feedback(feedback_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare f private.feedback;
begin
  perform private.must_admin();
  delete from private.feedback where id = feedback_id returning * into f;
  if f.id is null then raise exception 'That feedback no longer exists.'; end if;
  perform private.note('Deleted feedback', jsonb_build_object('from', coalesce(private.label(f.user_id), f.email, 'Website visitor')));
end $$;

revoke all on function public.send_feedback(text, text), public.admin_feedback(text, integer), public.admin_delete_feedback(uuid) from public, anon, authenticated;
grant execute on function public.send_feedback(text, text) to anon, authenticated;
grant execute on function public.admin_feedback(text, integer), public.admin_delete_feedback(uuid) to authenticated;

commit;
