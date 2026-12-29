// Forwarding messages to other chats (owner, 29 Dec 2026), offline:
// src/lib/forward.ts and the server action itself, run against a stand-in
// database and stand-in channels — nothing is sent.
// Run: node scripts/test-forward.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const read = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
const run = (src, require) => {
  const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(js, { module: mod, exports: mod.exports, require, console: { warn() {}, error() {} }, Date, Set, Promise, process: { env: {} } });
  return mod.exports;
};
let n = 0;
const check = async (label, fn) => { await fn(); n++; console.log("PASS  " + label); };
const eq = (a, b) => assert.deepEqual(JSON.parse(JSON.stringify(a)), b);

// both ways of the switch: as shipped before the bots' update, and after it
const forward = (files) => run(read("lib/forward.ts").replace(/BOT_LINES_SEND_FILES: boolean = (true|false)/, `BOT_LINES_SEND_FILES: boolean = ${files}`), () => ({}));
const F = forward(true), OFF = forward(false);
const msg = (body, more = {}) => ({ type: "text", body, media_url: null, ...more });

await check("words go as words; labels the CRM added do not", () => {
  eq(F.forwardContent(msg(" Boleh datang esok "), false), { kind: "text", body: "Boleh datang esok" });
  eq(F.forwardContent(msg("💬 Public reply: Terima kasih"), false), { kind: "text", body: "Terima kasih" });
});
await check("a picture goes as the picture, with its caption", () => {
  eq(F.forwardContent(msg("📄 Pakej A", { type: "image", media_url: "https://x/a.jpg" }), true), { kind: "image", url: "https://x/a.jpg", caption: "Pakej A" });
  eq(F.forwardContent(msg("📷 Photo", { type: "image", media_url: "https://x/a.jpg" }), false), { kind: "image", url: "https://x/a.jpg", caption: "" });
});
await check("a WhatsApp file is named by its original message, old rows and new", () => {
  eq(F.forwardContent(msg("📷 [Imej/media]", { wa_message_id: "w1" }), true), { kind: "original", type: "image", waId: "w1", caption: "" });
  eq(F.forwardContent(msg("ini lukanya", { type: "image", wa_message_id: "w2" }), true), { kind: "original", type: "image", waId: "w2", caption: "ini lukanya" });
  assert.equal(typeof F.forwardContent(msg("📷 [Imej/media]", { wa_message_id: null }), true), "string");
  assert.equal(OFF.forwardContent(msg("ini lukanya", { type: "image", wa_message_id: "w2" }), true), OFF.NO_FILES_YET);
});
await check("lab reports, stickers, templates and taken-back messages stay where they are", () => {
  for (const m of [msg("📄 Keputusan makmal (PDF berkunci IC) — sampel 1 Dis"), msg("[Sticker]"), msg("Sticker", { type: "image", media_url: "https://x/s" }),
    msg("[Template: x]", { type: "template" }), msg("🚫 Message unsent"), msg("🎙️ Voice message"), msg(""), msg(null)])
    assert.equal(typeof F.forwardContent(m, false), "string", String(m.body));
});

/* The action. Lines: d = Dungun WhatsApp (bot), p = Paka WhatsApp (bot),
   w = web chat, fb = Messenger, gr = Google review, o = official WhatsApp. */
