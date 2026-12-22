// 2026-12-22_members_only.sql on an offline database: whoever is here stays, a
// stranger's account sees nothing, and nobody can promote themselves.
// Run: node scripts/test-members-only.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const pg = new PGlite();
await pg.exec(`
  create role anon; create role authenticated; create role service_role bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb not null default '{}');
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  grant usage on schema auth to authenticated, service_role; grant execute on function auth.uid() to authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  grant usage on schema public to anon, authenticated, service_role;
`);
// the base schema up to its realtime section: the tables, policies and sign-up trigger as they were
const schema = readFileSync(new URL("../supabase/schema.sql", import.meta.url), "utf8")
  .split("--  cron_runs :")[0].replace(/create extension[^;]*;/g, "");
await pg.exec(schema);
await pg.exec(`create table public.bridge_outbox (id uuid primary key default gen_random_uuid(), body text);
  alter table public.bridge_outbox enable row level security;
  create policy bridge_outbox_team on public.bridge_outbox for all to authenticated using (true) with check (true);`);

const signUp = async (email) => (await pg.query(`insert into auth.users (email) values ($1) returning id`, [email])).rows[0].id;
const boss = await signUp("boss@clinic"), agent = await signUp("agent@clinic");
await pg.exec(`insert into public.whatsapp_numbers (phone_number_id, display_name) values ('n1', 'Line');
  insert into public.contacts (wa_id, name) values ('60111', 'A patient');
  insert into public.conversations (contact_id, whatsapp_number_id) select c.id, n.id from public.contacts c, public.whatsapp_numbers n;
  insert into public.messages (conversation_id, direction, body) select id, 'inbound', 'hello' from public.conversations;
  insert into public.bridge_outbox (body) values ('x');`);
const as = async (uid, sql) => {
  await pg.exec(`set role authenticated; select set_config('test.uid', '${uid}', false)`);
  try { return await pg.query(sql); } catch (e) { return { error: e.message }; } finally { await pg.exec(`reset role`); }
};
const seen = async (uid) => {
  const out = [];
  for (const t of ["profiles", "whatsapp_numbers", "contacts", "conversations", "messages", "bridge_outbox"]) out.push((await as(uid, `select * from public.${t}`)).rows?.length ?? "refused");
  return out;
};
const before = await seen(await signUp("stranger-before@x"));
assert.deepEqual(before.slice(2), [1, 1, 1, 1], "the hole being closed: a stranger's account read every chat");
await pg.query(`delete from public.profiles where email = 'stranger-before@x'`);

const migration = readFileSync(new URL("../supabase/migrations/2026-12-22_members_only.sql", import.meta.url), "utf8");
await pg.exec(migration); await pg.exec(migration);

const stranger = await signUp("stranger@x");
assert.deepEqual(await seen(stranger), [0, 0, 0, 0, 0, 0], "a stranger sees nothing");
assert.deepEqual(await seen(agent), [3, 1, 1, 1, 1, 1], "the team sees what it saw");
assert((await as(stranger, `insert into public.contacts (wa_id) values ('60999')`)).error, "a stranger writes nothing");
for (const sql of [`update public.profiles set role = 'admin' where id = '${agent}'`, `update public.profiles set approved = true`, `insert into public.profiles (id) values (gen_random_uuid())`]) {
  assert.match((await as(agent, sql)).error ?? "", /permission denied/, sql);
}
assert.equal((await as(agent, `update public.profiles set full_name = 'Aina' where id = '${agent}' returning full_name`)).rows?.[0]?.full_name, "Aina", "own name still editable");
// what the server does when an admin adds someone, or the CMS sends them
await pg.query(`update public.profiles set approved = true where id = $1`, [stranger]);
assert.deepEqual((await seen(stranger)).slice(2), [1, 1, 1, 1], "approved: a member");
assert.deepEqual((await pg.query(`select role, approved from public.profiles where id = any($1::uuid[]) order by email`, [[boss, agent]])).rows,
  [{ role: "agent", approved: true }, { role: "admin", approved: true }], "everyone already here stays as they were");
console.log("members-only: all checks pass");
