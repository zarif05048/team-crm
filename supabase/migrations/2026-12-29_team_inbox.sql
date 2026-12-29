-- TEAM INBOX (29 Dec 2026). Run once in Supabase -> SQL Editor. Safe to re-run.
--
-- Staff tag a department or a colleague in an internal note on a patient's
-- chat, and the chat goes to that inbox.
--   1. profiles.teams: the departments a person works in. Empty (null) until
--      the clinic CMS or an admin says.
--   2. team_items: one row per chat and tagged department or person.
--   3. add_team_note: the note and its tags in one step. A note that tags nobody
--      goes back to whoever tagged the person writing it.
-- Nothing already here is changed.
begin;

alter table public.profiles add column if not exists teams text[];

create table if not exists public.team_items (
  conversation_id  uuid not null references public.conversations(id) on delete cascade,
  to_id            uuid not null,           -- a person, or a department's fixed id (src/lib/team.ts)
  from_id          uuid references public.profiles(id) on delete set null,
  body             text not null default '', -- the start of the note
  seen_by          uuid[] not null default '{}',
  done_at          timestamptz,
  done_by          uuid references public.profiles(id) on delete set null,
  updated_at       timestamptz not null default now(),
  primary key (conversation_id, to_id)
);
create index if not exists team_items_open_idx on public.team_items (updated_at desc) where done_at is null;

alter table public.team_items enable row level security;
revoke all on public.team_items from anon;
grant select, insert, update, delete on public.team_items to authenticated, service_role;
drop policy if exists "team_items rw" on public.team_items;
create policy "team_items rw" on public.team_items for all to authenticated using (true) with check (true);
drop policy if exists "members only" on public.team_items;
create policy "members only" on public.team_items as restrictive for all to authenticated
  using ((select public.is_member())) with check ((select public.is_member()));

-- p_to: who the note tags. p_me: the writer and their departments.
-- Gives back everyone it went to.
create or replace function public.add_team_note(p_conversation_id uuid, p_body text, p_to uuid[], p_me uuid[])
returns uuid[] language plpgsql security invoker set search_path = public as $$
declare
  me uuid := auth.uid();
  recipients uuid[];
begin
  if me is null then raise exception 'Not signed in'; end if;
  select coalesce(array_agg(distinct x), '{}') into recipients
  from unnest(coalesce(p_to, '{}')) as x where x <> me;
  if recipients = '{}' then
    select coalesce(array_agg(distinct i.from_id), '{}') into recipients from public.team_items i
    where i.conversation_id = p_conversation_id and i.to_id = any (p_me) and i.done_at is null
      and i.from_id is not null and i.from_id <> me;
  end if;

  insert into public.notes (conversation_id, author_id, body, mentions)
  values (p_conversation_id, me, p_body, recipients);

  insert into public.team_items as t (conversation_id, to_id, from_id, body, seen_by)
  select p_conversation_id, x, me, left(p_body, 200), array[me] from unnest(recipients) as x
  on conflict (conversation_id, to_id) do update set
    from_id = excluded.from_id, body = excluded.body, seen_by = excluded.seen_by,
    done_at = null, done_by = null, updated_at = now();
  return recipients;
end;
$$;
revoke all on function public.add_team_note(uuid, text, uuid[], uuid[]) from public, anon;
grant execute on function public.add_team_note(uuid, text, uuid[], uuid[]) to authenticated, service_role;

-- This person has opened the chat: their items stop counting as new for them.
create or replace function public.team_seen(p_conversation_id uuid, p_me uuid[])
returns void language sql security invoker set search_path = public as $$
  update public.team_items set seen_by = array_append(seen_by, auth.uid())
  where conversation_id = p_conversation_id and to_id = any (p_me) and done_at is null
    and auth.uid() is not null and not (auth.uid() = any (seen_by));
$$;
revoke all on function public.team_seen(uuid, uuid[]) from public, anon;
grant execute on function public.team_seen(uuid, uuid[]) to authenticated, service_role;

do $$
begin
  alter publication supabase_realtime add table public.team_items;
exception when duplicate_object or undefined_object then null;
end $$;

notify pgrst, 'reload schema';
commit;