const LINE = { d: "unofficial:1", p: "unofficial:2", w: "web:dungun", fb: "fb:dungun:9", gr: "gr:dungun:7", o: "12345" };
function world(files, { signedIn = true, failOn = "" } = {}) {
  const conv = (id, line, open = true) => ({ id, last_inbound_at: open ? new Date().toISOString() : "2020-01-01T00:00:00Z",
    contact: { id: `c-${id}`, wa_id: line === "w" ? `web:${id}` : `wa-${id}`, phone_number: null, name: id, profile_name: null },
    whatsapp_number: { id: line, phone_number_id: LINE[line], waba_id: null } });
  const T = {
    conversations: [conv("from", "d"), conv("d2", "d"), conv("p1", "p"), conv("w1", "w"), conv("fb1", "fb"), conv("fbOld", "fb", false), conv("gr1", "gr"), conv("o1", "o")],
    messages: [
      { id: "m2", conversation_id: "from", ...msg("dua"), wa_message_id: "x2", created_at: "2026-01-02" },
      { id: "m1", conversation_id: "from", ...msg("satu"), wa_message_id: "x1", created_at: "2026-01-01" },
      { id: "pic", conversation_id: "from", ...msg("📄 Poster", { type: "image", media_url: "https://x/p.jpg" }), wa_message_id: "x3", created_at: "2026-01-03" },
      { id: "photo", conversation_id: "from", ...msg("📷 [Imej/media]"), wa_message_id: "false_1@lid_A", created_at: "2026-01-04" },
      { id: "other", conversation_id: "d2", ...msg("private"), wa_message_id: "x5", created_at: "2026-01-05" },
    ],
    bridge_outbox: [], profiles: [],
    whatsapp_numbers: Object.entries(LINE).map(([id, phone_number_id]) => ({ id, phone_number_id, display_name: id })),
  };
  const sent = [];
  const db = { auth: { getClaims: async () => (signedIn ? { data: { claims: { sub: "u1" } } } : { data: null }) }, from(t) {
    const f = []; let row = null, patch = null, sort = null;
    const rows = () => { const r = T[t].filter((x) => f.every((g) => g(x))); return sort ? [...r].sort((a, b) => a[sort].localeCompare(b[sort])) : r; };
    const q = {
      select: () => q, eq: (c, v) => { f.push((x) => x[c] === v); return q; }, in: (c, v) => { f.push((x) => v.includes(x[c])); return q; },
      order: (c) => { sort = c; return q; }, update: (p) => { patch = p; return q; },
      insert: (r) => { row = { id: `${t}-${T[t].length}`, ...r }; T[t].push(row); return q; },
      maybeSingle: async () => ({ data: rows()[0] ?? null }), single: async () => ({ data: row }),
      then: (ok) => { if (patch) rows().forEach((r) => Object.assign(r, patch)); return Promise.resolve({ data: rows(), error: null }).then(ok); },
    };
    return q;
  } };
  const out = (kind) => async (line, to, a, b) => { if (failOn && a === failOn) return { ok: false, error: "refused" }; sent.push({ kind, line, to, a, b }); return { ok: true, waMessageId: `s${sent.length}` }; };
  const provider = (l) => ({ "fb:": "facebook", "gr:": "greviews" })[l.slice(0, 3)];
  const A = run(read("app/(app)/inbox/[id]/actions.ts"), (id) => ({
    "@/lib/supabase/server": { createClient: async () => db }, "@/lib/supabase/admin": { createAdminClient: () => db },
    "@/lib/whatsapp/send": { sendText: out("text"), sendImage: out("image") }, "@/lib/forward": forward(files),
    "@/lib/types": { isWindowOpen: (at) => !!at && Date.now() - Date.parse(at) < 864e5 },
    "@/lib/webchat": { isWeb: (x) => !!x && x.startsWith("web:") },
    "@/lib/social/lines": { SOCIAL: { facebook: { label: "Facebook" } }, socialLineOf: (l) => (provider(l) ? { provider: provider(l) } : null),
      socialWindowOpen: (_p, at) => !!at && Date.now() - Date.parse(at) < 864e5, windowClosedNote: () => "window closed" },
  })[id] ?? {});
  return { A, T, sent, to: (id) => T.messages.filter((m) => m.conversation_id === id && m.direction === "outbound") };
}

