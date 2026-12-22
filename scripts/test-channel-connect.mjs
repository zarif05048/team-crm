// Each clinic connects its own Facebook, Instagram, Google reviews and TikTok,
// with the setup helper (Settings → Channels). Offline: the real files are
// transpiled and run against stand-ins — no Meta, Google, TikTok or AI.
// Run: node scripts/test-channel-connect.mjs
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import vm from "node:vm";
import ts from "typescript";

const ROOT = resolve(import.meta.dirname, "..");
const SIHAT = { NEXT_PUBLIC_CRM_BRAND: JSON.stringify({ code: "SIHAT", name: "Klinik Sihat", bot: "Aina", clinics: [{ branch: "Kemaman", whatsapp: "012-345 6789" }, { branch: "Kerteh", whatsapp: "012-345 6780" }] }), PUBLIC_BASE_URL: "https://sihat.example", CHANNEL_TOKEN_KEY: "sihat-key" };
const HOME = { META_APP_SECRET: "wa-secret", FB_APP_SECRET: "pages-secret", GOOGLE_BP_CLIENT_ID: "g-id", GOOGLE_BP_CLIENT_SECRET: "g-secret", WHATSAPP_VERIFY_TOKEN: "vt" };

/** One clinic's CRM: its settings, a stand-in database, and what was asked of the outside. */
function crm(env, { admin = "u1", answer = () => ({ status: 200, body: {} }) } = {}) {
  const table = [], accounts = [], reads = [], calls = [], ai = [];
  const db = { from: (t) => { let f = null; const q = {
    select: () => q, order: () => { const r = Promise.resolve({ data: accounts, error: null }); r.order = () => r; return r; }, eq: (_c, v) => { f = v; return q; },
    maybeSingle: async () => { reads.push(t); return { data: table.find((r) => r.provider === f) ?? null, error: null }; },
    upsert: async (row) => { const i = table.findIndex((r) => r.provider === row.provider); if (i < 0) table.push(row); else table[i] = row; return { error: null }; },
    delete: () => ({ eq: async (_c, v) => { table.splice(table.findIndex((r) => r.provider === v), 1); return { error: null }; } }) }; return q; } };
  const stub = {
    "@/lib/supabase/admin": { createAdminClient: () => db },
    "@/lib/data/team": { getCurrentProfile: async () => (admin ? { id: admin, role: "admin" } : { id: "u2", role: "agent" }) },
    "@/lib/ai/model": { aiConfigured: () => true, createMessage: async (p) => { ai.push(p); return { content: [{ type: "text", text: "Ok." }] }; } },
    "next/server": { NextResponse: { redirect: (u) => ({ to: String(u) }) } },
    "node:crypto": crypto,
  };
  const mods = new Map();
  const load = (file) => {
    if (mods.has(file)) return mods.get(file).exports;
    const m = { exports: {} }; mods.set(file, m);
    const js = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
    const req = (id) => { if (stub[id]) return stub[id]; const p = (id.startsWith("@/") ? join(ROOT, "src", id.slice(2)) : resolve(dirname(file), id)) + ".ts"; return existsSync(p) ? load(p) : {}; };
    vm.runInNewContext(js, { module: m, exports: m.exports, require: req, process: { env }, Buffer, URL, URLSearchParams, AbortSignal, Request, Response, setTimeout,
      console: { log() {}, warn() {}, error() {} }, fetch: async (u, o) => { calls.push([String(u), o]); const a = answer(String(u), o); return { ok: a.status < 400, status: a.status, json: async () => a.body }; } });
    return m.exports;
  };
  const at = (p) => load(join(ROOT, "src", p));
  return { at, table, accounts, reads, calls, ai, start: (p, q = "") => at(`app/api/connect/${p}/start/route.ts`).GET(new Request(`https://x/s${q}`)) };
}
let n = 0;
const check = async (label, fn) => { await fn(); n++; console.log("PASS  " + label); };
const plain = (v) => JSON.parse(JSON.stringify(v));
const META = { id: "123456789012345", secret: "a1".repeat(16), configId: "987654321098765" };

