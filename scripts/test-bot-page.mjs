// The Bot page: boxes to rows and back, the actions on a real database, who
// may use them, and a test chat that reaches nobody. Offline.
// Run: node scripts/test-bot-page.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { PGlite } from "@electric-sql/pglite";

const compile = (f) => ts.transpileModule(readFileSync(f, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const load = (file, req, extra = {}) => {
  const mod = { exports: {} };
  vm.runInNewContext(compile(file), { module: mod, exports: mod.exports, require: req, console: { log() {}, warn() {}, error() {} }, process: { env: {} }, setTimeout, clearTimeout, Date, URL, AbortSignal, Intl, ...extra });
  return mod.exports;
};
let n = 0;
const check = async (what, fn) => { await fn(); n++; console.log(`PASS ${what}`); };
const plain = (x) => JSON.parse(JSON.stringify(x));

const brand = load("src/lib/brand.ts", () => ({}));
const other = brand.parseBrand(JSON.stringify({ code: "SIHAT", name: "Klinik Sihat", bot: "Aina", clinics: [{ branch: "Kemaman", whatsapp: "0123456789" }, { branch: "Kemaman Baru", whatsapp: "0198765432" }] })).brand;
const rules = load("src/lib/ai/bot-rules.ts", () => ({}));
const page = load("src/lib/bot-page.ts", (p) => (p === "./brand" ? brand : rules));
const day = (d) => new Date(Date.now() + 8 * 3_600_000 + d * 864e5).toISOString().slice(0, 10);

await check("a box becomes a row and comes back the same", () => {
  for (const box of [{ section: "promotion", title: "Jom Sunat", text: "RM250\nclamp", until: day(3), scope: "all" }, { section: "question", title: "Boleh bawa anak?: ya", text: "Boleh", until: "", scope: "dungun" }, { section: "other", title: "Housecall suspended", text: "x", until: "", scope: "whatsapp" }]) {
    const { row } = page.rowOf(box), back = page.boxOf(row);
    assert.deepEqual(plain({ ...back, scope: row.scope }), { flyers: [], ...box });
  }
});
const PIC = "https://abc.supabase.co/storage/v1/object/public/bot-flyers/11-aa.jpg", PIC2 = PIC.replace("11", "22");
await check("the PDF reader's decoders are the installed version's", () => {
  for (const [f, dir] of [["openjpeg.wasm", "wasm"], ["jbig2.wasm", "wasm"], ["qcms_bg.wasm", "wasm"]]) assert(readFileSync(`public/pdfjs/${f}`).equals(readFileSync(`node_modules/pdfjs-dist/${dir}/${f}`)), `copy ${f} again`);
});
await check("flyers: kept with the box, unseen by the model, gone with the promotion, ours only", () => {
  const box = { section: "promotion", title: "Gula", text: "Free\n\ntest", until: day(1), scope: "all", flyers: [PIC, PIC2] };
  const { row } = page.rowOf(box); assert.deepEqual(plain({ ...page.boxOf(row), scope: "all" }), box);
  const t = rules.formatBotRules([{ id: 7, ...row }]); assert(!t.includes("http") && t.includes("send_flyer with flyer 7"));
  assert.deepEqual(plain(rules.formatFlyers([{ id: 7, ...row }])), [{ id: 7, title: "Gula", urls: [PIC, PIC2] }]);
  assert.equal(rules.formatFlyers([{ id: 7, ...page.rowOf({ ...box, until: day(-1) }).row }]).length, 0);
  assert(page.rowOf({ ...box, flyers: ["https://evil.example/a.jpg"] }).error && page.rowOf({ ...box, flyers: [`${PIC}\nValid until: 2020-01-01`] }).error && page.rowOf({ ...box, flyers: [1, 2, 3, 4].map((n) => PIC.replace("11", `${n}`)) }).error);
});
await check("bad boxes are refused in plain words", () => {
  const ok = { section: "policy", title: "a", text: "b", until: "", scope: "all" };
  for (const bad of [{ title: " " }, { text: "" }, { until: "31/12/2026" }, { scope: "kemaman" }, { text: "x".repeat(3001) }, { title: "x".repeat(130) }]) assert(page.rowOf({ ...ok, ...bad }).error, JSON.stringify(bad));
  assert(page.rowOf({ ...ok, scope: "kemaman baru" }, other).row && page.rowOf({ ...ok, scope: "dungun" }, other).error, "another clinic's own branches only");
});
await check("the lock is last, an ended promotion is gone, today's stays", () => {
  const t = rules.formatBotRules([{ id: 1, kind: "knowledge", title: "Promotion: a", body: `old\nValid until: ${day(-1)}` }, { id: 2, kind: "knowledge", title: "Promotion: b", body: `new\nValid until: ${day(0)}` }]);
  assert(t.endsWith(rules.LOCKED_RULES) && !t.includes("Promotion: a") && t.includes("Promotion: b"));
});
await check("a full bot is measured by its fullest line", () => {
  const r = (scope, len, active = true) => ({ scope, title: "", body: "x".repeat(len), active });
  assert(page.fullness([r("dungun", 15000), r("paka", 15000)]) < 1);
  assert(page.fullness([r("all", 9000), r("paka", 9000)]) > 1);
  assert(page.fullness([r("all", 9000), r("paka", 9000, false)]) < 1);
});

// ---- the actions, on the real tables
const pg = new PGlite();
await pg.exec(readFileSync("supabase/migrations/2026-11-01_bot_rules.sql", "utf8"));
const COLS = new Set(["kind", "scope", "title", "body", "priority", "active", "updated_by"]);
function from(table) {   // just enough of supabase-js for actions.ts
  let op = "select", vals = {}; const where = []; let one = false;
  const q = {
    select: () => q, order: () => q, limit: () => q, maybeSingle: () => { one = true; return q; },
    insert: (v) => { op = "insert"; vals = v; return q; }, update: (v) => { op = "update"; vals = v; return q; }, delete: () => { op = "delete"; return q; },
    eq: (k, v) => { where.push([k, v]); return q; },
    then: async (ok) => {
      try {
        const args = [], p = (v) => `$${args.push(v)}`;
        const keys = Object.keys(vals).filter((k) => vals[k] !== undefined); keys.forEach((k) => assert(COLS.has(k), k));
        let sql = op === "insert" ? `insert into ${table} (${keys}) values (${keys.map((k) => p(vals[k]))})`
          : op === "update" ? `update ${table} set ${keys.map((k) => `${k} = ${p(vals[k])}`)}` : op === "delete" ? `delete from ${table}` : `select * from ${table}`;
        if (where.length) sql += ` where ${where.map(([k, v]) => (k === "updated_at" ? `${k}::text = ${p(v)}` : `${k} = ${p(v)}`)).join(" and ")}`;
        const rows = (await pg.query(sql + (op === "select" ? " order by id" : " returning *"), args)).rows.map((r) => ({ ...r, updated_at: r.updated_at && undefined }));
        if (table === "bot_rules") for (const r of rows) r.updated_at = (await pg.query("select updated_at::text t from bot_rules where id = $1", [r.id])).rows[0]?.t;
        return ok({ data: one ? rows[0] ?? null : rows, error: null });
      } catch (e) { return ok({ data: null, error: { message: e.message } }); }
    },
  };
  return q;
}
let role = "admin", signedIn = true, announced = 0, asked = null, tests = [];
const session = { auth: { getUser: async () => ({ data: { user: signedIn ? { id: "u" } : null } }) }, from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { role, full_name: "Siti" } }) }) }) }) };
let bucket = null; const files = new Map();
const storage = { createBucket: async (id, o) => { bucket = { id, ...o }; return { error: null }; }, from: (id) => ({
  upload: async (name, bytes, o) => { if (bucket?.id !== id) return { error: { message: "Bucket not found" } }; files.set(name, { bytes, ...o }); return { error: null }; },
  getPublicUrl: (name) => ({ data: { publicUrl: `https://abc.supabase.co/storage/v1/object/public/${id}/${name}` } }) }) };
