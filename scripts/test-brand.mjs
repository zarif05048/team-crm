// ANOTHER CLINIC'S CRM IS THAT CLINIC'S (lib/brand.ts, lib/brand-check.ts,
// ai/brand-prompt.ts, scripts/new-brand.mjs): nothing Klinik Hijraa-specific
// reaches its patients, its database builds, and a CRM whose settings do not
// belong together keeps its bot silent. Offline.
// Run: node scripts/test-brand.mjs
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { loader, probe } from "./brand-probe.mjs";
import { kit } from "./new-brand.mjs";

let n = 0;
const check = async (label, fn) => { await fn(); n++; console.log("PASS  " + label); };
const HOME_DB = { NEXT_PUBLIC_SUPABASE_URL: "https://ewwzmyzegmjoiqstbjbn.supabase.co" };
const OWN_DB = { NEXT_PUBLIC_SUPABASE_URL: "https://abcdefghijklmnop.supabase.co" };
const settings = {
  code: "SIHAT", name: "Klinik Sihat", bot: "Aina", crm: "https://sihat-crm.vercel.app", cms: "https://klinik-hijraa.onrender.com",
  clinics: [
    { branch: "Kemaman", whatsapp: "012-345 6789", phone: "09-858 0000", address: "Lot 1, Jalan Ujian, Kemaman", hours: "8 pagi hingga 10 malam" },
    { branch: "Kemaman Baru", whatsapp: "019-876 5432" },
  ],
};
const { crm, cms, ...own } = settings;
const SIHAT = { ...OWN_DB, NEXT_PUBLIC_CRM_BRAND: JSON.stringify(own), CMS_REMINDER_TOKEN: "brand.SIHAT.1.x" };
// Hijraa's names, doctors, numbers, places and offers
const HIJRAA = /hijraa|dungun|\bpaka\b|\bhana\b|terengganu|batu 48|santong|9237548|923 7548|5925343|592 5343|848 9906|827 1010|zarif|ashbir|rafiq|fatihah|umairah|nadiah|sakinah|hafizah|sunat|khatan|mounjaro|wegovy|atome|peka|24 ?jam|24 ?hours?\b(?! of)|walk-?in/i;

