-- EDIT A NOTE ON A PATIENT'S CHAT (29 Dec 2026). Run once in Supabase -> SQL
-- Editor, after 2026-12-29_team_inbox.sql. Safe to re-run.
--
-- A person changes the words of their own notes. Until now any signed-in member
-- could change or delete anybody's note by asking the database directly; from
-- here on reading and adding stay as they were, and a change goes through
-- change_note alone. Nothing already written changes.
begin;

alter table public.notes add column if not exists edited_at timestamptz;

drop policy if exists "notes rw" on public.notes;
drop policy if exists "notes read" on public.notes;
create policy "notes read" on public.notes for select to authenticated using (true);
drop policy if exists "notes add" on public.notes;
create policy "notes add" on public.notes for insert to authenticated with check (true);

-- p_add / p_drop: whom the new words tag that the old did not, and the reverse.
-- A dropped tag leaves that inbox unless a later note put the chat there again.
-- Gives back everyone it newly went to.
create or replace function public.change_note(p_id uuid, p_body text, p_add uuid[], p_drop uuid[])
returns uuid[] language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  n public.notes;
  fresh uuid[];
begin
  select * into n from public.notes where id = p_id and author_id = me and public.is_member() for update;
  if not found or btrim(coalesce(p_body, '')) = '' then raise exception 'This note cannot be changed'; end if;
  select coalesce(array_agg(distinct x), '{}') into fresh
  from unnest(coalesce(p_add, '{}')) as x where x <> me and not (x = any (n.mentions));

  update public.notes set body = p_body, edited_at = now(),
    mentions = array(select x from unnest(n.mentions) as x where not (x = any (coalesce(p_drop, '{}')))) || fresh
  where id = p_id;

  update public.team_items set done_at = now(), done_by = me
  where conversation_id = n.conversation_id and from_id = me and done_at is null
    and to_id = any (coalesce(p_drop, '{}')) and body = left(n.body, 200);
  update public.team_items set body = left(p_body, 200)
  where conversation_id = n.conversation_id and from_id = me and done_at is null
    and to_id = any (n.mentions) and body = left(n.body, 200);
  insert into public.team_items as t (conversation_id, to_id, from_id, body, seen_by)
  select n.conversation_id, x, me, left(p_body, 200), array[me] from unnest(fresh) as x
  on conflict (conversation_id, to_id) do update set
    from_id = excluded.from_id, body = excluded.body, seen_by = excluded.seen_by,
    done_at = null, done_by = null, updated_at = now();
  return fresh;
end;
$$;
revoke all on function public.change_note(uuid, text, uuid[], uuid[]) from public, anon;
grant execute on function public.change_note(uuid, text, uuid[], uuid[]) to authenticated, service_role;

notify pgrst, 'reload schema';
commit;