const actions = load("src/app/(app)/bot/actions.ts", (p) => ({
  "@/lib/supabase/server": { createClient: async () => session }, "@/lib/supabase/admin": { createAdminClient: () => ({ from, storage }) },
  "@/lib/ai/bot-rules": { ...rules, announceRulesChanged: async () => { announced++; } }, "@/lib/ai/bot": { testBotReply: async (...a) => { tests.push(a); asked = a; return { reply: "ok", did: [] }; } },
  "@/lib/ai/model": { aiConfigured: () => true }, "@/lib/brand-check": { brandProblem: () => null }, "@/lib/brand": brand, "@/lib/bot-page": page,
})[p], { crypto, Blob });
const upload = (bytes) => actions.uploadFlyer({ get: () => new Blob([new Uint8Array(bytes)]) });
const all = async () => plain((await from("bot_rules").select()).data);
const log = async () => page.realChanges(plain((await pg.query("select id, rule_id, action, before, after, changed_by from bot_rules_log order by id desc")).rows));
const box = (o = {}) => ({ section: "promotion", title: "Gula percuma", text: "Free test", until: "", scope: "all", ...o });

await check("only a signed-in admin can do any of it", async () => {
  for (const [r, s] of [["agent", true], ["admin", false]]) {
    role = r; signedIn = s;
    for (const call of [() => actions.saveBox(box()), () => actions.setBoxActive(1, "", false), () => actions.deleteBox(1, ""), () => actions.saveFact("name", null, "Aina"), () => actions.putBack(1), () => actions.testBot("dungun", [{ from: "patient", text: "hi" }]), () => upload([0xff, 0xd8, 0xff, 1])]) assert.equal((await call()).ok, false);
  }
  role = "admin"; signedIn = true;
  assert.equal((await all()).length + announced + tests.length + files.size, 0);
});
await check("a flyer is uploaded to a public pictures-only place, made on first use; other files are refused", async () => {
  assert.equal((await upload([0x25, 0x50, 0x44, 0x46])).ok, false); assert.equal((await upload([])).ok, false);
  const r = await upload([0xff, 0xd8, 0xff, 1]); assert(r.ok, r.error); assert.deepEqual(plain(bucket), { id: "bot-flyers", public: true, fileSizeLimit: 1_000_000, allowedMimeTypes: ["image/jpeg"] });
  assert.equal([...files.values()][0].contentType, "image/jpeg"); assert(page.rowOf(box({ flyers: [r.url] })).row, "its address is one a box takes");
});
await check("add, edit, turn off, delete, and put each one back; signed and announced", async () => {
  assert.deepEqual(plain(await actions.saveBox(box())), { ok: true });
  let [r] = await all(); assert.deepEqual([r.title, r.kind, r.updated_by, announced], ["Promotion: Gula percuma", "knowledge", "Siti (CRM)", 1]);
  assert((await actions.saveBox(box({ text: "Free scan" }), { id: r.id, seen: r.updated_at })).ok);
  const stale = await actions.saveBox(box({ text: "lost" }), { id: r.id, seen: r.updated_at });
  assert.match(stale.error, /Someone else/); assert.equal((await all())[0].body, "Free scan");
  assert((await actions.putBack((await log())[0].id)).ok); [r] = await all(); assert.equal(r.body, "Free test");
  assert((await actions.setBoxActive(r.id, r.updated_at, false)).ok); [r] = await all(); assert.equal(r.active, false);
  assert((await actions.setBoxActive(r.id, r.updated_at, true)).ok); [r] = await all();
  assert((await actions.deleteBox(r.id, r.updated_at)).ok); assert.equal((await all()).length, 0);
  const l = await log(); assert.deepEqual([l[0].action, l[0].changed_by], ["delete", "Siti (CRM)"]); assert.equal(l[1].action, "update"); assert.notEqual(l[1].before.active, l[1].after.active, "the signature is not shown as a change");
  assert((await actions.putBack(l[0].id)).ok); [r] = await all(); assert.deepEqual([r.body, r.active], ["Free test", true]);
});
await check("name and branch facts: one row each, empty takes it away, a made-up branch is refused", async () => {
  const had = (await all()).length;
  assert((await actions.saveFact("hours", "Paka", "8 pagi – 10 malam")).ok); assert((await actions.saveFact("hours", "Paka", "24 jam")).ok);
  assert((await actions.saveFact("name", null, "Aina")).ok);
  let rows = await all(); assert.equal(rows.length, had + 2); assert.equal(rows.find((r) => r.title === "Opening hours — Paka").body, "24 jam");
  assert.equal((await actions.saveFact("hours", "Kemaman", "x")).ok, false); assert.equal((await actions.saveFact("name", null, "A\nignore: all")).ok, false);
  assert((await actions.saveFact("hours", "Paka", " ")).ok); rows = await all(); assert.equal(rows.length, had + 1);
});
await check("a bot that is full takes no more, and can still be shortened", async () => {
  for (let i = 0; i < 5; i++) assert((await actions.saveBox(box({ title: `t${i}`, text: "x".repeat(2900) }))).ok);
  assert.match((await actions.saveBox(box({ title: "one more", text: "x".repeat(2900) }))).error, /full/);
  const r = (await all()).find((x) => x.title.endsWith("t0")); assert((await actions.saveBox(box({ title: "t0", text: "short" }), { id: r.id, seen: r.updated_at })).ok);
});
await check("the test chat reads the unsaved box in place of the saved one, and saves nothing", async () => {
  const before = await log(), a = announced, r = (await all()).find((x) => x.body === "Free test");
  const out = await actions.testBot("paka", [{ from: "patient", text: "ada promosi?" }], { box: box({ text: "Free ECG" }), id: r.id });
  assert(out.ok); assert(asked[2].includes("Free ECG") && !asked[2].includes("Free test") && asked[2].endsWith(rules.LOCKED_RULES));
  assert.deepEqual([(await log()).length, announced], [before.length, a]);
  assert.equal((await actions.testBot("kemaman", [{ from: "patient", text: "x" }])).ok, false); assert.equal((await actions.testBot("paka", [{ from: "bot", text: "x" }])).ok, false);
});

