-- TEAM CHATS ARE FOR THEIR OWN TEAM (29 Dec 2026). Run once in Supabase -> SQL
-- Editor, after 2026-12-29_team_chat.sql. Safe to re-run.
--
-- A team's chat is read and written by that team and by BOD (role admin) only;
-- the Everyone chat stays open to all staff. No message is changed.
begin;

-- profiles.teams holds a department's key, a message its id: which is which.
-- The CRM keeps this list true for each clinic's own branches (src/lib/cms-staff.ts).
create table if not exists public.team_rooms (key text primary key, id uuid not null);
insert into public.team_rooms (key, id) values
  ('clinical', '7ea30000-0000-4000-8000-000000000001'),
  ('clinical-dungun', '7ea30000-0000-4000-8000-000000000001'),
  ('clinical-paka', '7ea30000-0000-4000-8000-000000000101'),
  ('panel', '7ea30000-0000-4000-8000-000000000002'),
  ('hr', '7ea30000-0000-4000-8000-000000000003'),
  ('finance', '7ea30000-0000-4000-8000-000000000004'),
  ('stock', '7ea30000-0000-4000-8000-000000000005'),
  ('marketing', '7ea30000-0000-4000-8000-000000000006'),
  ('bod', '7ea30000-0000-4000-8000-000000000007')
on conflict (key) do nothing;
alter table public.team_rooms enable row level security; -- no policy: the server alone
revoke all on public.team_rooms from anon, authenticated;
grant select, insert, update, delete on public.team_rooms to service_role;

create or replace function public.my_team_rooms()
returns setof uuid language sql stable security definer set search_path = public as $$
  select '7ea30000-0000-4000-8000-000000000000'::uuid
  union
  select r.id from public.team_rooms r join public.profiles p on p.id = (select auth.uid())
  where p.role = 'admin' or r.key = any (p.teams);
$$;
revoke all on function public.my_team_rooms() from public, anon;
grant execute on function public.my_team_rooms() to authenticated, service_role;

drop policy if exists "read" on public.team_messages;
create policy "read" on public.team_messages for select to authenticated
  using (room in (select public.my_team_rooms()));
drop policy if exists "write as oneself" on public.team_messages;
create policy "write as oneself" on public.team_messages for insert to authenticated
  with check (author_id = (select auth.uid()) and room in (select public.my_team_rooms()));

notify pgrst, 'reload schema';
commit;