await check("Klinik Hijraa: the same apps as before, from the server, and the database is never asked", async () => {
  const c = crm(HOME), A = c.at("lib/social/apps.ts");
  assert.deepEqual(plain(await A.appKeys("meta")), { id: "1495824135726475", secret: "pages-secret", configId: "4841726776106155", from: "server" });
  assert.deepEqual(plain(crm({ META_APP_SECRET: "wa" }).at("lib/social/apps.ts").serverKeys("meta")), { id: "1013631327812903", secret: "wa", configId: "2210627403187183", from: "server" });
  assert.deepEqual(plain(await c.at("lib/social/facebook.ts").ownAppIds()), ["1495824135726475", "1013631327812903"]);
  const u = new URL((await c.start("facebook")).to);
  assert.equal(u.searchParams.get("client_id"), "1495824135726475"); assert.equal(u.searchParams.get("config_id"), "4841726776106155");
  assert.equal(u.searchParams.get("redirect_uri"), "https://team-crm-one.vercel.app/api/connect/facebook/callback");
  assert.equal(new URL((await c.start("google")).to).searchParams.get("client_id"), "g-id");
  assert.equal(c.at("lib/social/seal.ts").verifyToken(), "vt"); assert.equal(c.reads.length, 0);
  assert.match((await c.at("app/(app)/settings/connect-actions.ts").saveAppKeys("meta", META)).error, /on the server/);
});
await check("another clinic: its own keys, checked, sealed, then used for the sign-in — never Hijraa's", async () => {
  const c = crm(SIHAT), act = c.at("app/(app)/settings/connect-actions.ts");
  assert.match(decodeURIComponent((await c.start("facebook")).to), /channel_error=Facebook\+is\+not\+set\+up\+yet.*channel=facebook/);
  assert.deepEqual(plain(await act.saveAppKeys("meta", { ...META, secret: ` ${META.secret} ` })), { ok: true });
  assert(!JSON.stringify(c.table).includes(META.secret) && c.table[0].secret.startsWith("v1."), "sealed");
  assert(!c.calls[0][0].includes(META.secret), "never in an address");
  const u = new URL((await c.start("facebook", "?clinic=kerteh&via=instagram")).to);
  assert.equal(u.searchParams.get("client_id"), META.id); assert.equal(u.searchParams.get("config_id"), META.configId);
  assert.equal(u.searchParams.get("redirect_uri"), "https://sihat.example/api/connect/facebook/callback");
  const st = c.at("lib/social/seal.ts").readState(u.searchParams.get("state")); assert.equal(st.clinic, "kerteh"); assert.equal(st.via, "instagram");
  assert.equal(c.at("lib/social/seal.ts").readState(new URL((await c.start("facebook", "?clinic=dungun")).to).searchParams.get("state")).clinic, undefined, "only its own branches");
  assert.deepEqual(plain(await c.at("lib/social/facebook.ts").ownAppIds()), [META.id]);
  assert.match(c.at("lib/social/seal.ts").verifyToken(), /^[\w-]{40,}$/, "Facebook's address check needs no setting");
  assert(!JSON.stringify(await c.at("lib/social/apps.ts").appStatuses()).includes(META.secret));
  assert.deepEqual(plain(await act.removeAppKeys("meta")), { ok: true }); assert.equal(c.table.length, 0);
});
await check("wrong keys are caught before they are saved, in plain words", async () => {
  const no = crm(SIHAT, { answer: (u) => (u.includes("google") ? { status: 401, body: { error: "invalid_client" } } : { status: 400, body: { error: {} } }) });
  const act = no.at("app/(app)/settings/connect-actions.ts"), G = { id: "1-a.apps.googleusercontent.com", secret: "GOCSPX-abcdefghijklmnop", configId: "" };
  assert.match((await act.saveAppKeys("meta", META)).error, /did not accept/); assert.match((await act.saveAppKeys("google", G)).error, /did not accept/); assert.equal(no.table.length, 0);
  assert.match((await crm(SIHAT, { answer: () => ({ status: 400, body: { error: "redirect_uri_mismatch" } }) }).at("app/(app)/settings/connect-actions.ts").saveAppKeys("google", G)).error, /return address is missing/);
  assert.equal((await crm(SIHAT, { answer: () => ({ status: 400, body: { error: "invalid_grant" } }) }).at("app/(app)/settings/connect-actions.ts").saveAppKeys("google", G)).ok, true);
  const P = no.at("lib/social/connect-guide.ts").keyProblem;
  assert.match(P("meta", { ...META, id: "Klinik" }), /number/); assert.match(P("meta", { ...META, secret: "short" }), /32/); assert.match(P("google", { ...G, id: "x" }), /googleusercontent/); assert.match(P("tiktok", { id: "7 1", secret: "x", configId: "" }), /space/);
});
await check("only an admin can save keys, connect or ask the helper", async () => {
  const c = crm(SIHAT, { admin: null }), act = c.at("app/(app)/settings/connect-actions.ts");
  for (const r of [await act.saveAppKeys("meta", META), await act.removeAppKeys("meta"), await act.askConnectHelper("facebook", [{ from: "admin", text: "hi" }])]) assert.equal(r.error, "Admins only.");
  for (const p of ["facebook", "google", "tiktok"]) assert.match((await c.start(p, "?clinic=kemaman")).to, /channel_error=Only/);
  assert.equal(c.table.length + c.ai.length + c.calls.length, 0);
});
await check("a message nobody signed is refused on a live site, also where no app is set up", () => {
  const forged = (env) => crm({ ...SIHAT, ...env }).at("lib/whatsapp/verify.ts").verifySignature("{}", "sha256=00");
  assert.equal(forged({ NODE_ENV: "production" }), false); assert.equal(forged({ NODE_ENV: "production", META_APP_SECRET: "s" }), false); assert.equal(forged({}), true, "a developer's PC");
  const route = readFileSync(join(ROOT, "src/app/api/webhooks/facebook/route.ts"), "utf8");
  assert.match(route, /if \(!secrets\.some\(\(s\) => verifySignature\(raw, sig, s\)\)\)/);
});
await check("pages go to the branch they name; one left over to the chosen branch; several are left alone", () => {
  const one = (env) => crm(env).at("lib/social/connect-guide.ts").assignBranches, name = (s) => (/kemaman/i.test(s) ? "kemaman" : null);
  const go = (f, names, chosen) => plain(f(names.map((x) => ({ name: x })), name, chosen)).map((o) => o.clinic);
  const two = one(SIHAT);
  assert.deepEqual(go(two, ["Klinik Kemaman", "Klinik Sihat"], null), ["kemaman", null]);
  assert.deepEqual(go(two, ["Klinik Kemaman", "Klinik Sihat"], "kerteh"), ["kemaman", "kerteh"]);
  assert.deepEqual(go(two, ["Kedai Ali", "Klinik Sihat"], "kerteh"), [null, "kerteh"], "the one with the clinic's name");
  assert.deepEqual(go(two, ["Kedai Ali", "Kedai Abu"], "kerteh"), [null, null]);
  const b = JSON.parse(SIHAT.NEXT_PUBLIC_CRM_BRAND); b.clinics.length = 1;
  assert.deepEqual(go(one({ ...SIHAT, NEXT_PUBLIC_CRM_BRAND: JSON.stringify(b) }), ["Klinik Sihat"], null), ["kemaman"], "a clinic's only branch");
});
await check("the helper reads the screen's own steps and this clinic's addresses, and never a key", async () => {
  const c = crm(SIHAT), act = c.at("app/(app)/settings/connect-actions.ts");
  await act.saveAppKeys("meta", META);
  c.accounts.push({ provider: "facebook", name: "Klinik Sihat", clinic: "kemaman", status: "reauth", last_error: "expired" });
  const r = await act.askConnectHelper("facebook", [{ from: "helper", text: "Hello" }, { from: "admin", text: `my secret is ${META.secret} and GOCSPX-abc_def, app id ${META.id}, page https://a.com/x?token=abc` }], "URL blocked");
  assert.equal(r.ok, true); assert.equal(r.hidden, true);
  const sent = JSON.stringify(c.ai[0]); assert(!sent.includes(META.secret) && !sent.includes("GOCSPX-abc") && !sent.includes("token=abc") && sent.includes(META.id));
  const sys = c.ai[0].system[0].text;
  for (const w of ["https://sihat.example/api/connect/facebook/callback", "pages_manage_engagement", "Klinik Sihat", "URL blocked", "Stopped working", "saved, so skip"]) assert(sys.includes(w), w);
  assert(!/hijraa|dungun|paka/i.test(sys), "nothing of Klinik Hijraa's"); assert.equal(c.ai[0].messages[0].role, "user"); assert.equal(c.ai[0].tools, undefined);
  const G = c.at("lib/social/connect-guide.ts");
  for (const k of G.CONNECT_KEYS) { const g = G.guideFor(k, "https://b"); assert(g.setup.some((s) => s.copy?.some((x) => x.value === `https://b/api/connect/${k === "instagram" ? "facebook" : k}/callback`)), k); assert(existsSync(join(ROOT, `src/app/api/connect/${k === "instagram" ? "facebook" : k}/callback/route.ts`))); }
});
/* The shared connection service (lib/social/service.ts); its whole way round is tested in the service's own folder. */
const SHARED = { ...SIHAT, CONNECT_URL: "https://connect.example", CONNECT_KEY: "SIHAT.k3y" };
const signed = (key, text) => crypto.createHmac("sha256", key).update(text).digest("base64url");
await check("with the shared service, Connect goes there with a signed ticket; the clinic's own app comes first", async () => {
  const c = crm(SHARED), act = c.at("app/(app)/settings/connect-actions.ts"), u = new URL((await c.start("facebook", "?clinic=kerteh")).to);
  assert.equal(u.origin + u.pathname, "https://connect.example/start");
  const [ticket, mac] = u.searchParams.get("ticket").split("."); assert.equal(mac, signed("SIHAT.k3y", ticket));
  const t = JSON.parse(Buffer.from(ticket, "base64url").toString()); assert.equal(t.c, "SIHAT"); assert.equal(t.p, "meta"); assert(t.exp * 1000 - Date.now() <= 300_000);
  assert(!u.href.includes("k3y"), "the key itself is never sent");
  const tt = new URL((await c.start("tiktok", "?clinic=kemaman")).to); assert.equal(tt.origin, "https://connect.example"); assert.equal(JSON.parse(Buffer.from(tt.searchParams.get("ticket").split(".")[0], "base64url").toString()).p, "tiktok");
  await act.saveAppKeys("meta", META); assert.equal(new URL((await c.start("facebook")).to).hostname, "www.facebook.com");
});
await check("no settings, or another clinic's key: the service is not used at all", () => {
  for (const env of [SIHAT, { ...SHARED, CONNECT_KEY: "BESUT.k3y" }, { ...SHARED, CONNECT_KEY: "" }, { ...SHARED, CONNECT_URL: "http://connect.example", NODE_ENV: "production" }]) assert.equal(crm(env).at("lib/social/service.ts").service(), null);
});
await check("only the service's own fresh signature opens the CRM's door", () => {
  const S = crm(SHARED).at("lib/social/service.ts"), P = "/api/webhooks/connect", at = String(Math.floor(Date.now() / 1000)), old = String(Number(at) - 400);
  const h = (t, key, body = "{}") => new Headers({ "x-connect-time": t, "x-connect-signature": signed(key, `${t}.${P}.${body}`) });
  assert.equal(S.sentByService(P, "{}", h(at, "SIHAT.k3y")), true);
  for (const x of [h(at, "SIHAT.other"), h(old, "SIHAT.k3y"), h(at, "SIHAT.k3y", "[]"), new Headers()]) assert.equal(S.sentByService(P, "{}", x), false);
  assert.equal(crm(SIHAT).at("lib/social/service.ts").sentByService(P, "{}", h(at, "")), false, "a CRM without the service takes nothing there");
  assert.match(readFileSync(join(ROOT, "src/app/api/webhooks/connect/route.ts"), "utf8"), /if \(!sentByService\([^\n]*status: 401/);
});
await check("shared: no app steps on screen or from the helper", async () => {
  const c = crm(SHARED), G = c.at("lib/social/connect-guide.ts");
  for (const k of G.CONNECT_KEYS) { const g = G.guideFor(k, "https://b", true); assert.equal(g.setup.length, 0, k); assert(!/developer|must approve|Approval|App ID/i.test(JSON.stringify([g.before, g.signIn, g.trouble])), k); assert(G.guideFor(k, "https://b", false).setup.length > 0); }
  await c.at("app/(app)/settings/connect-actions.ts").askConnectHelper("google", [{ from: "admin", text: "what do I do" }]);
  const sys = c.ai[0].system[0].text; assert(!/console\.cloud\.google|Client secret/i.test(sys)); assert(!sys.includes("k3y"));
});
await check("a Google profile through the service is thanked by itself only where the clinic said yes", async () => {
  const c = crm(SHARED), S = c.at("lib/social/service.ts"); assert.equal(S.isViaService(S.VIA_SERVICE), true); assert.notEqual(S.VIA_SERVICE, S.VIA_SERVICE_THANKS);
  assert.equal(await crm(SIHAT).at("lib/social/accounts.ts").mayThankByItself("accounts/1/locations/1"), true, "a clinic's own app is unchanged");
});
await check("pressing Cancel at the company reads as a cancel, not a fault", () => {
  const G = crm(SIHAT).at("lib/social/connect-guide.ts"), m = (q) => G.noCodeMessage(new URLSearchParams(q));
  for (const q of ["error=access_denied&error_description=Permissions+error", "error=cancelled", ""]) { assert.match(m(q), /You cancelled.*nothing was shared/); assert.equal(G.wasCancelled(m(q)), true); }
  assert.equal(m("error=server_error&error_description=Try+later"), "Try later"); assert.match(m("error=server_error"), /did not finish \(server_error\)/);
  assert.equal(G.wasCancelled("Try later"), false); assert.equal(G.wasCancelled(undefined), false);
});
await check("a Messenger person is named from the page's own chat when Meta keeps the profile back", async () => {
  const chat = { data: [{ participants: { data: [{ id: "77", name: "Aisyah" }, { id: "900", name: "The Page" }] } }] }, no = { status: 400, body: { error: { message: "no permission", code: 100 } } };
  const c = crm(SIHAT, { answer: (u) => (u.includes("/me/conversations") ? { status: 200, body: chat } : no) }), name = c.at("lib/social/facebook.ts").facebookUserName;
  assert.equal(await name("77", "t"), "Aisyah"); assert.match(c.calls.at(-1)[0], /user_id=77/); assert.equal(await name("78", "t"), null, "never the page's name, nor another person's");
  assert.equal(await crm(SIHAT, { answer: () => no }).at("lib/social/facebook.ts").facebookUserName("77", "t"), null);
  const p = crm(SIHAT, { answer: () => ({ status: 200, body: { first_name: "Aisyah", last_name: "K" } }) }); assert.equal(await p.at("lib/social/facebook.ts").facebookUserName("77", "t"), "Aisyah K"); assert.equal(p.calls.length, 1);
});
console.log(`All ${n} channel-connect checks passed.`);
