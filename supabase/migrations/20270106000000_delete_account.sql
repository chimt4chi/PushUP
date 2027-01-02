-- Lets people delete their own account, from the app or the website. Google Play requires both.
begin;

-- Everything else goes with the account: sets, name, groups (the longest-standing member takes over
-- as leader) and feedback sent from the app. Nothing is logged, so no trace of the person is kept.
-- Repeating it is harmless, in case the phone never heard the first answer.
create function public.delete_account() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from private.admins where user_id = private.me()) then
    raise exception 'This account is an admin. Remove it from the admins first.';
  end if;
  delete from auth.users where id = auth.uid();
end $$;

revoke all on function public.delete_account() from public, anon, authenticated;
grant execute on function public.delete_account() to authenticated;

commit;
