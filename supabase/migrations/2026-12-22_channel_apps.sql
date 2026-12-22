-- Each clinic business connects its own Facebook, Instagram, TikTok and Google
-- reviews (owner, 22 Dec 2026), through its own app at each company. An admin
-- pastes that app's id and secret in Settings → Channels; the secret is stored
-- SEALED (AES-256-GCM, src/lib/social/seal.ts), like the tokens in
-- channel_accounts. Keys set on the server (Vercel) are used first.
--
-- Safe to run more than once.

create table if not exists public.channel_apps (
  provider    text primary key check (provider in ('meta', 'google', 'tiktok')),
  app_id      text not null,
  secret      text not null,                 -- sealed
  config_id   text,                          -- Meta: the Login for Business configuration
  updated_by  uuid references public.profiles(id) on delete set null,
  updated_at  timestamptz not null default now()
);

-- RLS on with no policies: only the server's service key reads or writes it.
alter table public.channel_apps enable row level security;