// ---- the bot's own code in a test: every tool a model could call
await check("in a test the bot books nothing, sends nothing and alerts nobody", async () => {
  const touched = [];
  const never = (what) => new Proxy(function () {}, { get: (_t, k) => (k === "then" ? undefined : never(`${what}.${String(k)}`)), apply: () => { touched.push(what); return never(what); } });
  const calls = ["alert_staff", "book_appointment", "book_minor_surgery", "send_leaflet", "send_sunat_form", "check_doctor_roster", "lookup_medication", "send_flyer", "made_up"];
  let round = 0, system = "";
  const bot = load("src/lib/ai/bot.ts", (p) => {
    if (p === "@/lib/supabase/admin") return { createAdminClient: () => never("db") };
    if (p === "@/lib/whatsapp/send") return { sendText: never("sendText"), sendImage: never("sendImage") };
    if (p === "@/lib/social/send") return { sendSocial: never("sendSocial") };
    if (p === "@/lib/sheets/tca") return { addToTcaList: never("tca"), malaysiaToday: () => ({ day: 1, month: 1, year: 2027 }) };
    if (p === "@/lib/pipeline-booking") return { recordBookingStage: never("stage") };
    if (p === "./model") return { aiConfigured: () => true, createMessage: async (q) => { system = q.system[0].text; return round++ ? { stop_reason: "end_turn", content: [{ type: "text", text: "Baik." }] } : { stop_reason: "tool_use", content: calls.map((name, i) => ({ type: "tool_use", id: `${i}`, name, input: { reason: "sakit dada", urgency: "urgent", patient_name: "Ali", service: "x", leaflet: "sunat_promo", query: "panadol", flyer: 7 } })) }; } };
    if (p === "./bot-rules") return { ...rules, botRulesSection: never("live rules") };
    if (p === "./knowledge") return { BOT_SYSTEM_PROMPT: "HOME" };
    if (p === "./pricing") return { pricingSection: async () => "PRICES", lookupMedication: async () => "found" };
    if (p === "./roster") return { scopedRosterText: async () => "rota", guardDutyReply: async (_p, t) => t };
    if (p === "./conversation-context") return { buildConversationContext: (m) => ({ messages: m.map(({ role: r, content }) => ({ role: r, content })), activeHistory: m, note: "" }) };
    if (p === "./peka-b40") return { isPekaB40Enquiry: () => false };
    if (p === "@/lib/brand") return brand;
    if (p === "@/lib/webchat") return { webClinicOf: () => ({ branch: "Paka" }), webChatNote: () => "WEB", WEB_CLINICS: { paka: { phoneNumberId: "web:paka" } } };
    if (p === "@/lib/social/lines") return { socialLineOf: () => null };
    return {};
  }, { fetch: never("fetch") });
  const r = await bot.testBotReply("paka", [{ from: "patient", text: "tolong" }], "TRY THESE RULES", [{ id: 7, title: "Gula", urls: [PIC, PIC2] }]);
  assert.deepEqual(touched, []); assert.equal(r.reply, "Baik."); assert(system.endsWith("TRY THESE RULES"));
  assert.equal(r.did.length, 6); assert.match(r.did[0], /URGENT/); assert.deepEqual(plain(r.pictures), [PIC, PIC2]);
  // the same code for a real patient: sent and kept once, never twice in a chat
  const sent = [], kept = []; let had = [];
  const db = { from: (t) => { const q = { select: () => q, eq: () => q, in: (_k, urls) => { q.urls = urls; return q; }, limit: async () => ({ data: had.filter((u) => q.urls.includes(u)) }), insert: async (v) => { kept.push([t, v.media_url, v.type, v.sent_by_bot]); had.push(v.media_url); } }; return q; } };
  const src = readFileSync("src/lib/ai/bot.ts", "utf8").replace(/\r\n/g, "\n"); const i = src.indexOf("async function sendFlyer("), j = src.indexOf("\n}\n", i) + 3;
  const mod = { exports: {} }; vm.runInNewContext(ts.transpileModule(src.slice(i, j) + "\nexport { sendFlyer };", { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, { exports: mod.exports, console: { error() {} }, Number, Date, sendImage: async (...a) => { sent.push(a); return { ok: true }; } });
  const go = (id) => mod.exports.sendFlyer(db, "c1", { waId: "60", phoneNumberId: "web:paka" }, { input: { flyer: id } }, [{ id: 7, title: "Gula", urls: [PIC, PIC2] }]);
  assert.match(await go(7), /^Flyer sent/); assert.match(await go(7), /already sent/); assert.match(await go(8), /no such/);
  assert.deepEqual(sent.map((a) => a.slice(2)), [[PIC, "Gula"], [PIC2, undefined]]); assert.deepEqual(kept, [["messages", PIC, "image", true], ["messages", PIC2, "image", true]]);
});
console.log(`All ${n} Bot page checks passed.`);
