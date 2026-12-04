// Verifies the Supabase free-tier optimization migration on an offline PGlite DB:
// - drops the duplicate messages index and creates all 5 new indexes
// - keeps inbound tagging triggers working while skipping outbound messages
// - computes exact distinct-patient analytics (deduplicated across lines) in Postgres
// - is idempotent (safe to re-run)
// Run: node scripts/test-supabase-optimizations.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const pg = new PGlite();

// Minimal CRM schema matching production tables/functions touched by the migration.
await pg.exec(`
  create table public.profiles (id uuid primary key, email text, full_name text, role text not null default 'agent', created_at timestamptz not null default now());
  create table public.whatsapp_numbers (id uuid primary key default gen_random_uuid(), phone_number_id text not null unique, display_name text not null);
  create table public.contacts (id uuid primary key default gen_random_uuid(), wa_id text not null unique, phone_number text, name text, profile_name text, pipeline_removed_at timestamptz, surgery_removed_at timestamptz);
  create table public.conversations (
    id uuid primary key default gen_random_uuid(),
    contact_id uuid not null references public.contacts(id) on delete cascade,
    whatsapp_number_id uuid not null references public.whatsapp_numbers(id) on delete cascade,
    stage text not null default 'new',
    last_message_at timestamptz not null default now(),
    unique (contact_id, whatsapp_number_id)
  );
  create table public.messages (
    id uuid primary key default gen_random_uuid(),
    conversation_id uuid not null references public.conversations(id) on delete cascade,
    wa_message_id text unique,
    direction text not null check (direction in ('inbound','outbound')),
    body text,
    created_at timestamptz not null default now()
  );
  create index messages_conversation_idx on public.messages (conversation_id, created_at);
  create index messages_conversation_created_idx on public.messages (conversation_id, created_at desc);
  create table public.notes (id uuid primary key default gen_random_uuid(), conversation_id uuid not null references public.conversations(id) on delete cascade, author_id uuid, body text not null, created_at timestamptz not null default now());
  create table public.tags (id uuid primary key default gen_random_uuid(), name text not null unique, color text not null default '#64748b');
  create table public.conversation_tags (conversation_id uuid references public.conversations(id) on delete cascade, tag_id uuid references public.tags(id) on delete cascade, primary key (conversation_id, tag_id));
  create table public.cron_runs (id uuid primary key default gen_random_uuid(), job text not null, triggered_by text not null, allowed boolean not null, detail jsonb, created_at timestamptz not null default now());
`);

await pg.exec(readFileSync(new URL("../supabase/migrations/2026-09-23_weight_loss_pipeline.sql", import.meta.url), "utf8"));
await pg.exec(readFileSync(new URL("../supabase/migrations/2026-11-09_minor_surgery_pipeline.sql", import.meta.url), "utf8"));

const migration = readFileSync(
  new URL("../supabase/migrations/2026-12-05_supabase_free_tier_optimizations.sql", import.meta.url),
  "utf8",
);

// Apply twice to prove idempotency.
await pg.exec(migration);
await pg.exec(migration);

// 1) Verify index changes
const idxRows = (
  await pg.query(
    "select indexname from pg_indexes where schemaname = 'public' order by indexname",
  )
).rows.map((r) => r.indexname);
assert.equal(idxRows.includes("messages_conversation_idx"), false, "duplicate messages_conversation_idx must be dropped");
for (const expected of [
  "messages_conversation_created_idx",
  "conversation_tags_tag_idx",
  "notes_conversation_created_idx",
  "messages_created_at_idx",
  "conversations_qualified_stage_idx",
  "cron_runs_job_created_idx",
]) {
  assert.equal(idxRows.includes(expected), true, `missing index: ${expected}`);
}

