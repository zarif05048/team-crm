-- TEAM CHAT (29 Dec 2026). Run once in Supabase -> SQL Editor. Safe to re-run.
--
-- A chat for each department and one for everyone, for what is not about a
-- patient. Text only.
--   1. team_messages: the messages. `room` is a department's fixed id, or the
--      Everyone chat's (src/lib/team.ts).
--   2. team_reads: how far each person has read.
--   3. team_chat_unread / team_chat_read: the counts, without sending messages.
-- Nothing already here is changed.
begin;

create table if not exists public.team_messages (
  id          uuid primary key default gen_random_uuid(),
  room        uuid not null check (room::text like '7ea30000-0000-4000-8000-%'),
  author_id   uuid references public.profiles(id) on delete set null,
  body        text not null check (length(body) between 1 and 2000),
  created_at  timestamptz not null default now()
);
create index if not exists team_messages_room_idx on public.team_messages (room, created_at desc);

create table if not exists public.team_reads (
  room        uuid not null,
  profile_id  uuid not null references public.profiles(id) on delete cascade,
  read_at     timestamptz not null default now(),
  primary key (room, profile_id)
);

alter table public.team_messages enable row level security;
alter table public.team_reads enable row level security;
revoke all on public.team_messages, public.team_reads from anon, authenticated;
grant select on public.team_messages to authenticated;
grant insert (room, author_id, body) on public.team_messages to authenticated;
grant select, insert, update on public.team_reads to authenticated;
grant select, insert, update, delete on public.team_messages, public.team_reads to service_role;

drop policy if exists "read" on public.team_messages;
create policy "read" on public.team_messages for select to authenticated using (true);
drop policy if exists "write as oneself" on public.team_messages;
create policy "write as oneself" on public.team_messages for insert to authenticated with check (author_id = (select auth.uid()));
drop policy if exists "members only" on public.team_messages;
create policy "members only" on public.team_messages as restrictive for all to authenticated
  using ((select public.is_member())) with check ((select public.is_member()));
drop policy if exists "own reads" on public.team_reads;
create policy "own reads" on public.team_reads for all to authenticated
  using (profile_id = (select auth.uid())) with check (profile_id = (select auth.uid()));
drop policy if exists "members only" on public.team_reads;
create policy "members only" on public.team_reads as restrictive for all to authenticated
  using ((select public.is_member())) with check ((select public.is_member()));

-- What this person has not read: in their own rooms (p_rooms), and in any other
-- room they have written in. Nothing older than a month, or a week in a room
-- they have never opened.
create or replace function public.team_chat_unread(p_rooms uuid[])
returns table (room uuid, n integer) language sql stable security invoker set search_path = public as $$
  select m.room, count(*)::integer
  from public.team_messages m
  left join public.team_reads r on r.room = m.room and r.profile_id = auth.uid()
  where m.author_id is distinct from auth.uid()
    and m.created_at > now() - interval '30 days'
    and m.created_at > coalesce(r.read_at, now() - interval '7 days')
    and (m.room = any (p_rooms) or exists (select 1 from public.team_messages w
      where w.room = m.room and w.author_id = auth.uid() and w.created_at > now() - interval '30 days'))
  group by m.room;
$$;
create or replace function public.team_chat_read(p_room uuid)
returns void language sql security invoker set search_path = public as $$
  insert into public.team_reads (room, profile_id, read_at) select p_room, auth.uid(), now() where auth.uid() is not null
  on conflict (room, profile_id) do update set read_at = excluded.read_at;
$$;
revoke all on function public.team_chat_unread(uuid[]), public.team_chat_read(uuid) from public, anon;
grant execute on function public.team_chat_unread(uuid[]), public.team_chat_read(uuid) to authenticated, service_role;

do $$
begin
  alter publication supabase_realtime add table public.team_messages;
exception when duplicate_object or undefined_object then null;
end $$;

notify pgrst, 'reload schema';
commit;
