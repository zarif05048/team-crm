-- ============================================================================
-- Supabase Free-Plan Tuning v2 (2026-12-22)
-- Run in the CRM's Supabase SQL editor (project ewwzmyzegmjoiqstbjbn).
-- Safe to run more than once (idempotent). Zero downtime, zero speed compromise.
--
-- What this improves:
--   1. Fast partial index on bridge_outbox (status = 'queued') so every outbox
--      lookup scans only ~0-5 queued rows instead of the whole table.
--   2. Partial index on messages (created_at desc) where direction = 'inbound'
--      so /analytics RPC and daily reports scan only inbound messages.
--   3. Adds missing foreign-key indexes flagged by Supabase Performance Advisor
--      (partial on nullable columns to keep DB size tiny).
--   4. Drops unused index bot_rules_log_rule_idx flagged by Performance Advisor.
--   5. Eliminates all 4 "Multiple Permissive Policies" warnings on profiles,
--      tags, and whatsapp_numbers by splitting admin write policies from SELECT
--      (preserves the restrictive "members only" policy intact).
--   6. Fixes all 4 "Function Search Path Mutable" Security Advisor warnings.
-- ============================================================================

begin;

-- 1) Fast partial indexes for outbox & inbound analytics ---------------------
do $$
begin
  if to_regclass('public.bridge_outbox') is not null then
    execute 'create index if not exists bridge_outbox_queued_idx on public.bridge_outbox (created_at) where status = ''queued''';
    execute 'create index if not exists bridge_outbox_conversation_idx on public.bridge_outbox (conversation_id)';
    execute 'create index if not exists bridge_outbox_message_idx on public.bridge_outbox (message_id) where message_id is not null';
  end if;
end $$;

create index if not exists messages_inbound_created_at_idx
  on public.messages (created_at desc)
  where direction = 'inbound';

-- 2) Remaining FK indexes flagged by Performance Advisor (partial where nullable)
create index if not exists conversations_whatsapp_number_idx
  on public.conversations (whatsapp_number_id);

create index if not exists conversations_assigned_to_idx
  on public.conversations (assigned_to)
  where assigned_to is not null;

create index if not exists messages_sent_by_idx
  on public.messages (sent_by)
  where sent_by is not null;

create index if not exists notes_author_idx
  on public.notes (author_id)
  where author_id is not null;

do $$
begin
  if to_regclass('public.canned_replies') is not null then
    execute 'create index if not exists canned_replies_created_by_idx on public.canned_replies (created_by) where created_by is not null';
  end if;
  if to_regclass('public.channel_accounts') is not null then
    execute 'create index if not exists channel_accounts_connected_by_idx on public.channel_accounts (connected_by) where connected_by is not null';
  end if;
  if to_regclass('public.push_subscriptions') is not null then
    execute 'create index if not exists push_subscriptions_profile_idx on public.push_subscriptions (profile_id) where profile_id is not null';
  end if;
end $$;

-- 3) Drop unused index flagged by Performance Advisor ------------------------
drop index if exists public.bot_rules_log_rule_idx;

-- 4) Eliminate 4 "Multiple Permissive Policies" warnings ---------------------
-- Split admin write policies (INSERT/UPDATE/DELETE) from the fast SELECT policy
-- so Postgres never evaluates two permissive policies on the same action.
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'auth') then
    -- profiles: single SELECT, single UPDATE (self or admin), admin INSERT/DELETE
    drop policy if exists "profiles update own" on public.profiles;
    drop policy if exists "profiles admin write" on public.profiles;
    drop policy if exists "profiles insert admin" on public.profiles;
    drop policy if exists "profiles update self or admin" on public.profiles;
    drop policy if exists "profiles delete admin" on public.profiles;
    create policy "profiles insert admin" on public.profiles
      for insert to authenticated with check ((select public.is_admin()));
    create policy "profiles update self or admin" on public.profiles
      for update to authenticated
      using (id = (select auth.uid()) or (select public.is_admin()))
      with check (id = (select auth.uid()) or (select public.is_admin()));
    create policy "profiles delete admin" on public.profiles
      for delete to authenticated using ((select public.is_admin()));

    -- tags: single SELECT ("tags read"), admin INSERT/UPDATE/DELETE
    drop policy if exists "tags admin" on public.tags;
    drop policy if exists "tags insert admin" on public.tags;
    drop policy if exists "tags update admin" on public.tags;
    drop policy if exists "tags delete admin" on public.tags;
    create policy "tags insert admin" on public.tags
      for insert to authenticated with check ((select public.is_admin()));
    create policy "tags update admin" on public.tags
      for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
    create policy "tags delete admin" on public.tags
      for delete to authenticated using ((select public.is_admin()));

    -- whatsapp_numbers: single SELECT ("numbers read"), admin INSERT/UPDATE/DELETE
    drop policy if exists "numbers admin" on public.whatsapp_numbers;
    drop policy if exists "numbers insert admin" on public.whatsapp_numbers;
    drop policy if exists "numbers update admin" on public.whatsapp_numbers;
    drop policy if exists "numbers delete admin" on public.whatsapp_numbers;
    create policy "numbers insert admin" on public.whatsapp_numbers
      for insert to authenticated with check ((select public.is_admin()));
    create policy "numbers update admin" on public.whatsapp_numbers
      for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
    create policy "numbers delete admin" on public.whatsapp_numbers
      for delete to authenticated using ((select public.is_admin()));
  end if;
end $$;

-- 5) Pin search_path on functions flagged by Security Advisor ----------------
do $$
begin
  if to_regprocedure('public.trg_conversation_read()') is not null then
    alter function public.trg_conversation_read() set search_path = public;
  end if;
  if to_regprocedure('public.is_weight_loss_enquiry(text)') is not null then
    alter function public.is_weight_loss_enquiry(text) set search_path = public;
  end if;
  if to_regprocedure('public.is_minor_surgery_enquiry(text)') is not null then
    alter function public.is_minor_surgery_enquiry(text) set search_path = public;
  end if;
  if to_regprocedure('public.classify_minor_surgery(text)') is not null then
    alter function public.classify_minor_surgery(text) set search_path = public;
  end if;
end $$;

notify pgrst, 'reload schema';
commit;
