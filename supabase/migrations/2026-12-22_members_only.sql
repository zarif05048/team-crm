-- MEMBERS ONLY (22 Dec 2026). Run once in Supabase -> SQL Editor. Safe to re-run.
--
-- Until now every signed-in account could read every chat, and the public
-- "Sign up" link made such an account for anyone who found the page. Any
-- member could also make themselves an admin through the database API.
--
--   1. profiles.approved: true for everyone already here, and set by the CRM's
--      server when an admin adds someone or the clinic CMS signs them in.
--      Anything else that makes an account leaves it false.
--   2. A RESTRICTIVE policy on every table staff read: not approved, nothing.
--      It only narrows; the policies already there stay as they are.
--   3. A member may change their own name, not their role or approval.
begin;

do $$
begin
  if not exists (select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name = 'approved') then
    alter table public.profiles add column approved boolean not null default true; -- everyone here today
    alter table public.profiles alter column approved set default false;           -- nobody new by default
  end if;
end $$;

create or replace function public.is_member()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = (select auth.uid()) and approved);
$$;
revoke all on function public.is_member() from public, anon;
grant execute on function public.is_member() to authenticated, service_role;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = (select auth.uid()) and role = 'admin' and approved);
$$;

do $$
declare t text;
begin
  foreach t in array array['profiles','whatsapp_numbers','contacts','conversations','messages','notes',
    'tags','conversation_tags','canned_replies','bridge_outbox'] loop
    if to_regclass('public.' || t) is null then continue; end if;
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "members only" on public.%I', t);
    execute format('create policy "members only" on public.%I as restrictive for all to authenticated
      using ((select public.is_member())) with check ((select public.is_member()))', t);
  end loop;
end $$;

-- the first account of a new CRM is its admin; every other waits for the server to approve it
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare is_first boolean;
begin
  select count(*) = 0 into is_first from public.profiles;
  insert into public.profiles (id, email, full_name, role, approved)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'full_name', new.email),
    case when is_first then 'admin' else 'agent' end, is_first);
  return new;
end;
$$;

revoke insert, update, delete on public.profiles from authenticated, anon;
grant update (full_name) on public.profiles to authenticated;

notify pgrst, 'reload schema';
commit;