// 2) Verify WHEN (direction = 'inbound') triggers
const num1 = (await pg.query("insert into whatsapp_numbers (phone_number_id, display_name) values ('line-1', 'Dungun') returning id")).rows[0].id;
const num2 = (await pg.query("insert into whatsapp_numbers (phone_number_id, display_name) values ('line-2', 'Paka') returning id")).rows[0].id;
const p1 = (await pg.query("insert into contacts (wa_id, name) values ('60110000001', 'Patient A') returning id")).rows[0].id;
const p2 = (await pg.query("insert into contacts (wa_id, name) values ('60110000002', 'Patient B') returning id")).rows[0].id;
const c1a = (await pg.query("insert into conversations (contact_id, whatsapp_number_id) values ($1, $2) returning id", [p1, num1])).rows[0].id;
const c1b = (await pg.query("insert into conversations (contact_id, whatsapp_number_id) values ($1, $2) returning id", [p1, num2])).rows[0].id;
const c2a = (await pg.query("insert into conversations (contact_id, whatsapp_number_id) values ($1, $2) returning id", [p2, num1])).rows[0].id;

// Outbound message mentioning Mounjaro must NOT tag the conversation
await pg.query("insert into messages (conversation_id, direction, body) values ($1, 'outbound', 'Harga Mounjaro RM...')", [c2a]);
const tagsAfterOut = (await pg.query("select count(*)::int as n from conversation_tags where conversation_id = $1", [c2a])).rows[0].n;
assert.equal(tagsAfterOut, 0, "outbound message must not trigger weight-loss tagging");

// Inbound messages: Patient A asks twice on Dungun and once on Paka today; Patient B asks about ketuat (not weight loss) + Wegovy
const nowIso = new Date().toISOString();
await pg.query("insert into messages (conversation_id, direction, body, created_at) values ($1, 'inbound', 'Nak tanya Mounjaro', $2)", [c1a, nowIso]);
await pg.query("insert into messages (conversation_id, direction, body, created_at) values ($1, 'inbound', 'Berapa harga kurus?', $2)", [c1a, nowIso]);
await pg.query("insert into messages (conversation_id, direction, body, created_at) values ($1, 'inbound', 'Ada Mounjaro di Paka?', $2)", [c1b, nowIso]);
await pg.query("insert into messages (conversation_id, direction, body, created_at) values ($1, 'inbound', 'Saya nak buang ketuat', $2)", [c2a, nowIso]);
await pg.query("insert into messages (conversation_id, direction, body, created_at) values ($1, 'inbound', 'Ada Wegovy tak?', $2)", [c2a, nowIso]);

const tagsC1a = (await pg.query("select t.name from conversation_tags ct join tags t on t.id = ct.tag_id where ct.conversation_id = $1", [c1a])).rows.map((r) => r.name);
assert.equal(tagsC1a.includes("weight-loss"), true, "inbound weight-loss message must still tag");
const tagsC2a = (await pg.query("select t.name from conversation_tags ct join tags t on t.id = ct.tag_id where ct.conversation_id = $1", [c2a])).rows.map((r) => r.name);
assert.equal(tagsC2a.includes("minor-surgery"), true, "inbound minor-surgery message must still tag");
assert.equal(tagsC2a.includes("weight-loss"), true, "inbound Wegovy message must still tag");

// 3) Verify get_weight_loss_analytics() RPC exact distinct-patient counts
const { rows } = await pg.query("select * from public.get_weight_loss_analytics(6)");
const totalRow = rows.find((r) => r.period_kind === "total");
assert.equal(totalRow.matched_count, 4, "4 inbound weight-loss messages matched (excluding ketuat and outbound)");
assert.equal(totalRow.patient_count, 2, "2 distinct patients overall");

const dayOverall = rows.filter((r) => r.period_kind === "d" && r.whatsapp_number_id === null);
assert.equal(dayOverall.length, 1);
assert.equal(dayOverall[0].patient_count, 2, "today overall distinct patients must be 2 (Patient A on 2 lines counted once)");

const dayDungun = rows.find((r) => r.period_kind === "d" && r.whatsapp_number_id === num1);
const dayPaka = rows.find((r) => r.period_kind === "d" && r.whatsapp_number_id === num2);
assert.equal(dayDungun.patient_count, 2, "Dungun saw both Patient A and Patient B");
assert.equal(dayPaka.patient_count, 1, "Paka saw Patient A");

console.log("PASS  Supabase free-tier optimizations migration, triggers, indexes, and analytics RPC verified.");