const theirs = await probe(SIHAT, ["kemaman", "kemaman-baru"]);
await check("another clinic's bot is told nothing of Klinik Hijraa's", () => {
  // the posters stay in the code (the tool that sends them is not offered); intro is the probe's own sentence
  const { leaflets, intro, ...said } = theirs;
  const walk = (v, at) => {
    if (typeof v === "string") { const m = HIJRAA.exec(v.replace(/within \d+ hours|\d+ hours/g, "")); assert(!m, `${at}: …${v.slice(Math.max(0, (m?.index ?? 0) - 60), (m?.index ?? 0) + 60)}…`); }
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) if (!/Marketing/.test(k)) walk(x, `${at}.${k}`);
  };
  walk({ ...said, tools: undefined }, "said");
  walk(loader(SIHAT)("lib/ai/bot").botTools(), "tools");
  assert(!/RM ?\d/.test(theirs.prompt.replace(/anggaran RM60–RM80/g, "")), "no price of anyone's in the instructions");
});
await check("…it carries its own name, branches, numbers and hours, and says when hours are not known", () => {
  for (const s of ["Aina, pembantu AI Klinik Sihat", "Kemaman and Kemaman Baru", "https://wa.me/60123456789", "09-858 0000", "8 pagi hingga 10 malam", "Opening hours: NOT GIVEN"]) assert(theirs.prompt.includes(s), s);
  assert.deepEqual([...loader(SIHAT)("lib/ai/bot").botTools()].map((t) => t.name), ["check_doctor_roster", "book_appointment", "lookup_medication", "alert_staff"]);
});
await check("…its lines, inbox choices and links are its own", () => {
  assert.equal(theirs.names["facebook:kemaman-baru"], "Facebook · Kemaman Baru");
  assert.deepEqual(theirs.badge["WhatsApp Kemaman Baru (bot)"], ["WhatsApp · Kemaman Baru", "wa"]);
  assert.equal(theirs.fixed["from:Klinik Kemaman"], "kemaman");
  assert.equal(theirs.fixed["from:Klinik lain"], null);
  assert.equal(theirs.groups.length, 8);
  assert(theirs.fixed.kemaman[0].endsWith("012-345 6789: https://wa.me/60123456789"));
  assert.equal(loader(SIHAT)("lib/social/lines").stripIntro("Hai! Saya Aina, pembantu AI Klinik Sihat. Boleh datang."), "Boleh datang.");
});
await check("a clinic with one branch and no bot name reads right too", async () => {
  const one = { ...SIHAT, NEXT_PUBLIC_CRM_BRAND: JSON.stringify({ code: "SIHAT", name: "Klinik Sihat", clinics: [own.clinics[0]] }) };
  const p = await probe(one, ["kemaman"]);
  assert(!/undefined|\*\*,|If they are asking about/.test(p.prompt + Object.values(p.notes).filter((x) => typeof x === "string").join()));
  assert.equal(loader(one)("lib/social/lines").stripIntro("Saya pembantu AI Klinik Sihat. Boleh datang."), "Boleh datang.");
});
await check("Klinik Hijraa's bot says what it said before brands (channel notes, line names and fixed sentences, by fingerprint)", async () => {
  const h = await probe(HOME_DB, ["dungun", "paka"]);
  assert(h.prompt.includes("Your name is *Hana*") && h.tools.length === 7 && h.leaflets.sunat_promo);
  assert.deepEqual(h.names["web:paka"], { phoneNumberId: "web:paka", displayName: "Google Chat · Paka", clinic: "Klinik Hijraa 24 Jam Paka", branch: "Paka", site: "https://hijraapaka.github.io/" });
  assert.equal(crypto.createHash("sha256").update(JSON.stringify([h.notes, h.names, h.fixed, h.badge, h.groups])).digest("hex").slice(0, 16), "51f5aa7f8b2e6a3b",
    "a channel note, line name or fixed sentence of Klinik Hijraa's changed. If you meant to change it, put the new value here");
});
await check("settings that do not belong together keep the bot silent", () => {
  const why = (env) => loader(env)("lib/brand-check").brandProblem();
  assert.equal(why(HOME_DB), null);
  assert.equal(why({ ...HOME_DB, CMS_REMINDER_TOKEN: "hijraa-master" }), null);
  assert.equal(why(SIHAT), null);
  const bad = {
    "a new CRM with no settings": OWN_DB,
    "…with its key but no settings": { ...OWN_DB, CMS_REMINDER_TOKEN: "brand.SIHAT.1.x" },
    "pointed at Hijraa's database": { ...SIHAT, ...HOME_DB },
    "holding Hijraa's key": { ...SIHAT, CMS_REMINDER_TOKEN: "hijraa-master" },
    "holding another clinic's key": { ...SIHAT, CMS_REMINDER_TOKEN: "brand.WARIS.1.x" },
    "unreadable settings": { ...SIHAT, NEXT_PUBLIC_CRM_BRAND: "{code:" },
    "calling itself Hijraa": { ...SIHAT, NEXT_PUBLIC_CRM_BRAND: JSON.stringify({ ...own, code: "HIJRAA" }) },
    "no branches": { ...SIHAT, NEXT_PUBLIC_CRM_BRAND: JSON.stringify({ ...own, clinics: [] }) },
    "a WhatsApp number that is not one": { ...SIHAT, NEXT_PUBLIC_CRM_BRAND: JSON.stringify({ ...own, clinics: [{ branch: "A", whatsapp: "nanti" }] }) },
  };
  for (const [name, env] of Object.entries(bad)) assert(why(env), name);
  assert.notEqual(loader({ ...SIHAT, NEXT_PUBLIC_CRM_BRAND: "{code:" })("lib/brand").BRAND.name, "Klinik Hijraa");
});

