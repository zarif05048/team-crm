-- Instagram comments and direct messages for Dungun and Paka (owner, 20 Dec 2026).
-- Allows channel_accounts to store Instagram Professional accounts linked to the
-- Dungun and Paka Facebook pages (provider = 'instagram', external_id = IG user id,
-- access_token = sealed linked Facebook Page access token).
--
-- Safe to run more than once.

alter table public.channel_accounts drop constraint if exists channel_accounts_provider_check;
alter table public.channel_accounts
  add constraint channel_accounts_provider_check check (provider in ('facebook', 'instagram', 'tiktok', 'google'));
