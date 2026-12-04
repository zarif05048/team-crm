-- ============================================================================
-- Supabase Free-Plan Optimizations (2026-12-05)
-- Run in the CRM's Supabase SQL editor (project ewwzmyzegmjoiqstbjbn).
-- Safe to run more than once, and safe before OR after deploying the app code.
--
-- What this saves on the free plan (500 MB DB, 5 GB egress, Micro CPU, logs):
--   1. Drops duplicate index messages_conversation_idx (exact duplicate of
--      messages_conversation_created_idx; Postgres scans B-tree backward).
--   2. Adds missing indexes for notes, conversation_tags(tag_id), cleanup
--      retention DELETE, qualified Follow Up sweep, and cron_runs lookups.
--   3. Adds WHEN (NEW.direction = 'inbound') to both message tagging triggers
--      so outbound bot/staff replies skip PL/pgSQL trigger overhead.
--   4. Wraps auth.uid() in (select auth.uid()) for RLS initPlan caching and
--      marks is_admin() STABLE.
--   5. Adds get_weight_loss_analytics() RPC so /analytics aggregates inside
--      Postgres (~3 KB response instead of up to 20,000 full message bodies).
--   6. Slows Google Reviews pg_cron polling from every 10m (144/day) to every
--      30m (48/day) and prunes cron.job_run_details weekly so pg_cron logs
--      never silently fill up the 500 MB free database.
-- ============================================================================

begin;

-- 1) Drop redundant index on the largest table (messages) --------------------
-- messages_conversation_created_idx covers (conversation_id, created_at desc),
-- which Postgres scans forward or backward equally fast.
drop index if exists public.messages_conversation_idx;

-- 2) Add missing high-impact indexes -----------------------------------------
-- Pipeline queries and staff-exclusion triggers filter conversation_tags by tag_id;
-- the PK leads with (conversation_id, tag_id), so tag_id lookups had no index.
create index if not exists conversation_tags_tag_idx
  on public.conversation_tags (tag_id, conversation_id);

-- Every thread open runs getNotes(conversation_id); without this, Postgres
-- sequentially scans the entire notes table.
create index if not exists notes_conversation_created_idx
  on public.notes (conversation_id, created_at);

-- Speeds up the daily retention DELETE (created_at < cutoff) and analytics window.
create index if not exists messages_created_at_idx
  on public.messages (created_at);

-- Partial index for the Pipeline Follow Up -> Not Respond sweep.
create index if not exists conversations_qualified_stage_idx
  on public.conversations (stage)
  where stage = 'qualified';

-- Covers Google Reviews rate-limit check (.eq('job', ...).gte('created_at', ...)).
create index if not exists cron_runs_job_created_idx
  on public.cron_runs (job, created_at desc);

-- 3) Skip PL/pgSQL tagging triggers on outbound messages (~50% of all inserts)
do $$
begin
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'trg_message_tag_weight_loss'
  ) then
    drop trigger if exists messages_tag_weight_loss on public.messages;
    create trigger messages_tag_weight_loss
      after insert on public.messages
      for each row
      when (new.direction = 'inbound')
      execute function public.trg_message_tag_weight_loss();
  end if;

  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'trg_message_tag_minor_surgery'
  ) then
    drop trigger if exists messages_tag_minor_surgery on public.messages;
    create trigger messages_tag_minor_surgery
      after insert on public.messages
      for each row
      when (new.direction = 'inbound')
      execute function public.trg_message_tag_minor_surgery();
  end if;
end $$;

-- 4) RLS initPlan optimization (evaluate auth.uid() once per statement) ------
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'auth') then
    create or replace function public.is_admin()
    returns boolean
    language sql
    stable
    security definer
    set search_path = public
    as $fn$
      select exists (
        select 1 from public.profiles
        where id = (select auth.uid()) and role = 'admin'
      );
    $fn$;

    drop policy if exists "profiles update own" on public.profiles;
    create policy "profiles update own" on public.profiles
      for update to authenticated
      using (id = (select auth.uid()));
  end if;
end $$;

-- 5) Server-side Analytics RPC (~99% less egress on /analytics) --------------
create or replace function public.get_weight_loss_analytics(p_months integer default 6)
returns table (
  period_kind text,
  period_key text,
  whatsapp_number_id uuid,
  patient_count integer,
  matched_count integer
)
language sql
stable
security invoker
set search_path = public
as $$
  with matched as (
    select
      c.contact_id,
      c.whatsapp_number_id,
      (m.created_at at time zone 'Asia/Kuala_Lumpur') as local_ts
    from public.messages m
    join public.conversations c on c.id = m.conversation_id
    where m.direction = 'inbound'
      and m.created_at >= now() - make_interval(days => greatest(1, least(coalesce(p_months, 6), 24)) * 31)
      and public.is_weight_loss_enquiry(m.body)
  ),
  bucketed as (
    select
      contact_id,
      whatsapp_number_id,
      to_char(local_ts, 'YYYY-MM-DD') as d_key,
      to_char(date_trunc('week', local_ts), 'YYYY-MM-DD') as w_key,
      to_char(local_ts, 'YYYY-MM') as m_key
    from matched
  ),
  unioned as (
    select 'd'::text as period_kind, d_key as period_key, whatsapp_number_id, contact_id from bucketed
    union all
    select 'w'::text as period_kind, w_key as period_key, whatsapp_number_id, contact_id from bucketed
    union all
    select 'm'::text as period_kind, m_key as period_key, whatsapp_number_id, contact_id from bucketed
  )
  select
    period_kind,
    period_key,
    whatsapp_number_id,
    count(distinct contact_id)::integer as patient_count,
    count(*)::integer as matched_count
  from unioned
  group by grouping sets (
    (period_kind, period_key, whatsapp_number_id),
    (period_kind, period_key)
  )
  union all
  select
    'total'::text as period_kind,
    'all'::text as period_key,
    null::uuid as whatsapp_number_id,
    count(distinct contact_id)::integer as patient_count,
    count(*)::integer as matched_count
  from matched;
$$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.get_weight_loss_analytics(integer) from public, anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function public.get_weight_loss_analytics(integer) to authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.get_weight_loss_analytics(integer) to service_role;
  end if;
end $$;

-- 6) Slow down Google Reviews pg_cron (10m -> 30m) + prune cron logs weekly --
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'crm-google-reviews';
    perform cron.schedule(
      'crm-google-reviews',
      '*/30 * * * *',
      $job$ select net.http_get('https://team-crm-one.vercel.app/api/cron/google-reviews', timeout_milliseconds := 55000) $job$
    );

    perform cron.unschedule(jobid) from cron.job where jobname = 'crm-prune-cron-logs';
    perform cron.schedule(
      'crm-prune-cron-logs',
      '0 4 * * 0',
      $job$ delete from cron.job_run_details where end_time < now() - interval '7 days' $job$
    );
  end if;
end $$;

notify pgrst, 'reload schema';
commit;