await check("several messages to several channels, oldest first, each on the chat's own line", async () => {
  const w = world(false);
  const r = await w.A.forwardMessages("from", ["m2", "m1"], ["p1", "w1", "fb1", "o1"]);
  assert.equal(r.ok, true);
  for (const id of ["p1", "w1", "fb1", "o1"]) eq(w.to(id).map((m) => [m.body, m.sent_by]), [["satu", "u1"], ["dua", "u1"]]);
  eq(w.T.bridge_outbox.map((o) => [o.conversation_id, o.wa_id, o.body, o.error ?? ""]), [["p1", "wa-p1", "satu", ""], ["p1", "wa-p1", "dua", ""]]);
  eq(w.sent.filter((s) => s.to === "wa-fb1").map((s) => s.a), ["satu", "dua"]);
});
await check("one chat that cannot take it does not stop the others, and says why", async () => {
  const w = world(false);
  const r = await w.A.forwardMessages("from", ["m1"], ["fbOld", "gr1", "d2", "gone"]);
  assert.equal(r.ok, false);
  eq(r.chats.map((c) => [c.id, c.sent, !!c.error]), [["fbOld", 0, true], ["gr1", 0, true], ["d2", 1, false], ["gone", 0, true]]);
  assert.equal(w.sent.length, 0);
});
await check("a chat stops at the first refusal and tells how far it got", async () => {
  const w = world(false, { failOn: "dua" });
  eq((await w.A.forwardMessages("from", ["m1", "m2"], ["fb1"])).chats, [{ id: "fb1", sent: 1, error: "refused" }]);
});
await check("pictures reach every channel; WhatsApp lines only once the bots can send them", async () => {
  const off = world(false);
  const r = await off.A.forwardMessages("from", ["pic"], ["d2", "fb1", "w1"]);
  eq(r.chats.map((c) => [c.id, c.sent]), [["d2", 0], ["fb1", 1], ["w1", 1]]);
  assert.equal(off.T.bridge_outbox.length, 0);
  eq([off.sent[0].kind, off.sent[0].a, off.sent[0].b], ["image", "https://x/p.jpg", "Poster"]);
  assert.equal(off.to("w1")[0].media_url, "https://x/p.jpg");
  const on = world(true);
  await on.A.forwardMessages("from", ["pic"], ["d2"]);
  eq([on.to("d2")[0].type, on.to("d2")[0].media_url, on.T.bridge_outbox[0].body], ["image", "https://x/p.jpg", "Poster"]);
});
await check("a patient's own photo goes only to chats on the line that holds it", async () => {
  const w = world(true);
  const r = await w.A.forwardMessages("from", ["photo"], ["d2", "p1", "fb1"]);
  eq(r.chats.map((c) => [c.id, c.sent]), [["d2", 1], ["p1", 0], ["fb1", 0]]);
  eq(w.T.bridge_outbox.map((o) => [o.conversation_id, o.error, o.body]), [["d2", "forward:false_1@lid_A", ""]]);
  assert.equal((await world(false).A.forwardMessages("from", ["photo"], ["d2"])).ok, false);
});
await check("refused: not signed in, another chat's message, too many chats or messages", async () => {
  for (const [w, args] of [
    [world(false, { signedIn: false }), ["from", ["m1"], ["d2"]]],
    [world(false), ["from", ["m1", "other"], ["p1"]]],
    [world(false), ["from", ["m1"], ["a", "b", "c", "d", "e", "f"]]],
    [world(false), ["from", Array.from({ length: 11 }, (_, i) => `m${i}`), ["d2"]]],
    [world(false), ["from", [], ["d2"]]],
  ]) {
    const r = await w.A.forwardMessages(...args);
    assert.equal(r.ok, false); assert.ok(r.error);
    assert.equal(w.sent.length + w.T.bridge_outbox.length, 0);
  }
});
await check("typed replies still go exactly as before", async () => {
  const w = world(false);
  assert.equal((await w.A.sendReply("d2", " hai ")).ok, true);
  eq([w.T.bridge_outbox[0].body, w.T.bridge_outbox[0].error ?? "", w.to("d2")[0].type], ["hai", "", "text"]);
  assert.equal((await w.A.sendReply("w1", "hai")).ok, true);
  assert.equal(w.to("w1").length, 1);
  assert.equal((await w.A.sendReply("w1", "hai", "d")).ok, false);
  assert.equal((await w.A.sendReply("fbOld", "hai")).error, "window closed");
  assert.equal((await w.A.sendReply("o1", "hai")).ok, true);
  assert.equal((await w.A.sendReply("gr1", "Terima kasih")).ok, true);
  const r = await w.A.sendReply("d2", "dari Paka", "p");
  assert.equal(r.ok, true); assert.ok(r.conversationId);
});
console.log(`\n${n} checks passed`);
