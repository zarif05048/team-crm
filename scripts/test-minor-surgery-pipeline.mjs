// Minor-surgery board (2026-11-09_minor_surgery_pipeline.sql), on a synthetic
// in-memory database. No Supabase, no real contacts or messages.
// Run: node scripts/test-minor-surgery-pipeline.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { PGlite } from "@electric-sql/pglite";

const compile = (url) =>
  ts.transpileModule(readFileSync(url, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
const loadMod = (url, req) => {
  const exports = {};
  const ctx = vm.createContext({ exports, module: { exports }, require: req });
  vm.runInContext(compile(url), ctx);
  return ctx.module.exports;
};
const pipelinesMod = loadMod(new URL("../src/lib/pipelines.ts", import.meta.url), () => { throw Error("unexpected"); });
const minorSurgeryMod = loadMod(new URL("../src/lib/minor-surgery.ts", import.meta.url), (name) => {
  if (name === "@/lib/pipelines") return pipelinesMod;
  throw Error("unexpected " + name);
});

const pg = new PGlite();
let checks = 0;
const check = (label, actual, expected) => { assert.deepEqual(actual, expected, label); checks++; console.log(`PASS ${label}`); };
const contact = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const conv = (n) => `00000001-0000-4000-8000-${String(n).padStart(12, "0")}`;
const migration = readFileSync(new URL("../supabase/migrations/2026-11-09_minor_surgery_pipeline.sql", import.meta.url), "utf8");

const say = (n, body, created = new Date().toISOString(), direction = "inbound") =>
  pg.query(`INSERT INTO messages (conversation_id, body, created_at, direction) VALUES ($1,$2,$3,$4)`, [conv(n), body, created, direction]);
const state = async (n) => (await pg.query(
  `SELECT c.stage,
     EXISTS (SELECT 1 FROM conversation_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.conversation_id = c.id AND t.name = 'minor-surgery') AS on_board
   FROM conversations c WHERE c.id = $1`, [conv(n)])).rows[0];
const tag = (n, name) => pg.query(`INSERT INTO conversation_tags SELECT $1, id FROM tags WHERE name = $2`, [conv(n), name]);

await pg.exec(`
  CREATE TABLE contacts (id uuid PRIMARY KEY, pipeline_removed_at timestamptz);
  CREATE TABLE conversations (id uuid PRIMARY KEY, contact_id uuid REFERENCES contacts(id), stage text);
  CREATE TABLE tags (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text UNIQUE, color text);
  CREATE TABLE conversation_tags (conversation_id uuid REFERENCES conversations(id), tag_id uuid REFERENCES tags(id), PRIMARY KEY (conversation_id, tag_id));
  CREATE TABLE messages (id uuid DEFAULT gen_random_uuid(), conversation_id uuid REFERENCES conversations(id), direction text, body text, created_at timestamptz);
  CREATE TABLE notes (id uuid DEFAULT gen_random_uuid(), conversation_id uuid REFERENCES conversations(id), body text, created_at timestamptz DEFAULT now());
  INSERT INTO tags (name, color) VALUES ('weight-loss', '#16a34a'), ('staff', '#64748b');`);
for (let n = 1; n <= 9; n++) {
  await pg.query(`INSERT INTO contacts (id) VALUES ($1)`, [contact(n)]);
  await pg.query(`INSERT INTO conversations VALUES ($1,$2,'qualified')`, [conv(n), contact(n)]);
}
// before the migration: an enquiry 10 days ago (backfilled) and one 90 days ago (left off)
await say(1, "Berapa harga buang ketuat?", new Date(Date.now() - 10 * 864e5).toISOString());
await say(2, "Nak buang sista kat belakang", new Date(Date.now() - 90 * 864e5).toISOString());
// a weight-loss card asking about a lipoma 5 days ago keeps its stage
await tag(3, "weight-loss");
await pg.query(`UPDATE conversations SET stage = 'booking' WHERE id = $1`, [conv(3)]);
await say(3, "Boleh buang lipoma sekali?", new Date(Date.now() - 5 * 864e5).toISOString());
// a staff member asking is never a prospect
await tag(4, "staff");
await say(4, "Dr, bisul kat kaki boleh toreh?", new Date(Date.now() - 3 * 864e5).toISOString());

await pg.exec(migration);
await pg.exec(migration);   // safe to run twice

for (const [body, yes] of [
  ["Berapa harga buang ketuat?", true], ["nak buang tahi lalat", true], ["skin tag kat leher", true],
  ["ada sista kecil", true], ["lipoma", true], ["benjol kat tangan", true], ["bisul bernanah", true],
  ["kuku masuk isi", true], ["ingrown toenail", true], ["chalazion mata", true], ["pembedahan kecil", true],
  ["minor surgery price?", true], ["Hi assistant", false], ["Assalamualaikum doktor", false],
  ["Nak sunat anak", false], ["Mounjaro harga?", false], ["moleculer", false],
]) check(`classifier: ${body}`, (await pg.query(`SELECT is_minor_surgery_enquiry($1) AS y`, [body])).rows[0].y, yes);

check("backfill: a 10-day-old enquiry is on the board, in New", await state(1), { stage: "new", on_board: true });
check("backfill: a 90-day-old enquiry is left off", await state(2), { stage: "qualified", on_board: false });
check("backfill: a weight-loss card joins the board but keeps its stage", await state(3), { stage: "booking", on_board: true });
check("backfill: staff are skipped", await state(4), { stage: "qualified", on_board: false });

await say(5, "Doktor, saya nak tanya pasal buang kutil");
check("new enquiry: tagged and starts in New", await state(5), { stage: "new", on_board: true });
await pg.query(`UPDATE conversations SET stage = 'booking' WHERE id = $1`, [conv(5)]);
await say(5, "ketuat tu dah makin besar");
check("a second message never resets a stage staff moved", await state(5), { stage: "booking", on_board: true });
await say(6, "buang ketuat?", new Date().toISOString(), "outbound");
check("the clinic's own messages do not tag", await state(6), { stage: "qualified", on_board: false });
await say(7, "Hi, waktu buka bila?");
check("an ordinary question does not tag", await state(7), { stage: "qualified", on_board: false });

// removal: older/replayed messages stay off, a fresh enquiry comes back
const removedAt = new Date(Date.now() - 60_000).toISOString();
await pg.query(`UPDATE contacts SET surgery_removed_at = $2 WHERE id = $1`, [contact(8), removedAt]);
await say(8, "nak cabut kuku", new Date(Date.now() - 120_000).toISOString());
check("removed: a message from before the removal stays off", await state(8), { stage: "qualified", on_board: false });
await say(8, "nak cabut kuku jari kaki");
check("removed: a fresh enquiry puts them back in New", await state(8), { stage: "new", on_board: true });
check("removed: the marker is cleared", (await pg.query(`SELECT surgery_removed_at FROM contacts WHERE id = $1`, [contact(8)])).rows[0].surgery_removed_at, null);
check("the weight-loss removal marker is a different column, untouched",
  (await pg.query(`SELECT pipeline_removed_at FROM contacts WHERE id = $1`, [contact(8)])).rows[0].pipeline_removed_at, null);

// 2026-12-05 specific minor-surgery subtype tags: Sunat, Chalazion, Lump and Bumps, Others.
const subtagMigration = readFileSync(new URL("../supabase/migrations/2026-12-05_minor_surgery_subtags.sql", import.meta.url), "utf8");
// Simulate an existing sunat booking thread whose latest message is just "Ok"
await tag(9, "minor-surgery");
await pg.query(`INSERT INTO notes (conversation_id, body) VALUES ($1, 'Procedure: Sunat kanak-kanak')`, [conv(9)]);
await say(9, "Ok");

await pg.exec(subtagMigration);
await pg.exec(subtagMigration); // idempotent

const subtags = async (n) => (await pg.query(
  `SELECT t.name FROM conversation_tags ct JOIN tags t ON t.id = ct.tag_id
   WHERE ct.conversation_id = $1 AND t.name LIKE 'minor-surgery:%' ORDER BY t.name`, [conv(n)])).rows.map((r) => r.name);

check("backfill: ketuat thread gets Lump and Bumps", await subtags(1), ["minor-surgery:lump-and-bumps"]);
check("backfill: lipoma thread gets Lump and Bumps", await subtags(3), ["minor-surgery:lump-and-bumps"]);
check("backfill: cabut kuku thread gets Others", await subtags(8), ["minor-surgery:others"]);
check("backfill: sunat booking thread (even with last message Ok) gets Sunat", await subtags(9), ["minor-surgery:sunat"]);

// New inbound chalazion enquiry gets Chalazion automatically; upgrading Others -> Chalazion works.
await pg.query(`INSERT INTO contacts (id) VALUES ($1)`, [contact(10)]);
await pg.query(`INSERT INTO conversations VALUES ($1,$2,'qualified')`, [conv(10), contact(10)]);
await say(10, "Berapa kos pembedahan kecil?");
check("new generic enquiry gets Others", await subtags(10), ["minor-surgery:others"]);
await say(10, "Mata ada ketumbit chalazion");
check("later specific message upgrades Others -> Chalazion", await subtags(10), ["minor-surgery:chalazion"]);

// Verify SQL classifier and TypeScript classifier agree on all 4 categories.
for (const [text, expectedKey, expectedTag] of [
  ["Permintaan sunat anak di Paka", "sunat", "minor-surgery:sunat"],
  ["Nak buat khatan smart klamp", "sunat", "minor-surgery:sunat"],
  ["Chalazion removal mata kanan", "chalazion", "minor-surgery:chalazion"],
  ["Ada ketumbit / benjol di kelopak mata", "chalazion", "minor-surgery:chalazion"],
  ["Lipoma kat belakang", "lump-and-bumps", "minor-surgery:lump-and-bumps"],
  ["Ada cyst / ketulan kecil di tangan", "lump-and-bumps", "minor-surgery:lump-and-bumps"],
  ["Nak buang tahi lalat / skin tag", "lump-and-bumps", "minor-surgery:lump-and-bumps"],
  ["Ingrown toenail / cabut kuku", "others", "minor-surgery:others"],
  ["Bisul bernanah nak toreh", "others", "minor-surgery:others"],
  ["Minor surgery price?", "others", "minor-surgery:others"],
]) {
  check(`TS classify: ${text}`, minorSurgeryMod.classifyMinorSurgery(text), expectedKey);
  check(`SQL classify: ${text}`, (await pg.query(`SELECT classify_minor_surgery($1) AS t`, [text])).rows[0].t, expectedTag);
}

// Verify UI bubble formatting replaces generic `minor-surgery` with one crisp label.
const formatted = minorSurgeryMod.formatConversationTags(
  [
    { id: "1", name: "booking", color: "#0ea5e9" },
    { id: "2", name: "minor-surgery", color: "#0d9488" },
    { id: "3", name: "minor-surgery:chalazion", color: "#7c3aed" },
  ],
  "Ok",
);
check("UI bubble collapses minor-surgery + subtag into single Chalazion bubble",
  JSON.parse(JSON.stringify(formatted.map((t) => ({ name: t.name, cat: t.minorSurgeryCategory ?? null })))),
  [{ name: "booking", cat: null }, { name: "Chalazion", cat: "chalazion" }]);

const formattedFallback = minorSurgeryMod.formatConversationTags(
  [{ id: "2", name: "minor-surgery", color: "#0d9488" }],
  "Permintaan sunat untuk anak",
);
check("UI bubble falls back to Sunat from message preview before backfill",
  JSON.parse(JSON.stringify(formattedFallback.map((t) => t.name))), ["Sunat"]);

const formattedOthers = minorSurgeryMod.formatConversationTags(
  [{ id: "2", name: "minor-surgery", color: "#0d9488" }, { id: "3", name: "minor-surgery:others", color: "#4f46e5" }],
  "cabut kuku",
);
check("UI bubble displays Minor Surgery (Others) for others category",
  JSON.parse(JSON.stringify(formattedOthers.map((t) => t.name))), ["Minor Surgery (Others)"]);

console.log(`\nAll ${checks} minor-surgery pipeline checks passed.`);
