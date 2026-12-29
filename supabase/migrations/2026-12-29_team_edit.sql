-- EDIT AND DELETE IN THE TEAM CHATS (29 Dec 2026). Run once in Supabase -> SQL
-- Editor, after 2026-12-29_team_private.sql. Safe to re-run.
--
-- A person changes or deletes their own messages, nobody else's. A deleted
-- message keeps its place and loses its words. Nothing already written changes.
begin;

alter table public.team_messages add column if not exists edited_at timestamptz;
alter table public.team_messages add column if not exists deleted_at timestamptz;
alter table public.team_messages drop constraint if exists team_messages_body_check;
alter table public.team_messages add constraint team_messages_body_check
  check (case when deleted_at is null then length(body) between 1 and 2000 else body = '' end);

-- p_body: the new words, or null to delete. Gives back the message as it now is.
create or replace function public.change_team_message(p_id uuid, p_body text)
returns setof public.team_messages language plpgsql security definer set search_path = public as $$
begin
  return query update public.team_messages m set
    body = coalesce(p_body, ''),
    edited_at = case when p_body is null then m.edited_at else now() end,
    deleted_at = case when p_body is null then now() end
  where m.id = p_id and m.author_id = auth.uid() and m.deleted_at is null
    and public.is_member() and m.room in (select public.my_team_rooms())
  returning m.*;
  if not found then raise exception 'This message cannot be changed'; end if;
end;
$$;
revoke all on function public.change_team_message(uuid, text) from public, anon;
grant execute on function public.change_team_message(uuid, text) to authenticated, service_role;

-- as in 2026-12-29_team_chat.sql, without the deleted ones
create or replace function public.team_chat_unread(p_rooms uuid[])
returns table (room uuid, n integer) language sql stable security invoker set search_path = public as $$
  select m.room, count(*)::integer
  from public.team_messages m
  left join public.team_reads r on r.room = m.room and r.profile_id = auth.uid()
  where m.author_id is distinct from auth.uid() and m.deleted_at is null
    and m.created_at > now() - interval '30 days'
    and m.created_at > coalesce(r.read_at, now() - interval '7 days')
    and (m.room = any (p_rooms) or exists (select 1 from public.team_messages w
      where w.room = m.room and w.author_id = auth.uid() and w.created_at > now() - interval '30 days'))
  group by m.room;
$$;

notify pgrst, 'reload schema';
commit;
