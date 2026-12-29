// The Team column and tagging (owner, 29 Dec 2026), offline: src/lib/team.ts,
// and 2026-12-29_team_inbox.sql + _team_chat.sql on a throwaway database — nothing is sent.
// Run: node scripts/test-team-inbox.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { PGlite } from "@electric-sql/pglite";

const file = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const load = (clinics) => { const mod = { exports: {} }; vm.runInNewContext(ts.transpileModule(file("src/lib/team.ts"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, { module: mod, exports: mod.exports, Set, require: () => ({ BRAND: { clinics }, clinicIn: (s) => clinics.find((c) => (s ?? "").includes(c.branch)) ?? null }) }); return mod.exports; };
const T = load([{ key: "dungun", branch: "Dungun" }, { key: "paka", branch: "Paka" }]);
let n = 0;
const check = async (label, fn) => { await fn(); n++; console.log("PASS  " + label); };
const eq = (a, b, m) => assert.deepEqual(JSON.parse(JSON.stringify(a)), b, m);
const team = (k) => T.TEAMS.find((t) => t.key === k).id;

const pg = new PGlite();
await pg.exec(`
  create role anon; create role authenticated; create role service_role bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb not null default '{}');
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  grant usage on schema auth to authenticated, service_role; grant execute on function auth.uid() to authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  grant usage on schema public to anon, authenticated, service_role;`);
await pg.exec(file("supabase/schema.sql").split("--  cron_runs :")[0].replace(/create extension[^;]*;/g, ""));
await pg.exec("create table public.bridge_outbox (id uuid primary key default gen_random_uuid(), body text); alter table public.bridge_outbox enable row level security;");
const signUp = async (email) => (await pg.query("insert into auth.users (email) values ($1) returning id", [email])).rows[0].id;
const aina = await signUp("aina@x"), farid = await signUp("farid@x"), siti = await signUp("siti@x");
await pg.exec(file("supabase/migrations/2026-12-22_members_only.sql"));
const sql = file("supabase/migrations/2026-12-29_team_inbox.sql");
await pg.exec(sql); await pg.exec(sql); // safe to run twice
const stranger = await signUp("stranger@x");
await pg.exec(`insert into public.whatsapp_numbers (phone_number_id, display_name) values ('n1', 'Line');
  insert into public.contacts (wa_id, name) values ('60111', 'A patient');
  insert into public.conversations (contact_id, whatsapp_number_id) select c.id, n.id from public.contacts c, public.whatsapp_numbers n;`);
const chat = (await pg.query("select id from public.conversations")).rows[0].id;
const as = async (uid, q, args) => {
  await pg.exec(`set role authenticated; select set_config('test.uid', '${uid}', false)`);
  try { return (await pg.query(q, args)).rows; } catch (e) { return { error: e.message }; } finally { await pg.exec("reset role"); }
};
const people = [{ id: aina, name: "Nur Aina", teams: ["clinical-dungun"] }, { id: farid, name: "Farid", teams: ["finance"] }, { id: siti, name: "Siti", teams: ["finance", "stock"] }];
const by = (id) => people.find((p) => p.id === id);
const note = async (who, text) => (await as(who, "select public.add_team_note($1, $2, $3, $4) as r", [chat, text, T.tagsIn(text, T.taggables(people)), T.idsFor(by(who))]))[0].r;
const items = async () => (await as(aina, "select * from public.team_items order by updated_at desc")).map((i) => ({ ...i, updated_at: i.updated_at.toISOString() }));
const view = async (v, who) => T.viewItems(await items(), v === "mine" ? T.idsFor(by(who)) : T.viewIds(v, people)).length;

await check("tags are read from the words: typed or picked, any case, never an e-mail address", () => {
  const all = T.taggables(people);
  eq(T.tagsIn("@Finance boleh semak? cc @nuraina", all), [team("finance"), aina]);
  eq(T.tagsIn("@ClinicalDungun, @clinicalpaka tolong", all), [team("clinical-dungun"), team("clinical-paka")]);
  eq(T.tagsIn("mail aina@finance.com or @nobody", all), []);
  eq(T.typingTag("tolong @fin"), "fin"); eq(T.typingTag("a@fin"), null); eq(T.typingTag("hi @"), "");
});
await check("two people of one name: the one picked, or both when nobody was", () => {
  const all = T.taggables([{ id: "a", name: "Siti", teams: [] }, { id: "b", name: "Siti", teams: [] }]);
  eq(T.tagsIn("@Siti", all, ["b"]), ["b"]); eq(T.tagsIn("@Siti", all), ["a", "b"]);
});
await check("a CMS role becomes its department, clinical by branch; an admin's is none", () => {
  eq(["PANEL", "HR", "finance", "STOCK", "MARKETING_PROJECT", "ADMIN", undefined].map((r) => T.teamsOfCmsRole(r, "Klinik Hijraa 24JAM Dungun")), [["panel"], ["hr"], ["finance"], ["stock"], ["marketing"], [], []]);
  eq(["Klinik Hijraa 24JAM Dungun", "Klinik Hijraa 24JAM Paka", ""].map((b) => T.teamsOfCmsRole("CLINICAL", b)), [["clinical-dungun"], ["clinical-paka"], ["clinical-dungun", "clinical-paka"]]);
});
await check("a clinic with one branch has one clinical team, and no two teams share an id", () => {
  const one = load([{ key: "sihat", branch: "Sihat" }]);
  eq(one.TEAMS.map((t) => t.label), ["Clinical staff", "Panel", "HR", "Finance", "Stock", "Marketing", "BOD"]);
  eq(one.teamsOfCmsRole("CLINICAL", "Klinik Sihat"), ["clinical"]);
  eq(T.TEAMS.map((t) => t.label), ["Clinical Dungun", "Clinical Paka", "Panel", "HR", "Finance", "Stock", "Marketing", "BOD"]);
  eq(new Set(T.TEAMS.map((t) => t.id)).size, 8);
  assert.ok(T.TEAMS.every((t) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(t.id)));
});
await check("tagging Finance puts the chat in Finance's inbox and its people's, once", async () => {
  eq(await note(aina, "@Finance dah bayar?"), [team("finance")]);
  eq([await view(team("finance"), aina), await view("mine", farid), await view("mine", siti), await view("mine", aina), await view(team("hr"), aina)], [1, 1, 1, 0, 0]);
  eq(T.peopleFor([team("finance")], people).map((p) => p.name), ["Farid", "Siti"]);
  eq((await as(farid, "select mentions from public.notes"))[0].mentions, [team("finance")]);
});
await check("opening the chat makes it seen for that person only", async () => {
  await as(farid, "select public.team_seen($1, $2)", [chat, T.idsFor(by(farid))]);
  eq([T.unseen(await items(), T.idsFor(by(farid)), farid), T.unseen(await items(), T.idsFor(by(siti)), siti)], [0, 1]);
});
await check("a reply with no tag goes back to whoever asked", async () => {
  eq(await note(farid, "Sudah, resit ada"), [aina]);
  eq([await view("mine", aina), await view(team("clinical-dungun"), aina)], [1, 1]); // in her team's inbox
  eq(await note(siti, "ok @Siti"), [aina]); // never to oneself
});
await check("Done takes it out of that inbox alone; a new tag brings it back as new", async () => {
  await as(farid, "update public.team_items set done_at = now(), done_by = $1 where to_id = $2", [farid, team("finance")]);
  const open = async () => (await items()).filter((i) => !i.done_at).map((i) => i.to_id);
  eq(await open(), [aina]);
  eq(await note(farid, "nota biasa"), []); // the question is closed: nobody is bothered
  await note(aina, "@finance sekali lagi");
  eq((await open()).sort(), [aina, team("finance")].sort());
  eq(T.unseen(await items(), T.idsFor(by(farid)), farid), 1);
});
await check("someone who is not a member reads nothing, tags nobody, and picks no team", async () => {
  eq(await as(stranger, "select * from public.team_items"), []);
  assert.ok((await as(stranger, "select public.add_team_note($1, 'x', $2, '{}')", [chat, [aina]])).error);
  assert.match((await as(farid, "update public.profiles set teams = '{hr}'")).error, /permission denied/);
});
await check("a long note is kept whole; the inbox holds its start", async () => {
  await note(aina, "@HR " + "x".repeat(900));
  eq((await pg.query("select max(length(body))::int as a from public.team_items")).rows[0].a, 200);
  eq((await pg.query("select max(length(body))::int as a from public.notes")).rows[0].a, 904);
});
await check("a clinical tag goes by the roster, the others to who is signed in", () => {
  const people = [{ id: "pc", name: "Clinical", teams: ["clinical-dungun"] }, { id: "siti", name: "Siti", teams: ["clinical-dungun"], portal: "1-55" }, { id: "fin", name: "Finance", teams: ["finance"] }, { id: "me", name: "Me", teams: ["finance"] }];
  const r = (ids, me = "me") => T.tagRoutes(ids, people, me);
  eq(r([team("clinical-dungun")]), { clinics: ["Dungun"], sids: [], devices: [], without: ["pc"] });
  eq(r([team("clinical-paka"), team("finance")]), { clinics: ["Paka"], sids: [], devices: ["fin"], without: ["fin"] });
  eq(r(["siti", "pc"]), { clinics: [], sids: ["1-55"], devices: ["pc"], without: ["pc"] }, "by name");
  eq(r(["siti"], "siti").sids, [], "never the writer");
  eq(load([{ key: "one", branch: "Kota" }]).tagRoutes([team("clinical-dungun")], [], "me").clinics, [""], "a clinic with one branch");
});
// THE TEAM CHATS (2026-12-29_team_chat.sql)
const chatSql = file("supabase/migrations/2026-12-29_team_chat.sql");
await pg.exec(chatSql); await pg.exec(chatSql);
const say = (who, room, body, as_ = who) => as(who, "insert into public.team_messages (room, author_id, body) values ($1, $2, $3) returning id", [room, as_, body]);
const unread = async (who) => Object.fromEntries((await as(who, "select * from public.team_chat_unread($1)", [T.roomsFor(by(who))])).map((r) => [T.roomOf(r.room).label, r.n]));
await check("a team's chat is new for that team, the Everyone chat for all, never one's own words", async () => {
  await say(aina, team("finance"), "bila gaji masuk?"); await say(farid, T.EVERYONE, "esok cuti umum"); await say(farid, T.EVERYONE, "klinik buka seperti biasa");
  eq([await unread(farid), await unread(siti), await unread(aina)], [{ Finance: 1 }, { Finance: 1, Everyone: 2 }, { Everyone: 2 }]);
});
await check("reading a chat clears it for that person; a new message counts again", async () => {
  await as(siti, "select public.team_chat_read($1)", [T.EVERYONE]);
  eq([await unread(siti), await unread(aina)], [{ Finance: 1 }, { Everyone: 2 }]);
  await say(aina, T.EVERYONE, "ok");
  eq(await unread(siti), { Finance: 1, Everyone: 1 });
});
await check("someone who asked in another team's chat sees the answer as new", async () => {
  await say(farid, team("finance"), "hari Jumaat");
  eq((await unread(aina)).Finance, 1);
});
await check("nobody writes as another, edits, deletes, reads another's marks, or invents a room", async () => {
  assert.ok((await say(siti, T.EVERYONE, "x", farid)).error);
  assert.ok((await as(farid, "update public.team_messages set body = 'x'")).error);
  assert.ok((await as(farid, "delete from public.team_messages")).error);
  assert.ok((await say(farid, "11111111-0000-4000-8000-000000000000", "x")).error);
  assert.ok((await say(farid, T.EVERYONE, "")).error);
  eq(await as(farid, "select profile_id from public.team_reads where profile_id <> $1", [farid]), []);
});
await check("a stranger reads and writes nothing in the chats", async () => {
  eq([await as(stranger, "select * from public.team_messages"), await as(stranger, "select * from public.team_chat_unread($1)", [[T.EVERYONE]])], [[], []]);
  assert.ok((await say(stranger, T.EVERYONE, "hi")).error);
});
await check("whose phone a message reaches: clinical by the roster, the rest by who is signed in", () => {
  const all = [{ id: "pc", name: "Clinical", teams: ["clinical-dungun"] }, { id: "siti", name: "Siti", teams: ["clinical-dungun"], portal: "1-55" }, { id: "fin", name: "Finance", teams: ["finance"] }, { id: "boss", name: "Boss", teams: ["bod"] }];
  const r = (room, writers, me) => T.tagRoutes(T.roomIds(room, writers, all), all, me);
  eq(r(T.EVERYONE, ["siti"], "boss"), { clinics: ["Dungun", "Paka"], sids: [], devices: ["fin"], without: ["pc", "fin"] });
  eq(r(team("clinical-dungun"), ["siti", "pc", "fin"], "boss"), { clinics: ["Dungun"], sids: [], devices: [], without: ["pc"] });
  eq(r(team("finance"), ["siti", "boss"], "fin"), { clinics: [], sids: [], devices: ["boss"], without: ["boss"] });
});
await check("each person sees their own team; BOD every team", () => {
  const seen = (...teams) => T.teamsSeen({ teams }).map((t) => t.key);
  eq([seen("finance"), seen(), seen("bod").length], [["finance"], [], 8]);
  eq([T.mayEnter(team("hr"), { teams: ["finance"] }), T.mayEnter(T.EVERYONE, { teams: [] }), T.mayEnter(team("hr"), { teams: ["bod"] }), T.mayEnter(team("bod"), { teams: ["hr"] })], [false, true, true, false]);
  eq(T.cleanTeams(["bod", "hr"]), ["hr"], "BOD is never chosen");
});
// 2026-12-29_team_private.sql: the database holds the same rule
const priv = file("supabase/migrations/2026-12-29_team_private.sql");
await pg.exec(priv); await pg.exec(priv);
await pg.query("update public.profiles set teams = '{clinical-dungun}', role = 'agent' where id = $1", [aina]);
await pg.query("update public.profiles set teams = '{finance}', role = 'agent' where id = $1", [farid]);
await pg.query("update public.profiles set teams = null, role = 'admin' where id = $1", [siti]);
const rooms = async (who) => [...new Set((await as(who, "select room from public.team_messages")).map((r) => T.roomOf(r.room).label))].sort();
await check("the database gives a team's chat to that team and BOD alone", async () => {
  await say(siti, team("clinical-paka"), "untuk Paka");
  eq([await rooms(aina), await rooms(farid), await rooms(siti), await rooms(stranger)], [["Everyone"], ["Everyone", "Finance"], ["Clinical Paka", "Everyone", "Finance"], []]);
  assert.ok((await say(aina, team("finance"), "x")).error); assert.ok(!(await say(aina, team("clinical-dungun"), "ok")).error);
  assert.ok((await as(aina, "select * from public.team_rooms")).error);
});
await check("the script's list of teams is the CRM's own", async () => {
  const list = (await pg.query("select key, id from public.team_rooms where key <> 'clinical'")).rows;
  eq(list.map((r) => `${r.key} ${r.id}`).sort(), [...T.TEAMS.map((t) => `${t.key} ${t.id}`)].sort());
});
// 2026-12-29_team_edit.sql
const edit = file("supabase/migrations/2026-12-29_team_edit.sql");
await pg.exec(edit); await pg.exec(edit);
const change = (who, id, body) => as(who, "select * from public.change_team_message($1, $2)", [id, body]);
await check("one's own message is edited and deleted; nobody else's is, not even by BOD", async () => {
  const [{ id }] = await say(farid, T.EVERYONE, "mesyuarat pukul 2");
  assert.ok((await change(siti, id, "x")).error); assert.ok((await change(aina, id, null)).error); assert.ok((await change(stranger, id, "x")).error);
  const [m] = await change(farid, id, "mesyuarat pukul 3");
  eq([m.body, !!m.edited_at, m.deleted_at], ["mesyuarat pukul 3", true, null]);
  assert.ok((await change(farid, id, "")).error); assert.ok((await change(farid, id, "x".repeat(2001))).error);
  await as(aina, "select public.team_chat_read($1)", [T.EVERYONE]);
  const [{ id: b }] = await say(farid, T.EVERYONE, "silap hantar");
  const before = (await unread(aina)).Everyone; await change(farid, b, null);
  eq([before, (await unread(aina)).Everyone ?? 0], [1, 0], "a deleted message is not new to anyone");
  eq((await pg.query("select body from public.team_messages where id = $1", [b])).rows[0].body, "", "its words are gone");
  assert.ok((await change(farid, b, "kembali")).error);
  assert.ok((await as(farid, "update public.team_messages set body = 'x'")).error);
});
await check("a message shows as it was last changed, whichever copy came first", () => {
  const m = (more) => ({ id: "1", room: "r", author_id: "a", body: "lama", created_at: "2026-12-29T01:00:00", edited_at: null, deleted_at: null, ...more });
  const edited = m({ body: "baru", edited_at: "2026-12-29T01:05:00" });
  eq([T.joinMessages([edited], [m()])[0].body, T.joinMessages([m()], [edited])[0].body, T.joinMessages([m()], [m({ id: "0", created_at: "2026-12-29T00:00:00" })]).map((x) => x.id)], ["baru", "baru", ["0", "1"]]);
});
// 2026-12-29_team_notes.sql
const notesSql = file("supabase/migrations/2026-12-29_team_notes.sql");
await pg.exec(notesSql); await pg.exec(notesSql);
const all = T.taggables(people), notesOf = async () => (await pg.query("select * from public.notes order by created_at desc, id")).rows;
const editNote = async (who, id, text) => {
  const old = (await notesOf()).find((x) => x.id === id), was = T.tagsIn(old.body, all, old.mentions), now = T.tagsIn(text, all, old.mentions);
  return as(who, "select public.change_note($1, $2, $3, $4) as r", [id, text, now.filter((x) => !was.includes(x)), was.filter((x) => !now.includes(x))]);
};
const open = async (id) => (await items()).filter((i) => i.to_id === id && !i.done_at).map((i) => i.body);
await check("one's own note is edited, and its tags follow the words", async () => {
  await pg.exec("delete from public.team_items");
  await note(aina, "@Finance resit belum masuk");
  const { id } = (await notesOf()).find((x) => x.body === "@Finance resit belum masuk");
  eq((await editNote(aina, id, "@Finance resit belum masuk, RM50"))[0].r, [], "nobody new is told");
  eq(await open(team("finance")), ["@Finance resit belum masuk, RM50"]);
  eq((await editNote(aina, id, "@HR resit belum masuk"))[0].r, [team("hr")]);
  eq([await open(team("finance")), await open(team("hr"))], [[], ["@HR resit belum masuk"]]);
  const m = (await notesOf()).find((x) => x.id === id);
  eq([m.mentions, !!m.edited_at, m.author_id], [[team("hr")], true, aina]);
  // a later note of the same tag is not taken away by editing the earlier one
  await note(aina, "@HR kedua"); await editNote(aina, id, "tanpa tag");
  eq(await open(team("hr")), ["@HR kedua"]);
});
await check("nobody else's note is changed, by any road; adding and reading go on", async () => {
  const { id } = (await notesOf()).find((x) => x.body === "tanpa tag");
  for (const who of [farid, siti, stranger]) assert.ok((await editNote(who, id, "x")).error);
  assert.ok((await editNote(aina, id, "  ")).error);
  for (const who of [siti, aina]) { await as(who, "update public.notes set body = 'x'"); await as(who, "delete from public.notes"); }
  eq((await notesOf()).find((x) => x.id === id).body, "tanpa tag");
  const bot = (await pg.query("insert into public.notes (conversation_id, body) values ($1, 'bot') returning id", [chat])).rows[0].id;
  assert.ok((await editNote(aina, bot, "x")).error, "a bot's note is nobody's to change");
  eq([(await as(farid, "select 1 from public.notes")).length > 2, (await as(stranger, "select 1 from public.notes")).length], [true, 0]);
  await note(farid, "nota baru"); assert.ok((await notesOf()).some((x) => x.body === "nota baru"));
});
await check("the pencil: own hand-written notes, once the database can", () => {
  const c = (more, me = "a") => T.canEditNote({ author_id: "a", body: "x", edited_at: null, ...more }, me);
  eq([c({}), c({}, "b"), c({ author_id: null }), c({}, null), c({ edited_at: undefined }), c({ body: "🔪 Minor surgery / procedure booked" })], [true, false, false, false, false, false]);
});
console.log(`${n} checks passed.`);
await pg.close();