const k = kit(settings);
await check("the kit: settings to fill, secrets of its own", () => {
  assert.match(k.env, /NEXT_PUBLIC_CRM_BRAND=\{"code":"SIHAT"/);
  assert.match(k.env, /^CMS_REMINDER_TOKEN=$/m);
  assert.notEqual(/CRON_SECRET=(.+)/.exec(k.env)[1], /CRON_SECRET=(.+)/.exec(kit(settings).env)[1]);
  assert(k.sql.includes(/PUSH_NOTIFY_SECRET=(.+)/.exec(k.env)[1]) && k.sql.includes("https://sihat-crm.vercel.app/api/push/notify"));
});
await check("the kit's database builds from nothing, for this clinic's branches, members only", async () => {
  const pg = new PGlite({ extensions: { pg_trgm, pgcrypto } });
  // what a new Supabase project comes with: its API sees no table made later, so the file must open that itself
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb not null default '{}');
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create function auth.role() returns text language sql stable as $$ select 'authenticated'::text $$;
    grant usage on schema auth, public to anon, authenticated, service_role;
    create publication supabase_realtime;
    create schema net; create table net.sent (url text);
    create function net.http_post(url text, headers jsonb, body jsonb) returns bigint language sql as $$ insert into net.sent values (url) returning 1::bigint $$;
    create function net.http_get(url text, timeout_milliseconds int) returns bigint language sql as $$ select 1::bigint $$;
    create schema storage; create table storage.buckets (id text primary key, name text, public boolean);
    create schema cron; create table cron.job (jobid bigserial, jobname text, schedule text, command text); create table cron.job_run_details (end_time timestamptz);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job (jobname, schedule, command) values (n, s, c) returning jobid $$;
    create function cron.unschedule(j bigint) returns boolean language sql as $$ delete from cron.job where jobid = j returning true $$;`);
  await pg.exec(k.sql.replace(/create extension if not exists pg_(net|cron)[^;]*;/gi, ""));
  const q = async (sql) => (await pg.query(sql)).rows;
  await pg.exec(`insert into auth.users (email) values ('owner@sihat'); insert into auth.users (email) values ('stranger@x');`);
  assert.deepEqual((await q(`select role, approved from public.profiles order by email`)), [{ role: "admin", approved: true }, { role: "agent", approved: false }]);
  await pg.exec(`insert into public.channel_accounts (provider, external_id, clinic, access_token) values ('instagram', '1', 'kemaman-baru', 'x');
    insert into public.bot_rules (scope, body) values ('kemaman baru', 'Buka 8 pagi');`);
  await assert.rejects(pg.exec(`insert into public.channel_accounts (provider, external_id, clinic, access_token) values ('facebook', '2', 'dungun', 'x')`));
  await pg.exec(`insert into public.whatsapp_numbers (phone_number_id, display_name) values ('unofficial:1', 'WhatsApp Kemaman');
    insert into public.contacts (wa_id, name) values ('60111', 'P'); insert into public.conversations (contact_id, whatsapp_number_id) select c.id, w.id from public.contacts c, public.whatsapp_numbers w;
    insert into public.messages (conversation_id, direction, type, body) select id, 'inbound', 'text', 'nak kurus' from public.conversations;
    insert into public.notes (conversation_id, body) select id, '🚨 URGENT' from public.conversations;`);
  assert.deepEqual(await q(`select distinct url from net.sent`), [{ url: "https://sihat-crm.vercel.app/api/push/notify" }]);
  assert((await q(`select last_inbound_at from public.conversations`))[0].last_inbound_at, "a message updates its chat");
  await pg.exec(`set role authenticated; select set_config('test.uid', (select id::text from auth.users where email = 'stranger@x'), false)`).catch(() => {});
  await pg.exec("reset role");
  const uid = (await q(`select id from auth.users where email = 'stranger@x'`))[0].id;
  await pg.exec(`select set_config('test.uid', '${uid}', false); set role authenticated`);
  assert.equal((await q(`select 1 from public.messages`)).length, 0, "a stranger reads nothing");
  await pg.exec("reset role");
  assert.deepEqual(await q(`select id, public from storage.buckets where id = 'bot-updates'`), [{ id: "bot-updates", public: false }]);
  await pg.exec("set role authenticated");
  assert.equal((await q(`select 1 from public.marketing_worker`)).length, 0, "the bots' table is for the service key only");
  await pg.exec("reset role");
  const rooms = (await q(`select key || ' ' || id as r from public.team_rooms where key like 'clinical-%' order by key`)).map((r) => r.r);
  assert.deepEqual(rooms, k.brand.clinics.map((c, i) => `clinical-${c.key} 7ea30000-0000-4000-8000-000000000${i ? `1${String(i).padStart(2, "0")}` : "001"}`).sort(), "each branch's clinical team has a chat of its own");
  const open = await q(`select c.relname from pg_class c join pg_namespace s on s.oid = c.relnamespace where s.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity`);
  assert.deepEqual(open, [], "every table is locked");
  const seen = async (role) => (await q(`select c.relname from pg_class c join pg_namespace s on s.oid = c.relnamespace where s.nspname = 'public' and c.relkind = 'r' and not has_table_privilege('${role}', c.oid, 'select')`)).map((r) => r.relname);
  assert.deepEqual(await seen("service_role"), [], "the CRM's server reaches every table");
  assert((await seen("authenticated")).includes("cms_pipeline_booking_receipts"), "what the schema takes away stays away");
});
await check("the settings page for a new clinic exists", () => assert(readFileSync(new URL("../docs/NEW_BRAND.md", import.meta.url), "utf8").includes("new-brand.mjs")));
console.log(`All ${n} brand checks passed.`);
